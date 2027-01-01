# Worked case: `git remote`

- In `git remote -h`, `git remote add [...]` and `git remote [-v | --verbose] show [...]` identify `add` and `show` as children. The parent owns `-v` / `--verbose`; `add` owns its `-f` / `--fetch` group and `show` owns `-n`. Repeated `set-url` alternatives describe one child, not several. A child like `remove` can legitimately have no options.
- Read `git remote <child> -h` for each child's options. For prose or unclear syntax, use the `git-remote` manual matching the installed version, fetched as text rather than opening an interactive help viewer.
- From the repository root, verify the completed `metadata/git/remote` subtree against the installed Git binary, without relying on an agent-authored inventory:

  ```sh
  node .github/skills/cli-completion-metadata/scripts/verify-metadata.js metadata/git/remote --git-remote
  ```

  This mode independently reads the short help, joins indented synopsis continuations to their usage line, and checks child flags advertised in the parent synopsis against each child's option table. If help sources disagree, investigate with version-matched docs; if the help format is unsupported, use the explicit inventory workflow in the main skill. This checks coverage against the selected help, not undocumented options or the semantic accuracy of descriptions.

- **Known completion limitation:** Keep `fetch` and `push` in the `--mirror` metadata. The bundled PowerShell completer does not attach them with `=`; users should type `--mirror=fetch` or `--mirror=push` manually.
