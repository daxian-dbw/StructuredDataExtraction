# StructuredDataExtraction Module — Usage Guide

This PowerShell module uses an AI model to extract structured JSON data from unstructured text. Its built-in CLI workflow turns command help into metadata that can power **lazy-loaded tab completion**:

1. `Invoke-CLIMetadataExtraction` walks a CLI's help and generates normalized JSON metadata.
2. `New-CLICompleter` prepares completion resources for [PSNativeToolCompletion](https://github.com/daxian-dbw/PSNativeToolCompletion).
3. `PSNativeToolCompletion` loads the completer on demand when you first press Tab for that CLI.

AI is used during extraction, not during tab completion. Completion runs locally against the generated metadata.

For CLIs whose help mixes command levels or needs multiple sources, use the
[CLI completion metadata agent skill](.github/skills/cli-completion-metadata/SKILL.md)
as an alternative to the extraction cmdlet. It emits the same JSON layout and
verifies command and flag coverage against a separate evidence inventory, with an
installed-help verifier for `git remote`. For example, ask your agent to
“Generate and verify metadata for the `git remote` subtree under `metadata/git/remote`.”

## Requirements

- PowerShell 7.4 or later for extraction and current-session completion.
- An OpenAI-compatible API endpoint and a model supporting the requested JSON response format.
- The target CLI installed and available when extracting its help.
- For lazy-loaded completion: **PowerShell 7.6 or later** and `PSNativeToolCompletion`, which uses `Register-ArgumentCompleter -NativeFallback`.

CLI help text is sent to the configured endpoint. Extraction may incur API charges.

## Importing the Module

From the repository root, build and publish the module with a compatible .NET SDK, then import it:

```powershell
.\build.ps1
Import-Module .\out\StructuredDataExtraction
```

## Exported Commands

| Command | Purpose |
|---------|---------|
| `Set-AIEndpoint` | Configure the AI endpoint, model, and API key. |
| `Get-AIEndpoint` | Inspect the current endpoint configuration. |
| `New-StructuredDataConfig` | Create a reusable schema and prompt configuration. |
| `Get-StructuredData` | Extract structured JSON from text. |
| `New-CLIDataConfig` | Create a reusable configuration with the bundled CLI schema. |
| `Invoke-CLIMetadataExtraction` | Recursively extract CLI help into hierarchical JSON metadata. |
| `New-CLICompleter` | Generate resources for lazy-loaded CLI completion. |
| `Use-CLIMetadata` | Register CLI completion immediately in the current session. |

---

## Configure the AI Endpoint

Call `Set-AIEndpoint` once per session before any extraction. The configuration is process-wide and persists until you call it again or the session ends.

```powershell
# OpenAI
$key = Read-Host -Prompt 'API key' -AsSecureString
Set-AIEndpoint -Model 'gpt-6.1-sol' -ApiKey $key

# Azure OpenAI or any other OpenAI-compatible endpoint
Set-AIEndpoint -BaseUrl 'https://<resource>.openai.azure.com/openai/deployments/<deployment>' `
               -Model 'gpt-6.1-sol' `
               -ApiKey $key

# DeepSeek (use a DeepSeek API key)
$deepSeekKey = Read-Host -Prompt 'DeepSeek API key' -AsSecureString
Set-AIEndpoint -BaseUrl 'https://api.deepseek.com' `
               -Model 'deepseek-flash' `
               -ApiKey $deepSeekKey
```

**Parameters**

| Parameter  | Required | Default                         | Description                                                    |
|------------|----------|---------------------------------|----------------------------------------------------------------|
| `-Model`   | Yes      | —                               | Model name passed to the API (e.g. `gpt-6.1-sol`, `deepseek-flash`)  |
| `-ApiKey`  | Yes      | —                               | API key as a `SecureString`                                    |
| `-BaseUrl` | No       | `https://api.openai.com/v1`     | Override for Azure OpenAI or local compatible endpoints        |
| `-PassThru`| No       | —                               | Emit the endpoint object to the pipeline                       |

Calling `Set-AIEndpoint` again with different values replaces the current configuration immediately; the internal chat client is rebuilt on the next `Get-StructuredData` call.

To verify the active configuration:

```powershell
Get-AIEndpoint
```

---

## Generate Lazy-Loaded CLI Completion

### 1. Extract the CLI metadata

After configuring the endpoint, run:

```powershell
Invoke-CLIMetadataExtraction -ToolName winget -OutputDir .\metadata
```

The function invokes the tool's help, extracts options and subcommands using the bundled [schema](schema/cli-command-schema.json) and [prompt](schema/cli-command-prompt.md), and walks the discovered subcommands.

It saves one normalized JSON file per command in a hierarchical directory, without retaining raw help text:

```text
metadata\
  winget\
    winget-cli.json
    source\
      source-cli.json
      add\
        add-cli.json
```

### 2. Generate the completion resources

Pass the tool-specific metadata directory, not its parent:

```powershell
New-CLICompleter -MetadataDir .\metadata\winget
```

This writes `$HOME\.pwsh\completions\__winget.ps1` and copies the metadata to `$HOME\.pwsh\completions\winget`. The metadata directory's leaf name determines the CLI command name.

If metadata is already under the completion directory, it is used in place. Otherwise, any existing destination metadata directory for the tool is replaced. The registration script is also overwritten.

The generated script references the completion helper in the published `StructuredDataExtraction` module. Keep that module at its existing location, or regenerate the script after moving it.

### 3. Enable lazy loading

Install `PSNativeToolCompletion` following its [installation instructions](https://github.com/daxian-dbw/PSNativeToolCompletion#installing-latest-version-from-main). In PowerShell 7.6 or later, import it:

```powershell
Import-Module PSNativeToolCompletion
```

Add that import to your PowerShell profile to enable lazy loading in future sessions.

When you first press Tab for `winget`, `PSNativeToolCompletion` discovers the generated script and loads the completer on demand. The completer reads the relevant command metadata as needed and caches parsed JSON in memory.

You do not need an AI endpoint configured for completion, and you do not need to rerun extraction at startup.

### Supported completions

- Subcommands at different levels of the command hierarchy.
- Long option names, aliases, and short forms.
- Enumerated option values recorded in the metadata.
- Description tooltips for options and subcommands.

The completer does not generate dynamic values for arbitrary arguments. Coverage and accuracy depend on the CLI help and the extracted metadata; review AI-generated metadata before relying on it.

**Known limitations:** The skill omits a lone `-` and spellings beginning with `/` or `+` from generated JSON, while retaining supported aliases such as `-l` and `--login`. The bundled PowerShell completer does not complete values that must be attached with `=`, such as `git remote add --mirror=fetch`. Type those values manually.

### Try completion in the current session

To register completion immediately without `PSNativeToolCompletion`, use:

```powershell
Use-CLIMetadata -MetadataDir .\metadata\winget
```

This registers the completer for the current session only. Metadata is still read and cached on demand. Use `New-CLICompleter` with `PSNativeToolCompletion` for persistent, lazy-loaded registration across sessions.

## CLI Extraction Options

| Parameter | Description |
|-----------|-------------|
| `-ToolName` | CLI to invoke. Prefer its command name, such as `winget`, `az`, or `git`. Required. |
| `-OutputDir` | Parent directory for the tool's metadata folder. Required. |
| `-DataConfig` | Configuration from `New-CLIDataConfig` or `New-StructuredDataConfig`. Otherwise the bundled CLI schema and prompt are used. |
| `-CustomPrompt` | Replace the bundled prompt while retaining the built-in schema. Cannot be combined with `-DataConfig`. |
| `-MaxDepth` | Number of subcommand levels below the root to extract. Default: `10`; allowed range: `1`–`50`. |
| `-HelpFlag` | Help argument used for every command. Defaults to `-h` for Git and `--help` for other tools. |
| `-Force` | Regenerate existing metadata instead of reusing it. |

### Resume or refresh an extraction

Existing JSON files are reused by default, including their subcommand lists. Rerun the same command to resume an interrupted extraction:

```powershell
Invoke-CLIMetadataExtraction -ToolName winget -OutputDir .\metadata
```

To regenerate metadata after a CLI update and refresh the installed resources:

```powershell
Invoke-CLIMetadataExtraction -ToolName winget -OutputDir .\metadata -Force
New-CLICompleter -MetadataDir .\metadata\winget
```

Start a new session to use the refreshed resources if completion was already loaded.

### Customize help discovery

```powershell
Invoke-CLIMetadataExtraction -ToolName mytool -OutputDir .\metadata `
    -HelpFlag '-h' -MaxDepth 3
```

One help argument is used throughout the command hierarchy. Only subcommands discovered in help are traversed.

Git defaults to `-h` to avoid opening its full manual in a browser. Its short help contains less detail, and root help lists only common commands, so extraction may not cover every Git command.

### Customize the prompt or schema

To replace the extraction prompt while retaining the bundled CLI schema:

```powershell
$prompt = Get-Content .\custom-cli-prompt.md -Raw
Invoke-CLIMetadataExtraction -ToolName winget -OutputDir .\metadata -CustomPrompt $prompt
```

For full schema and prompt control:

```powershell
$config = New-StructuredDataConfig `
    -SchemaFile .\schema\cli-command-schema.json `
    -Prompt 'Extract all options, aliases, subcommands, and explicitly enumerated option values.'

Invoke-CLIMetadataExtraction -ToolName winget -OutputDir .\metadata -DataConfig $config
```

Keep custom schemas compatible with the bundled CLI schema if their output will be used by the completion helpers.

---

## General-Purpose Structured Extraction

`Get-StructuredData` is the main cmdlet. It sends `InputText` to the configured AI model and returns a JSON string. There are four ways to use it depending on how much control you need over the output shape.

### Output

The cmdlet always outputs a **raw JSON string**. Pipe to `ConvertFrom-Json` to get a PowerShell object:

```powershell
$result = "..." | Get-StructuredData -Prompt "..." | ConvertFrom-Json
```

Use `-Verbose` to see the system prompt that was sent to the model.

---

### Mode 1 — Prompt only (free-form JSON)

Use `-Prompt` alone when you want JSON output but don't need to enforce a specific schema. The prompt must fully describe the desired output shape because no schema is passed to the model.

```powershell
$text = "John Smith, age 34, works at Contoso as a software engineer. Email: j.smith@contoso.com"

$json = Get-StructuredData -InputText $text `
    -Prompt "Extract the person's name, age, company, job title, and email as a JSON object."

$json | ConvertFrom-Json
```

---

### Mode 2 — Inline JSON schema

Use `-Schema` to pass a JSON Schema string. The schema is sent to the model as the requested response format. An optional `-Prompt` replaces the default schema extraction system prompt; it is not appended to it.

```powershell
$schema = @'
{
  "type": "object",
  "required": ["name", "email"],
  "properties": {
    "name":  { "type": "string" },
    "email": { "type": "string" },
    "age":   { "type": ["integer", "null"] }
  },
  "additionalProperties": false
}
'@

$text = "Jane Doe, 29, jane@example.com"

$json = Get-StructuredData -InputText $text -Schema $schema
$json | ConvertFrom-Json
```

Provide a complete extraction instruction when specifying `-Prompt`:

```powershell
Get-StructuredData -InputText $text -Schema $schema `
    -Prompt "Extract the person's name, email, and age according to the schema. The email may appear after 'contact:' or 'email:' prefixes. Use null for missing age."
```

---

### Mode 3 — Schema file

Use `-SchemaFile` when your schema lives on disk. The file is read each call, so for batch processing use Mode 4 instead.

```powershell
Get-StructuredData -InputText $text -SchemaFile '.\schema\cli-command-schema.json'
```

---

### Mode 4 — Reusable config (recommended for batch processing)

For custom CLI help input, use `New-CLIDataConfig` to reuse the bundled CLI
schema without finding the schema file yourself:

```powershell
$prompt = Get-Content .\git-prompt.md -Raw
$config = New-CLIDataConfig -Prompt $prompt
Get-StructuredData -InputText $helpText -DataConfig $config
```

Omit `-Prompt` to use the bundled prompt. Each call returns a fresh object, so
you can also change `$config.SystemPrompt` after creating it.

Use `New-StructuredDataConfig` to build a `StructuredDataConfig` object once, then pass it via `-DataConfig` for every subsequent call. This avoids re-reading the schema file on every input and lets you customise the system prompt, schema name, and schema description once up front.

```powershell
# Build the config once
$config = New-StructuredDataConfig `
    -SchemaFile '.\schema\cli-command-schema.json' `
    -SchemaName  'cli-command' `
    -Prompt 'Extract CLI options and subcommands according to the schema, including options listed under "Global Arguments".'

# Use it for many inputs
$helpTexts | ForEach-Object {
    Get-StructuredData -InputText $_ -DataConfig $config | ConvertFrom-Json
}
```

`New-StructuredDataConfig` also accepts an inline schema string via `-Schema` instead of `-SchemaFile`:

```powershell
$config = New-StructuredDataConfig -Schema $schema -Prompt "Use null for any field not mentioned."
```

**`New-StructuredDataConfig` parameters**

| Parameter            | Required    | Description                                                                       |
|----------------------|-------------|-----------------------------------------------------------------------------------|
| `-Schema`            | Yes (or -SchemaFile) | JSON Schema as an inline string                                       |
| `-SchemaFile`        | Yes (or -Schema)     | Path to a JSON Schema file                                            |
| `-Prompt`            | No          | Replaces the default schema extraction system prompt                              |
| `-SchemaName`        | No          | Logical name for the schema sent to the API (default: `structured-data-extraction`) |
| `-SchemaDescription` | No          | Description of the schema sent to the API                                         |

---

## Pipeline Input

`Get-StructuredData` accepts `-InputText` from the pipeline. Each piped value is processed as a separate extraction call:

```powershell
# Extract from multiple files
Get-ChildItem .\logs\*.txt | Get-Content -Raw |
    Get-StructuredData -DataConfig $config |
    ConvertFrom-Json
```

---

## Error Handling

- If `Set-AIEndpoint` has not been called, `Get-StructuredData` terminates with error ID `EndpointNotConfigured`.
- If the model returns invalid JSON, up to 3 total attempts are made. After all attempts fail, a non-terminating error with ID `JsonExtractionFailed` is written. Use `-ErrorAction Stop` to turn it into a terminating error.
- If a schema file cannot be read, configuration or extraction fails.
- `Get-StructuredData` checks that the response is valid JSON but does not independently validate it against the requested schema.
- `Invoke-CLIMetadataExtraction` additionally validates newly generated JSON against its configured schema before saving it. On validation failure, it saves the response to a temporary file and reports the location before throwing.

```powershell
# Stop on extraction failure
Get-StructuredData -InputText $text -DataConfig $config -ErrorAction Stop
```

For lazy-loading issues, check that PowerShell is version 7.6 or later, `PSNativeToolCompletion` is imported, and the published extraction module has not moved. Use `Get-CompletionScript` from `PSNativeToolCompletion` to inspect installed registration scripts.

---

## Quick Reference

```
Set-AIEndpoint   -Model <string> -ApiKey <securestring> [-BaseUrl <string>] [-PassThru]
Get-AIEndpoint

New-StructuredDataConfig  -Schema <string>     [-Prompt <string>] [-SchemaName <string>] [-SchemaDescription <string>]
New-StructuredDataConfig  -SchemaFile <string> [-Prompt <string>] [-SchemaName <string>] [-SchemaDescription <string>]
New-CLIDataConfig [-Prompt <string>]

Get-StructuredData  -InputText <string>  -Prompt <string>                           # free-form JSON
Get-StructuredData  -InputText <string>  -Schema <string>     [-Prompt <string>]    # inline schema
Get-StructuredData  -InputText <string>  -SchemaFile <string> [-Prompt <string>]    # schema file
Get-StructuredData  -InputText <string>  -DataConfig <StructuredDataConfig>         # reusable config

Invoke-CLIMetadataExtraction -ToolName <string> -OutputDir <string> [-DataConfig <object>] [-MaxDepth <int>] [-HelpFlag <string>] [-Force]
Invoke-CLIMetadataExtraction -ToolName <string> -OutputDir <string> -CustomPrompt <string> [-MaxDepth <int>] [-HelpFlag <string>] [-Force]

New-CLICompleter -MetadataDir <string>   # generate lazy-loading resources
Use-CLIMetadata -MetadataDir <string>   # register completion in this session
```
