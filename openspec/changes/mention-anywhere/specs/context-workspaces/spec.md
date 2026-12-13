## MODIFIED Requirements

### Requirement: Bounded context retrieval
The system SHALL list hubs, retrieve curated documents and declared skills, and search literal text with bounded output. Retrieving a workspace hub's context SHALL include its captured notes in a separate block marked unreviewed, after the curated documents and within the output bounds, unless the caller opts out; a mounted hub's notes SHALL be included only on request.

#### Scenario: Read curated context
- **WHEN** a caller retrieves a workspace hub's context with `--no-inbox` or `includeInbox: false`
- **THEN** only curated documents and skill references are returned

#### Scenario: Captured note comes back in the next read
- **WHEN** an HTTP MCP client with writes allowed captures a note to a workspace hub, and a second client then calls `get_context` for that hub with no inbox option
- **THEN** the result lists the curated documents first and the note in its `inbox` block with status `unreviewed`

#### Scenario: Explicit inbox request unchanged
- **WHEN** a caller retrieves a mounted hub's context with `includeInbox: true` and then with no inbox option
- **THEN** the first result has the mount's notes in its `inbox` block and the second has no `inbox` block
