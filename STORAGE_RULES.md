# TravelWaste — storage and business release candidate

## Behaviour
- Grid: 1–50 rows and columns, defaults 10 × 6. X/Y zero-based, Z=1 at ground. Multiple waste codes may occupy different physical layers of one cell; unsupported/overlapping positions are blocked. The maximum software layer is technical, not a safe physical height.
- Catalogue: unique code, name, description, colour, optional group, hazard classification, operational disposal days, optional image. No actual classifications or regulatory thresholds are seeded.
- Rule selectors: code, group, all. Same-cell and proximity rules consider the complete stack; proximity includes diagonals. Vertical contact means consecutive levels. Distance is horizontal cell-centre distance, not metres. Grouping is directional. Rules default inactive and blocking; warning rules never block. Rule changes versioned; existing stacks are audited rather than rearranged automatically.
- Writes are transactionally checked against current rules and layout revision. Batch placement is atomic. Photos, operational weight, packaging date, notes, layout history and immutable confirmation snapshots persist in MySQL. The 3D view is schematic, not a physical or structural simulation. Rule messages are based on configured rules, not an automatic assertion of violation of legislation.
- Physical safety and legal compliance must be assessed by qualified personnel before activating rules. Configured disposal days are operational targets, not legal deadlines.
- Global CRUD permissions are attached to six stable roles. Admin alone manages users and roles, catalogue and storage rules. Non-admin roles have zero permissions initially. Sessions use opaque hashed tokens, HttpOnly SameSite Strict cookies, explicit mutation header, and server-side authorization. Passwords hashed with bcrypt. User actions are attributed to authenticated username.
- Resources are a basic business directory; invoice records are an operational register, not fiscal issuance/e-invoicing integration.

## Before production (not yet authorized)
1. Back up database and test migration scripts 004–007 twice in isolated QA. Do not apply to production until the release is approved.
2. Run `npm run build` then `npm run bootstrap-admin` using server-only environment variables described in .env.example. No default credentials exist. Remove bootstrap secrets after the first administrator is provisioned.
3. Validate HTTPS to the backend and same-origin routing of /api, forward cookies and the custom mutation header, disable API caching (including errors and Set-Cookie) in CloudFront. Do not expose private DB or services; review session security, origin restrictions, backups, audit and role policy in the VPC.
4. Configure and verify a separately scoped backend deployment pipeline and QA environment before publishing either application. No AWS changes are made by this feature branch's CI.

## Tests
`npm test`: compile and run deterministic unit tests of the rule engine and validation.
GitHub workflow: isolated MySQL, repeat migrations, bootstrap synthetic Admin, exercise login/roles, rule changes, layout, batch, photos, snapshots, history and business records. Frontend CI builds, lints and exercises UI against synthetic API responses. No deploy job in feature CI.
