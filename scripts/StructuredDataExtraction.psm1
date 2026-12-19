

# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

function Get-HelpText {
    param(
        [string]   $Tool,
        [string[]] $SubcommandPath,  # empty for the root command
        [string]   $HelpFlag
    )

    $helpArgs = $SubcommandPath.Count -gt 0 ? $SubcommandPath + $HelpFlag : , $HelpFlag

    # Capture both stdout and stderr; many tools write help to stderr
    $output = & $Tool @helpArgs 2>&1
    return @"
# Help output from ``$Tool $($helpArgs -join ' ')``

$(($output | Out-String).Trim())
"@
}

function Get-OutputPath {
    param(
        [string]   $BaseDir,
        [string]   $Tool,
        [string[]] $CommandPath   # full path e.g. @('source','add')
    )

    # Every command gets its own folder; the JSON file is named <command>-cli.json.
    # e.g. CommandPath = @('source','add')   →  <BaseDir>/<Tool>/source/add/add-cli.json
    #      CommandPath = @('source')         →  <BaseDir>/<Tool>/source/source-cli.json
    #      CommandPath = @()                 →  <BaseDir>/<Tool>/<Tool>-cli.json
    $commandName = if ($CommandPath.Count -gt 0) { $CommandPath[-1] } else { $Tool }

    $folder = Join-Path $BaseDir $Tool
    foreach ($segment in $CommandPath) {
        $folder = Join-Path $folder $segment
    }

    return [PSCustomObject]@{
        Folder = $folder
        File   = Join-Path $folder "$commandName-cli.json"
        Name   = $commandName
    }
}

function Invoke-Extract {
    param(
        [string]   $Tool,
        [string]   $BaseDir,
        [object]   $Config,
        [string[]] $CommandPath,
        [int]      $Depth,
        [string]   $HelpFlag,
        [switch]   $Force
    )

    # Iterative BFS using an explicit queue — avoids stack overflow on deep CLIs
    # like az or kubectl that can have hundreds of nested subcommands.
    $queue = [System.Collections.Generic.Queue[psobject]]::new()
    $queue.Enqueue([pscustomobject]@{ Path = [string[]]$CommandPath; Depth = $Depth })
    $JsonSchema = $Config.JsonResponseFormat.JsonSchema.Schema.ToString()

    while ($queue.Count -gt 0) {
        $item        = $queue.Dequeue()
        $cmdPath     = [string[]]$item.Path
        $remaining   = $item.Depth
        $paths       = Get-OutputPath -BaseDir $BaseDir -Tool $Tool -CommandPath $cmdPath
        $displayPath = if ($cmdPath.Count -gt 0) { "$Tool $($cmdPath -join ' ')" } else { $Tool }

        # --- determine whether to extract or reuse a cached file ---------------
        $data = $null

        if (-not $Force -and (Test-Path $paths.File)) {
            Write-Verbose "Skipping (already extracted): $($paths.File)"
            try {
                $data = Get-Content $paths.File -Raw | ConvertFrom-Json
            } catch {
                Write-Warning "Cached file is invalid JSON, re-extracting: $($paths.File)"
            }
        }

        if ($null -eq $data) {
            Write-Host "- Extracting: $displayPath" -ForegroundColor Green

            $helpText = Get-HelpText -Tool $Tool -SubcommandPath $cmdPath -HelpFlag $HelpFlag
            if ([string]::IsNullOrWhiteSpace($helpText)) {
                Write-Warning "No help output for: $displayPath — skipping."
                continue
            }

            $json = Get-StructuredData -InputText $helpText -DataConfig $Config -ErrorAction Stop

            ## Validate the generated JSON against the schema
            if ($JsonSchema) {
                try {
                    $null = Test-Json -Json $json -Schema $JsonSchema -ErrorAction Stop
                } catch {
                    $tempFile = New-TemporaryFile
                    Set-Content -Path $tempFile -Value $json -Encoding UTF8
                    Write-Host "JSON validation failed for: $displayPath. Generated JSON is saved at $tempFile." -ForegroundColor Red
                    throw
                }
            }

            $data = $json | ConvertFrom-Json

            $null = New-Item -ItemType Directory -Path $paths.Folder -Force
            Set-Content -Path $paths.File -Value $json -Encoding UTF8
            Write-Verbose "Saved: $($paths.File)"
        }

        # --- enqueue subcommands for the next BFS level --------------------
        if ($data.Subcommands -and $data.Subcommands.Count -gt 0) {
            if ($remaining -le 0) {
                Write-Warning "Max depth reached at '$displayPath' — skipping $($data.Subcommands.Count) subcommand(s)."
                continue
            }

            foreach ($sub in $data.Subcommands) {
                $queue.Enqueue([pscustomobject]@{
                    Path  = [string[]]($cmdPath + $sub.Name)
                    Depth = $remaining - 1
                })
            }
        }
    }
}

<#
.SYNOPSIS
    Creates a configuration for extracting CLI metadata with the bundled schema.

.DESCRIPTION
    Returns a fresh StructuredDataConfig with the same schema and defaults used
    by Invoke-CLIMetadataExtraction. Pass it to Get-StructuredData with -DataConfig.
    You can change its SystemPrompt without affecting other configurations.

.PARAMETER Prompt
    Replaces the bundled extraction prompt. When supplied, the bundled prompt
    file is not needed.

.OUTPUTS
    llm_lib.StructuredDataConfig

.EXAMPLE
    $config = New-CLIDataConfig
    $config.SystemPrompt = 'Extract options and subcommands from this usage synopsis.'
    Get-StructuredData -InputText $helpText -DataConfig $config

.EXAMPLE
    $prompt = Get-Content .\git-prompt.md -Raw
    $config = New-CLIDataConfig -Prompt $prompt
#>
function New-CLIDataConfig {
    [CmdletBinding()]
    [OutputType([llm_lib.StructuredDataConfig])]
    param(
        [Parameter()]
        [ValidateNotNullOrEmpty()]
        [string]$Prompt
    )

    $schemaFile = Join-Path $PSScriptRoot 'assets\cli-command-schema.json'
    if (-not (Test-Path -LiteralPath $schemaFile -PathType Leaf)) {
        throw "CLI schema not found at '$schemaFile'."
    }

    if (-not $Prompt) {
        $promptFile = Join-Path $PSScriptRoot 'assets\cli-command-prompt.md'
        if (-not (Test-Path -LiteralPath $promptFile -PathType Leaf)) {
            throw "CLI prompt not found at '$promptFile'."
        }

        $Prompt = Get-Content -LiteralPath $promptFile -Raw -ErrorAction Stop
    }

    New-StructuredDataConfig `
        -SchemaFile $schemaFile `
        -SchemaName 'cli-command-schema' `
        -SchemaDescription 'JSON schema for CLI command metadata extraction' `
        -Prompt $Prompt
}

<#
.SYNOPSIS
    Recursively extracts CLI command metadata to structured JSON files.

.DESCRIPTION
    For each command and discovered subcommand, invokes the tool with its help flag,
    normalizes the output to the CLI command JSON schema using the
    StructuredDataExtraction module, and saves one JSON file per command in a
    hierarchical folder layout:

        <OutputDir>/
        └── <ToolName>/
            ├── <ToolName>-cli.json          # root: <tool> --help
            └── <subcommand>/
                ├── <subcommand>-cli.json    # <tool> <subcommand> --help
                └── <sub-subcommand>/
                    └── <sub-subcommand>-cli.json

    The StructuredDataExtraction module must already be imported and
    Set-AIEndpoint must have been called before running this script.

.PARAMETER ToolName
    The name or full path of the CLI tool to extract (e.g., 'winget', 'az', 'git').

.PARAMETER OutputDir
    Root directory where the metadata folder for this tool will be created.

.PARAMETER DataConfig
    A StructuredDataConfig object from New-CLIDataConfig or New-StructuredDataConfig.
    If omitted, the bundled CLI command schema is used.

.PARAMETER CustomPrompt
    Replaces the bundled extraction prompt while retaining the built-in CLI command
    schema. Cannot be combined with DataConfig. If omitted, the bundled prompt is
    used.

.PARAMETER MaxDepth
    Maximum subcommand recursion depth. Default: 10.

.PARAMETER HelpFlag
    Help argument used for the root command and every subcommand. Defaults to
    '-h' for git (including git.exe and full paths), and '--help' for other tools.
    An explicit value overrides the default. Git's short help avoids opening a
    browser, but contains less detail than the full manual and its root help lists
    only common commands.

.PARAMETER Force
    Overwrite existing JSON files. By default, already-extracted files are skipped
    but their Subcommands list is still used to continue recursion.

.EXAMPLE
    $key = Read-Host -AsSecureString -Prompt 'API key'
    Set-AIEndpoint -Model 'gpt-4o-mini' -ApiKey $key

    Invoke-CLIMetadataExtraction -ToolName winget -OutputDir .\metadata

.EXAMPLE
    # Resume an interrupted extraction (skip already-done files, continue the rest)
    Invoke-CLIMetadataExtraction -ToolName winget -OutputDir .\metadata

.EXAMPLE
    # Use a custom DataConfig
    $config = New-StructuredDataConfig -SchemaFile .\schema\cli-command-schema.json `
                                       -Prompt 'Focus on extracting all option aliases.'
    Invoke-CLIMetadataExtraction -ToolName az -OutputDir .\metadata -DataConfig $config

.EXAMPLE
    # Use a custom prompt with the built-in schema
    $prompt = Get-Content .\git-prompt.md -Raw
    Invoke-CLIMetadataExtraction -ToolName git -OutputDir .\metadata -CustomPrompt $prompt

.EXAMPLE
    # Override the help flag for a tool that uses short help
    Invoke-CLIMetadataExtraction -ToolName mytool -OutputDir .\metadata -HelpFlag '-h'
#>
function Invoke-CLIMetadataExtraction {
    [CmdletBinding(SupportsShouldProcess, DefaultParameterSetName = 'Default')]
    param(
        [Parameter(Mandatory)]
        [string]$ToolName,

        [Parameter(Mandatory)]
        [string]$OutputDir,

        [Parameter(ParameterSetName = 'Default')]
        [ValidateNotNull()]
        [object]$DataConfig,

        [Parameter(ParameterSetName = 'CustomPrompt')]
        [ValidateNotNullOrEmpty()]
        [string]$CustomPrompt,

        [Parameter()]
        [ValidateRange(1, 50)]
        [int]$MaxDepth = 10,

        [Parameter()]
        [ValidateNotNullOrEmpty()]
        [string]$HelpFlag,

        [Parameter()]
        [switch]$Force
    )

    if (-not $HelpFlag) {
        $HelpFlag = ([IO.Path]::GetFileNameWithoutExtension($ToolName) -eq 'git') ? '-h' : '--help'
    }

    if (-not $DataConfig) {
        $DataConfig = if ($CustomPrompt) {
            New-CLIDataConfig -Prompt $CustomPrompt
        } else {
            New-CLIDataConfig
        }
    }

    # Resolve OutputDir to an absolute path so relative paths survive recursion
    $OutputDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDir)

    # ---------------------------------------------------------------------------
    # Run
    # ---------------------------------------------------------------------------

    Invoke-Extract `
        -Tool $ToolName `
        -BaseDir $OutputDir `
        -Config $DataConfig `
        -CommandPath @() `
        -Depth $MaxDepth `
        -HelpFlag $HelpFlag `
        -Force:$Force

    Write-Host "`nExtraction complete. Output: $(Join-Path $OutputDir $ToolName)" -ForegroundColor Green
}


<#
.SYNOPSIS
    Generates a CLI argument completer script for a tool's extracted metadata, which 
    can then be consumed by the PowerShell module 'PSNativeToolCompletion' to provide
    lazy registration of the argument completer for the CLI tool.

.DESCRIPTION
    Creates a PowerShell script in '$HOME\.pwsh\completions' that dot-sources
    the CLIMetadataCompletion helper and registers a native argument completer
    for the specified CLI tool. The script file is named '__<ToolName>.ps1'
    and can be dot-sourced from a PowerShell profile to enable persistent
    tab-completion.

    The metadata directory must exist and must be a file system path.
    The directory name is used as the CLI tool name.

.PARAMETER MetadataDir
    Path to the tool's metadata directory created by Invoke-CLIMetadataExtraction
    (e.g., '.\metadata\winget'). The directory name becomes the tool name.

.EXAMPLE
    New-CLICompleter -MetadataDir .\metadata\winget
    # Writes '$HOME\.pwsh\completions\__winget.ps1'

.EXAMPLE
    # Chain with extraction and immediately generate the completer
    Invoke-CLIMetadataExtraction -ToolName git -OutputDir .\metadata
    New-CLICompleter -MetadataDir .\metadata\git
#>
function New-CLICompleter {
    [CmdletBinding()]
    param (
        [Parameter(Mandatory)]
        [string] $MetadataDir
    )

    if (-not (Test-Path $MetadataDir -PathType Container)) {
        throw "Metadata directory '$MetadataDir' does not exist or is not a directory."
    }

    # Resolve MetadataDir to an absolute path so a relative path can be used safely.
    $provider = $null
    $MetadataDir = $ExecutionContext.SessionState.Path.GetResolvedProviderPathFromPSPath($MetadataDir, [ref]$provider)

    if ($provider.Name -ne 'FileSystem') {
        throw "Metadata directory '$MetadataDir' is not on the file system. Only file system paths are supported."
    }

    $targetDir = Join-Path $HOME '.pwsh' 'completions'
    $cliName = Split-Path -Leaf $MetadataDir
    $targetFile = Join-Path $targetDir "__$cliName.ps1"

    if (-not (Test-Path $targetDir)) {
        $null = New-Item -Path $targetDir -ItemType Directory -Force
    }

    if (-not $MetadataDir.StartsWith($targetDir, [StringComparison]::OrdinalIgnoreCase)) {
        $cliDir = Join-Path $targetDir $cliName
        if (Test-Path $cliDir) {
            Write-Host "Metadata directory '$cliDir' already exists. Deleting..." -NoNewline -ForegroundColor Yellow
            Remove-Item -Path $cliDir -Recurse -Force -ErrorAction Stop
            Write-Host " Done." -ForegroundColor Green
        }

        Write-Host "Copying metadata directory '$MetadataDir' into '$targetDir'..." -NoNewline -ForegroundColor Yellow
        Copy-Item -Path $MetadataDir -Destination $targetDir -Recurse -Force -ErrorAction Stop
        Write-Host " Done." -ForegroundColor Green
        $MetadataDir = $cliDir
    }

    $content = @'
# Dot-source the CLI metadata completion script for {0} in the dynamic module.
. '{2}' -MetadataDir '{1}'

# Register the argument completer for the {0} CLI using the loaded completer block.
Register-ArgumentCompleter -Native -CommandName $CliName -ScriptBlock $CliCompleterBlock
'@
    $cliMetadataScript = Join-Path $PSScriptRoot 'assets\CLIMetadataCompletion.ps1'
    Set-Content -Path $targetFile -Encoding UTF8 -Value ($content -f $cliName, $MetadataDir, $cliMetadataScript)

    Write-Host "CLI completer script generated: $targetFile" -ForegroundColor Green
}


<#
.SYNOPSIS
    Registers a native argument completer for a CLI tool in the current session.

.DESCRIPTION
    Imports the CLIMetadataCompletion module with the specified metadata directory
    and registers a native argument completer for the corresponding CLI tool.
    The completer is active for the duration of the current PowerShell session.

    To make completion persistent across sessions, use New-CLICompleter to
    generate a script and dot-source it from your PowerShell profile instead.

    The metadata directory must have been populated by Invoke-CLIMetadataExtraction.
    The directory name is used as the CLI tool name.

.PARAMETER MetadataDir
    Path to the tool's metadata directory created by Invoke-CLIMetadataExtraction
    (e.g., '.\metadata\winget'). The directory name becomes the tool name.

.EXAMPLE
    Use-CLIMetadata -MetadataDir .\metadata\winget
    # Tab-completion for 'winget' is now active in this session.

.EXAMPLE
    # Extract and immediately enable completions in one step
    Invoke-CLIMetadataExtraction -ToolName az -OutputDir .\metadata
    Use-CLIMetadata -MetadataDir .\metadata\az
#>
function Use-CLIMetadata {
    [CmdletBinding()]
    param (
        [Parameter(Mandatory)]
        [string] $MetadataDir
    )

    $cliMetadataModule = Join-Path $PSScriptRoot 'assets\CLIMetadataCompletion.psm1'
    Import-Module $cliMetadataModule -ArgumentList $MetadataDir -Global -Force -ErrorAction Stop

    $cliName = Split-Path $MetadataDir -Leaf
    Write-Host "Argument completer for '$cliName' is registered." -ForegroundColor Green
}
