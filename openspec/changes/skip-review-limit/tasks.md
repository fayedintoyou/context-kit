# Tasks

## 1. A limit on skipped reviews

- [x] 1.1 Refuse `--skip-review` over the limit, read `skipReview.maxLines` from the policy, and
  say in both refusals how to get a review (`lib/landing.mjs`). Verify with
  `test/e2e/landing.test.mjs` linked to `pull-request-landing / A skip too large to go unread`.
- [x] 1.2 Document the limit in `docs/delivery.md` and the `commands` help topic.
