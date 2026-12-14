## MODIFIED Requirements

### Requirement: Generated skills
`agents install` SHALL install the workspace's generated skills (the `my-repos` routing skill and the `my-hubs` topic skill) alongside addon skills, always as copies even with `--link`, record them like other skills, and remove an unchanged installed generated skill when the workspace no longer generates it.

#### Scenario: Install the routing skill
- **WHEN** a workspace registers a repository and a caller runs `agents install --link` for both agents
- **THEN** each agent's skill directory has a copied `my-repos` skill, and status reports it installed

#### Scenario: Last repository removed
- **WHEN** the workspace's only Repository concept is deleted and a caller installs again
- **THEN** the installed `my-repos` skill is removed

#### Scenario: Install the topic skill
- **WHEN** a workspace has hubs and a caller runs `agents install --link` for both agents, then edits a hub's `keywords` and runs `repos sync`
- **THEN** each agent gets a copied `my-hubs` skill, status reports it installed, and after the sync each installed copy names the new keyword

## ADDED Requirements

### Requirement: Topic routing skill
The workspace SHALL generate a `my-hubs` skill whenever it has a hub. Its description SHALL name each workspace hub by title (the whole id as words when it has none), then keywords as they fit 1024 code points, reporting skipped names by hub id. Its body SHALL list each hub's id, title, keywords and description and tell agents to read one with `get_context` or `context`. Mounted hubs SHALL NOT be listed.

#### Scenario: Topic names reach the description
- **WHEN** a workspace has a hub `team/garden` with title `Garden notes` and keywords `compost` and `seed swaps`, a hub `team/fruit` with no title, and a fetched mount, and the skill is rendered
- **THEN** its description names `Garden notes (compost, seed swaps)` and `team fruit`, its body gives the read command for both hubs through the portable entry point, nothing names the mount's hub, and it passes the bundled-skill frontmatter rules for both agents

#### Scenario: Too many topic names
- **WHEN** a workspace's hub titles and keywords together exceed 1024 code points and a caller runs `repos sync`
- **THEN** the description is at most 1024 code points, no keyword is named while a title that would fit is left out, and the sync reports each skipped name by hub id
