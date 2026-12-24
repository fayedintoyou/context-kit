# Proposal

## Why

`--skip-review` accepts any change with any reason, and the refusal that asks for a review
offers it as an equal choice. Of 22 real landings that skipped review, sixteen changed 0
to 39 lines outside tests, as meant. The others changed 43, 50, 67, 75, 444 (a head moved
after its review) and 3,582.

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
