# Working on Bloody Budget

Use the pinned Blood skill in `.agents/skills/blood/`. After changing the Blood pin, run `mise install && tools/blood-skill sync`.
Pullfrog should block approval if `tools/blood-skill check` fails.

Use `mise run check` from a clean checkout. Blood 0.0.26 needs `blood pkg fetch` before frozen commands can verify a cold package cache. Keep both lockfiles unchanged when testing.

Use only synthetic data and disposable servers bound to `127.0.0.1`. The official client and server live in `bench/`. Never use an existing budget, server, password or bank connection for a rehearsal.

For every Blood dependency upgrade, including bot PRs and Git pins, research upstream changes since the previous pin, including skipped releases. Check for useful improvements and obsolete workarounds, make any needed adaptations and verify the result.

Pullfrog should normally accept a brief acknowledgment in the PR description that the agent completed this research, made any needed changes and verified the result. Accept a justified decision to keep existing code. If the acknowledgment is missing or the diff contradicts it, withhold approval and request the specific missing work.
