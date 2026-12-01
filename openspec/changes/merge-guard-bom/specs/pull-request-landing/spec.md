## MODIFIED Requirements

### Requirement: A tripwire on raw merges
For Claude Code, installing agents SHALL add a PreToolUse hook that denies a shell command with a raw `gh pr merge`, or a `gh api` PUT to a pull request's merge endpoint, in any segment, flag order or ordinary quoting, as the token and segment contract defines (not inside `sh -c` or `eval` strings), pointing to `context-kit pr land`. Other commands SHALL run untouched. A payload starting with a UTF-8 byte-order mark SHALL be read without it.

#### Scenario: A raw merge is caught
- **WHEN** an agent in Claude Code runs `gh pr merge 5`, `gh api -X PUT repos/o/r/pulls/5/merge`, or `GH_DEBUG=1 gh api --method=put "/repos/o/r/pulls/5/merge"` chained after `context-kit pr land`
- **THEN** each is denied with Claude Code's deny decision and a message to use `context-kit pr land`

#### Scenario: Other commands run
- **WHEN** an agent runs `gh pr view 5`, `gh api repos/o/r/pulls/5`, a GET of the merge endpoint, or `echo "gh pr merge"`
- **THEN** the hook produces no decision and the command runs

#### Scenario: Payload with a byte-order mark
- **WHEN** the hook's payload for a raw merge starts with a UTF-8 byte-order mark, as Windows PowerShell 5.1 pipes it
- **THEN** it is denied as it is without the mark
