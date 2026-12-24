# pull-request-landing

## MODIFIED Requirements

### Requirement: Review before substantial work lands
Work SHALL be substantial unless every changed path matches the policy's routine exemption; no label makes it routine, and workflow files, `.context-kit/`, OpenSpec deltas and the `substantial` label always make it substantial. It SHALL land only with an output review record approving its head SHA, the newest for that SHA deciding, or a `--skip-review` reason posted first, which a change over 40 lines outside tests and routine paths, or the policy's `skipReview.maxLines`, SHALL NOT use.

#### Scenario: Source changes are substantial
- **WHEN** a pull request changing source files, labelled `routine`, is landed without a review record
- **THEN** the command refuses with `REVIEW_MISSING`, naming the files that made it substantial

#### Scenario: A docs-only change is routine
- **WHEN** a pull request changing only paths the policy exempts is landed without a review record
- **THEN** it merges, and the result names the exemption

#### Scenario: Stale, planning and malformed records
- **WHEN** a substantial pull request's only records are an approval for an older SHA, a plan-phase approval, and a record missing a field
- **THEN** the command refuses with `REVIEW_MISSING`, reporting them as stale, not applicable and malformed

#### Scenario: A later record supersedes an approval
- **WHEN** a substantial pull request has an approval for its head followed by a changes-requested record for the same head
- **THEN** the command refuses with `REVIEW_MISSING`; and with a later approval again, it merges citing that record

#### Scenario: An explicit skip
- **WHEN** a substantial pull request without a review record is landed with `--skip-review` and a reason
- **THEN** a comment recording the skip and its reason is posted before the merge, and the result reports the skip

#### Scenario: A skip too large to go unread
- **WHEN** a substantial pull request changing 41 lines of source is landed with `--skip-review`, and another changing 40 lines of source and hundreds of its tests and routine docs
- **THEN** the first refuses with `REVIEW_SKIP_TOO_LARGE`, posting nothing and naming the size, the limit and how to get a review, and the second merges
