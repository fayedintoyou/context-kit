# tool-guidance

## ADDED Requirements

### Requirement: Guidance pieces
A workspace MAY hold Markdown pieces in `guidance/`, each optionally naming the tools and systems it is for. The system SHALL render, in file-name order, the pieces for one tool on one system, and refuse unknown fields, tools or systems with `INVALID_GUIDANCE` and a result over 12,000 characters with `GUIDANCE_TOO_LARGE`.

#### Scenario: Two tools, two texts
- **WHEN** a workspace has a piece for every tool, one for `codex` on `macos` and one for `chat`, and guidance is printed for each tool on macOS and on Linux
- **THEN** Codex on macOS gets the first two, Codex on Linux the first, and `chat` the first and third

#### Scenario: A piece that can't be read
- **WHEN** a piece names an unknown tool, or the pieces for a tool are too long together
- **THEN** `validate` and `guidance` refuse, naming the file or the tool and its size

### Requirement: Pointers fit the reader
A piece SHALL name hub documents as `{{concept <hub>:/<concept>}}`, rendered as the document's path in this machine's clone for tools with files and as the `read_concept` call for `chat`. `validate` SHALL refuse a pointer to a document that doesn't exist, and `{{workspace}}` in a piece that can reach `chat`.

#### Scenario: One pointer, two readers
- **WHEN** a piece pointing at a concept is rendered for `claude` and for `chat`
- **THEN** the first holds a path that opens the document and the second the `read_concept` arguments that return it, with no local path

### Requirement: Guidance for the connected client
The MCP server SHALL tell the client's tool from the name it declares, treating unknown clients over HTTP as `chat`, and SHALL offer that tool's guidance through `get_guidance` and, unless this workspace installed it into that tool on this machine, through `instructions` cut to 2,000 characters.

#### Scenario: A phone app connects
- **WHEN** a client named `claude-ai` connects over HTTP
- **THEN** its `instructions` and `get_guidance` hold the `chat` pieces and no path on the serving machine

#### Scenario: A tool that already has it
- **WHEN** Codex connects over stdio, with its guidance installed and then without
- **THEN** `instructions` are absent the first time and hold Codex's guidance the second, and `get_guidance` returns it both times

#### Scenario: An edit while the server runs
- **WHEN** a piece changes after a client connected
- **THEN** its next `get_guidance` returns the new text
