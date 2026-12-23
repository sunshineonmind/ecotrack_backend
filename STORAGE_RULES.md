# Storage rules and physical layers

## Behaviour
- The current plan remains 10 columns × 6 rows. X and Y are zero-based; Z starts at 1 on the ground. A cell can contain different waste codes on different physical layers. A bag cannot occupy an existing slot or be left unsupported.
- The configurable catalogue stores a unique code, colour, description and one optional compatibility group. Colours derive from the catalogue. No real waste codes, chemistry classifications or regulatory thresholds are seeded.
- Rule selectors are exact waste code, configured group, or all. Same-cell and proximity rules consider the complete stack. Proximity includes diagonals and the same cell. Vertical contact refers to consecutive levels. Minimum distance is in horizontal cell-centre units, not metres. Grouping is directional: if other matching target bags exist, a source must share a cell or neighbour one of them.
- New rules default to inactive with blocking severity. Before activating, the responsible qualified professional must validate both the rule and the actual storage site. This model does not determine legal or physical safety (weights, dimensions, containment, segregation, real scale, maximum safe stacking and emergency access are not yet modelled).
- Rule versions are immutable snapshots. Changes are serialized with bag changes and never rearrange existing bags; the audit identifies affected maps. A fresh layout revision is required on mutation. The server blocks new physical/rule violations, and blocks continuing conflicts involving a moved/edited bag; unrelated fixes can proceed.
- The storage event table retains snapshots for add/edit/move/remove, including earlier movements when a bag is removed. Movement history is persisted but there is not yet a full history viewer.

## API and rollout
1. Apply migration 004 via the existing migration runner (the runner now uses the same DB connection for session variables). It is additive to the existing database; backup/test on a non-production DB first.
2. The current repository does not yet have application authentication or user roles. All new privileged operations therefore use a temporary server-side bearer credential, `STORAGE_ADMIN_TOKEN` (random, at least 32 characters). Without this configuration they fail closed. Never place the credential in public Git, client builds, URLs, logs or plaintext remote transport. The frontend keeps it only in memory. This is **not** per-person authentication or a substitute for RBAC; writes are attributed to the temporary administrator, not an actual named user.
3. Before production, implement/verify real admin/operator authorization, HTTPS end-to-end including API origin, CloudFront authorization-header forwarding for authenticated API calls, and no caching of those responses. The legacy practice/map endpoints and public-read data access are outside the new credential's protection; review them as part of the production authorization rollout.
4. Backend deployment automation is not yet present on main. Set up and validate the Elastic Beanstalk OIDC deploy with a least-privilege IAM role, test migration and API in QA, and publish the frontend only after the backend is live. This feature branch's CI does not deploy or touch AWS.

## Tests
`npm test` builds TypeScript and runs deterministic unit tests for physical slots, rules and authorization. The GitHub CI workflow provisions a separate MySQL service, checks migration idempotence and runs REST/storage persistence tests against it.
