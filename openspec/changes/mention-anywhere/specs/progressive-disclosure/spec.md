## RENAMED Requirements

- FROM: `### Requirement: Inbox stays opt-in`
- TO: `### Requirement: Inbox included and marked`

## MODIFIED Requirements

### Requirement: Inbox included and marked
Browse, read and search SHALL include a workspace hub's inbox notes unless the caller opts out (`includeInbox: false`, `--no-inbox`), and a mounted hub's only when the caller requests the inbox (`includeInbox: true`, `--inbox`). Every included inbox note SHALL be marked `inbox: true` and `reviewed: false`. A workspace inbox that is not a real directory of notes SHALL be skipped with a warning unless the inbox was requested.

#### Scenario: Inbox by default
- **WHEN** a workspace hub has a captured note and a caller browses, reads and searches with no inbox option, over the CLI and over MCP
- **THEN** the note is listed, readable and found, each time marked `inbox: true` and `reviewed: false`, and curated concepts carry no `reviewed` field

#### Scenario: Inbox requested
- **WHEN** a hub has a captured note and a caller browses, reads and searches with the inbox opted out (`--no-inbox`, `includeInbox: false`) and then with it requested
- **THEN** the note is hidden and unreadable at first, then listed, readable and found as an inbox note

#### Scenario: Mounted inbox stays opt-in
- **WHEN** a fetched mount's hub has an inbox note and a caller searches and browses the mount with no inbox option, then with the inbox requested
- **THEN** the note is absent at first, then found and listed, marked `inbox: true` and `reviewed: false`

#### Scenario: Malformed inbox does not break default reads
- **WHEN** a workspace hub's inbox holds a `.DS_Store` file and a caller searches, browses the hub and retrieves its context with no inbox option, then searches with the inbox requested
- **THEN** the first three succeed with the hub's concepts and a warning naming the hub's inbox, and the requested search fails with `INVALID_INBOX`

## ADDED Requirements

### Requirement: Inbox matches come last
Search SHALL scan every hub's concepts before any inbox note, so that inbox matches never displace concept matches from the result limit or the scan budget.

#### Scenario: Notes do not crowd out concepts
- **WHEN** a workspace hub's inbox holds 60 notes matching a word, another hub has one non-curated concept matching it, and a caller searches for the word
- **THEN** the concept's match is in the results ahead of every inbox match, and the results are truncated at the limit
