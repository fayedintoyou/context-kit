## ADDED Requirements

### Requirement: Hub names
A hub manifest MAY carry `title`, a non-blank string of at most 80 code points, and `keywords`, a list of at most 20 distinct non-blank strings of at most 60 code points each, neither holding a control or format character, newline or backtick. Validation SHALL fail naming the hub and field for any other value. `list_hubs` SHALL report a hub's title and keywords when declared.

#### Scenario: Hub with a title and keywords
- **WHEN** a hub's `hub.json` declares `title` `Garden notes` and `keywords` `["compost"]`, and a caller runs `validate` and `list_hubs`
- **THEN** validation succeeds and `list_hubs` reports that title and keyword for the hub

#### Scenario: Invalid hub names
- **WHEN** a hub declares a blank `title`, a title of 81 code points, a title holding a newline or a backtick, `keywords` as a string, or 21 keywords
- **THEN** `validate` fails with `INVALID_MANIFEST` naming the hub's manifest and the field
