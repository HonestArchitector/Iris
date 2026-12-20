# Security

[Русская версия](SECURITY.ru.md)

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/HonestArchitector/Iris/security/advisories/new):
what is affected, how to reproduce it, and which version. You will get an answer within a week; a fix is released as a
new version of the affected packages on the Visual Studio Marketplace.

Supported versions: the latest published version of each package. Older versions get no fixes.

## What Iris (Nomos) runs

Iris reads code and runs programs locally, so it is worth knowing which:

- **The VS Code extension (`honestarchitector.iris`)** runs the native language analyzers. Without `iris.json`, they
  come from the installed language packs (`nomos-*`); with it, the `command`, `cwd`, and `env` of each analyzer in
  `iris.json` are run as written. Runtimes (Python, Java, Ruby, .NET) are found through other extensions, settings,
  environment variables, and `PATH`.
- **Built-in AI chat & MCP server** (integrated into the core extension, D-073): chat participants (`@iris-review`,
  `@iris-perf`, `@iris-arch`) run `git` in the folder (with the file system monitor turned off and repository config
  hooks disabled) and pass the analysis and selected functions only to the VS Code language model (`vscode.lm`) you
  explicitly invoke. The embedded MCP server only reads the analysis snapshot and files under the analyzed root.
- **Built-in Structural Metrics** runs nothing; it renders the core's analysis locally.
- **`iris-ci` / `iris-ci`** and **`iris` / `iris-cli` / `iris-cli`** run the analyzers in your CI pipeline or terminal;
  `iris scan --upload` sends only `facts.json` (structural metadata, no source code) to the All In Eye (AINE) URL you
  explicitly configure.

None of the extensions works in an untrusted folder ([Workspace Trust](https://code.visualstudio.com/docs/editor/workspace-trust)):
VS Code keeps them disabled there until you trust the folder. Trust a folder only when you trust its `iris.json` and
its workspace settings. The analyzers themselves parse source text and run none of the analyzed code.
