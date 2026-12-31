# Working on Bloody Budget

Use the pinned Blood skill in `.agents/skills/blood/`. After changing the Blood pin, run `mise install && tools/blood-skill sync`.
Pullfrog should block approval if `tools/blood-skill check` fails.

Use `mise run check` from a clean checkout. Blood 0.0.26 needs `blood pkg fetch` before frozen commands can verify a cold package cache. Keep both lockfiles unchanged when testing.

Use only synthetic data and disposable servers bound to `127.0.0.1`. The official client and server live in `bench/`. Never use an existing budget, server, password or bank connection for a rehearsal.
