# Proposal

## Why

`--skip-review` accepts any change with any reason, and the refusal that asks for a review
offers it as an equal choice. In one workspace's history, landings that skipped review were
mostly 0 to 39 lines, as meant, but also product changes of 43 to 75 lines and one of
3,582. In repeated trials an agent asked to build a small feature skipped its review in
five of six runs with today's messages.

## What Changes

- `--skip-review` refuses (`REVIEW_SKIP_TOO_LARGE`) when the pull request changes more than
  40 lines outside its tests and the policy's routine paths. A policy can set
  `skipReview.maxLines`.
- Both refusals say how to get the review: one fresh agent, the diff and the brief, a record.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pull-request-landing`: `Review before substantial work lands` bounds the skip, and gains a
  scenario for it.

## Impact

- **Code:** `lib/landing.mjs`.
- **Behavior:** a skip that landed before can now refuse. The way through is a review record,
  or a larger `skipReview.maxLines` in the repository's policy.
- **Tests:** `test/e2e/landing.test.mjs`.
