# agent-installation

## ADDED Requirements

### Requirement: Guidance installed into tools
At user scope, `agents install` SHALL write each selected tool's guidance where that tool reads a person's own instructions, and sync SHALL refresh or remove it as the workspace changes. Tools with no such place SHALL be reported `unsupported`.

#### Scenario: Install, edit, remove
- **WHEN** guidance is installed for Claude Code, Codex, Gemini CLI and Copilot CLI, a piece is edited and pulled, and `guidance/` is later removed
- **THEN** each tool's file holds its own rendering, then the new one, then nothing of it

#### Scenario: Cursor
- **WHEN** guidance is installed for Cursor
- **THEN** it is `unsupported`, and the reason says the MCP server serves it

### Requirement: A person's own instructions are kept
In a file the person also writes, guidance SHALL occupy one marked block and every other byte SHALL stay. An edited block SHALL be kept unless `--force`; damaged markers and symbolic links SHALL refuse without writing. Uninstall SHALL remove the block, and the file only if install created it and nothing else is in it.

#### Scenario: A file with other text
- **WHEN** guidance is installed into an `AGENTS.md` with text before and after, refreshed, and uninstalled
- **THEN** the other text is byte for byte the same throughout

#### Scenario: Edited, damaged or linked
- **WHEN** the block was edited, a marker is missing, or the file is a symbolic link
- **THEN** install reports `edited`, `GUIDANCE_MALFORMED` or `SYMLINKED_PATH`, and the file is unchanged

#### Scenario: Codex's override file
- **WHEN** `AGENTS.override.md` holds text in Codex's home
- **THEN** the block goes there, since Codex reads only that file

### Requirement: A shell for agents
When the workspace has `guidance/shell.sh`, installing for Claude Code SHALL add one `SessionStart` hook entry that loads it into the shells Claude Code starts, and never touch the person's own shell files. Other hooks SHALL be kept, and removing the file SHALL remove the entry.

#### Scenario: Loaded and removed
- **WHEN** a workspace with `guidance/shell.sh` is installed, its hook is run with `CLAUDE_ENV_FILE` set, and the file is then deleted and synced
- **THEN** the environment file holds the script the first time, and afterwards the entry is gone and other hooks remain
