# Working on Bloody Budget

Use the pinned Blood skill in `.agents/skills/blood/`. After changing the Blood pin, run `mise install && tools/blood-skill sync`.
Pullfrog should block approval if `tools/blood-skill check` fails.

Use `mise run check` from a clean checkout. Blood 0.0.26 needs `blood pkg fetch` before frozen commands can verify a cold package cache. Keep both lockfiles unchanged when testing.

Use only synthetic data and disposable servers bound to `127.0.0.1`. The official client and server live in `bench/`. Never use an existing budget, server, password or bank connection for a rehearsal.

For Blood updates (including Renovate), run `python3 tools/blood_review.py origin/main HEAD` after committing the pins. Copy its exact `pins` into `blood-review.json`. Include `releases` keyed by every intervening tag with the GitHub release URL in `source` and local `impact`. Under `decisions`, give each changed name an `action` (adopt, defer or skip), `features`, `workarounds`, `reason` and `proof`. Link package `source` at the locked GitHub tree SHA and path. Deferrals need a local GitHub issue URL in `follow_up`.

Pullfrog should block unsupported claims. Compare the entire range against upstream changes, check for removable workarounds and verify the stated results and open follow-ups. On a bot bump, request the matching lock and skill sync and supply missing evidence and decisions before approval.
