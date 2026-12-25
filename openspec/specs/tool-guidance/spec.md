# tool-guidance Specification

## Purpose
Guidance lets a person keep how they want agents to work in their workspace once, and gives each tool on each system, and a remote chat app, the text meant for it without editing a file the person wrote.

## Requirements

### Requirement: Guidance pieces
A workspace MAY hold Markdown pieces in `guidance/`, each optionally naming tools and systems. The system SHALL compose, in file-name order, the pieces for one tool on one system; a piece naming no tools SHALL reach every local tool and never `chat`. Unknown fields, tools or systems, and more than 12,000 characters for one tool, SHALL refuse.

#### Scenario: Two tools, two texts
- **WHEN** a workspace has a piece naming nothing, one for `codex` on `macos` and one for `chat`
- **THEN** Codex on macOS gets the first two in order, Codex on Linux the first, and `chat` only the third

#### Scenario: Pieces that can't be used
- **WHEN** a piece names an unknown tool, the pieces for a tool are too long, or a `chat` piece holds the workspace's path
- **THEN** `validate` and `guidance` refuse, naming the piece or the tool

### Requirement: Guidance files
`agents guidance` SHALL write a tool's text to a file wholly its own where that tool reads personal instructions, only when the path is free or holds what Context Kit wrote. Any other content and symbolic links SHALL be left untouched and reported. Tools with no such file SHALL be `unsupported`.

#### Scenario: Each tool its own file
- **WHEN** guidance is turned on for Claude Code, Codex, Antigravity and Cursor
- **THEN** each of the first three has a file with its own text in the place its documentation names, and Cursor is `unsupported`

#### Scenario: Someone else's file
- **WHEN** `AGENTS.md` exists with a person's text, or with exactly the guidance text, or is a symbolic link
- **THEN** it is `conflict`, unchanged, and the message says how to migrate

#### Scenario: Edited since
- **WHEN** a guidance file was edited and is refreshed, and then with `--force`
- **THEN** it is kept as `edited`, and then replaced with the edited copy saved beside it

#### Scenario: Interrupted write
- **WHEN** a write is killed between placing the file and recording it, and guidance is turned on again
- **THEN** the file is recognized as Context Kit's and holds the current text

#### Scenario: A second workspace
- **WHEN** a workspace that doesn't own this machine's launcher turns guidance on
- **THEN** it refuses with `WORKSPACE_CONFLICT` and writes nothing

### Requirement: Guidance stays current
Sync after a pull SHALL refresh the files of tools that are on and remove a file whose text became empty. `agents status` SHALL report each file's state, and turning a tool off or uninstalling SHALL remove its unedited file.

#### Scenario: A pull changes a piece
- **WHEN** a pull edits a piece, and a later one deletes `guidance/`
- **THEN** after the hook runs the files hold the new text, and then are gone

#### Scenario: Status and removal
- **WHEN** a piece changes without a sync, and guidance is then turned off
- **THEN** status says `stale`, and afterwards the file is gone and status says `off`

### Requirement: Guidance over MCP
`get_guidance` SHALL return, over HTTP, the `chat` text whatever the client is named, and over stdio the text for the tool given or, without one, for the client's declared name. Over HTTP a session's `instructions` SHALL hold the `chat` text, up to 2,000 characters.

#### Scenario: A remote client
- **WHEN** clients named `claude-ai` and `codex-mcp-client` connect over HTTP
- **THEN** both get the `chat` text from `get_guidance` and in `instructions`, and none of the local pieces

#### Scenario: Nothing local leaks
- **WHEN** a local piece is invalid, or a `chat` piece is, and a remote client connects, validates and asks for guidance
- **THEN** no answer names a local piece or path, and the session still starts

#### Scenario: A local client
- **WHEN** clients named `codex-mcp-client` and `something-else` connect over stdio, and a piece is then edited
- **THEN** the first gets Codex's text and the second the pieces naming no tools, and the next call has the edit
