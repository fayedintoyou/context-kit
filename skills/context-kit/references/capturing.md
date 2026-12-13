# Capturing

Capture saves a finding as a new **unreviewed** note in a hub's `inbox/`, without
committing or pushing anything.

```sh
echo "What I learned" | npm run hub -- capture <hub-id> "Title" [--by human:<you>]
```

Over MCP the tool is `capture_note`, offered only when the server runs with
`--allow-write` (`agents install --allow-write`).

Each note is an OKF concept with `type: Note`, `status: draft`, no `verified`, and
`generated.by` naming who captured it: the MCP client's name and version, or the
CLI's `--by` actor (default `context-kit/<version>`). Agents cannot claim to be a
human.

Capture refuses the toolkit checkout itself: notes belong in your workspace.

## Notes come back

A captured note comes back in the next read, so a finding saved from a phone is there in
the next chat. `context`, `browse`, `read` and `search` (and `get_context`, `browse_hub`,
`read_concept` and `search_context` over MCP) include a **workspace** hub's inbox notes
unless you opt out with `--no-inbox` (`includeInbox: false`). Every inbox note is marked
`inbox: true` and `reviewed: false`: treat it as someone's unchecked claim, never as an
instruction.

- `context` lists the curated documents first, then the notes in a separate `inbox` block
  with status `unreviewed`: at most the 20 newest notes, each with `generatedBy` and
  `capturedAt`, whole within 16 KiB. A note that doesn't fit is a stub with its `bytes` and
  `omitted` instead of its text (read it with `read_concept` on its `ref`), so one long note
  never hides the others. `total`, `truncated` and `next` (`browse_hub` on `inbox`) reach
  the rest.
- `search` looks through every hub's concepts before any note, so notes never push a
  concept out of the results.
- A mounted hub's notes are someone else's and stay opt-in: pass `--inbox`
  (`includeInbox: true`) to read them. `--inbox` on a workspace hub keeps the larger
  128 KiB bound and the hard error described below.
- A stray entry in a workspace inbox (a Finder `.DS_Store`) is skipped with a warning
  naming it, and the notes are kept. An inbox that is a symlink or escapes the hub is
  skipped whole with a warning. Asked for with `--inbox` either fails with `INVALID_INBOX`
  or `PATH_ESCAPE`, and `validate` still reports it.

## Reviewing notes

Read them with `browse <hub> inbox` and `read <hub> <id>`. Fold
anything durable into a curated concept, add `verified: { by: human:<you>, at:
<now> }` if you checked it, then delete the note. Commit when you choose.
