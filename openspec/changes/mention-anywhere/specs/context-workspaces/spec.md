## MODIFIED Requirements

### Requirement: Bounded context retrieval
The system SHALL list hubs, retrieve curated documents and declared skills, and search literal text with bounded output. Retrieving a workspace hub's context SHALL include its captured notes, newest first, in a separate block marked unreviewed, after the curated documents and unless the caller opts out: whole notes within 16 KiB of content by default, a note that does not fit shown as a stub, each with its author and capture time. A mounted hub's notes SHALL be included only on request.

#### Scenario: Read curated context
- **WHEN** a caller retrieves a workspace hub's context with `--no-inbox` or `includeInbox: false`
- **THEN** only curated documents and skill references are returned

#### Scenario: Captured note comes back in the next read
- **WHEN** an HTTP MCP client with writes allowed captures a note to a workspace hub, and a second client then calls `get_context` for that hub with no inbox option
- **THEN** the result lists the curated documents first and the note in its `inbox` block with status `unreviewed`

#### Scenario: Explicit inbox request unchanged
- **WHEN** a caller retrieves a mounted hub's context with `includeInbox: true` and then with no inbox option
- **THEN** the first result has the mount's notes in its `inbox` block and the second has no `inbox` block

#### Scenario: Default inbox budget
- **WHEN** a workspace hub's inbox holds 20 notes of 10 KiB each and a caller retrieves its context with no inbox option, then with `includeInbox: true`
- **THEN** the first result's `inbox` block holds the newest note whole within 16 KiB and a stub for each of the others, with `generatedBy` and `capturedAt` on every entry, `total` 20, `truncated` true and `next` naming `browse_hub` on `inbox`, and the second holds more whole notes within the 128 KiB output bound

#### Scenario: Long note does not hide older notes
- **WHEN** a workspace hub's newest inbox note is 24 KiB and two older notes are short, and a caller retrieves its context with no inbox option, then with `includeInbox: true`
- **THEN** the first result lists the long note as a stub with its `bytes` and `omitted`, then both short notes whole, and the second returns all three whole
