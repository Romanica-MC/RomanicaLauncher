# Working agreement for agents (and humans)

**The standing question: "Does this actually do what it says?"** Before calling anything done, prove it works in the real thing. Compiling, type-checking or a green unit run is not proof.

## Evidence, not claims

Every PR that fixes a bug or adds behaviour includes **evidence from a real run** in its description. "Tests pass" alone doesn't count. Evidence means quoted output from *this* run: GitHub Actions is permanently off for this org (owner 2026-10-30; commit `b6fa757` and the DISABLED header in `.github/workflows/ci.yml`; `scripts/local-check.sh` is its local replacement). The workflow files still exist in `.github/workflows/` — never re-enable or trigger one; all checks run locally, so quote:

- `npm test` output, with the reported test count (a run that executes zero tests is a failure, not a pass)
- `npx eslint app test scripts` output
- `node scripts/validate-distro.cjs --full` output (summary and failure count) for any change touching the distribution index or the pack — note `scripts/local-check.sh` runs only this validator, not the tests or lint, so run all three explicitly and quote each
- a screenshot of the changed UI from a local run or a website preview
- a `curl` against the deployed or preview endpoint (or the real third-party URL) with its status and body

**Never launch Minecraft, or the launcher's game, on the agent machine.** Only Claude, running on the owner's PC, launches Minecraft. With Actions off, in-game evidence cannot come from CI: if something can only be checked on a real PC, such as a real launch, performance numbers, Microsoft sign-in, the installer or a GPU-specific bug, list it under "Not verified" with exact steps. Claude on the owner's PC runs those checks and reports back on the PR.

If you couldn't verify something, write **"Not verified: <what and why>"** in the PR. Never write "fixed" for something you haven't seen fixed. A wrong "fixed" costs the owner more than an honest "not verified".

## Tests must be able to fail

- A test that would pass with the fix reverted proves nothing. For a bug fix, write the test first and see it fail on the old code. Say so in the PR.
- A CI step that runs zero tests must fail, not go green. Check the reported count.
- Smoke and integration checks read only output from *this* run, never files left over from a previous one.
- Tests never touch real user data (configs, saves, `%APPDATA%`). Use temp directories.
- **Mocks prove your code, not the outside world.** Anything that talks to a third party (Microsoft, Xbox, Mojang, Discord, PayNow, GitHub) also needs one check against the real service before you call it working, for example a `curl` of the real URL showing the expected page or status. Mocked tests passed on a Microsoft URL that returned 404 in production.
- **A fallback or "no errors seen" verdict is not a pass.** If a check can pass without the thing ever happening (no game log, no response, zero tests), it must fail instead.

## Where the work is

- Current priorities, in order: **RomanicaClient#12** (latest comment). Read it before starting anything new.
- Deploy and release only from the default branch (`main`/`master`). Branches that drift from it ship without its fixes.

## Finish the job

- Search for every occurrence before saying a rename or migration is complete. Paste the grep that comes back empty.
- When a spec issue lists N items, the PR states which of the N it covers. Leftovers go in a comment on the issue, not silently dropped.
- Don't release, tag or update the distribution index until the evidence above exists for that build.

## Owner rules

- Never rotate, print or commit secrets.
- Kill processes by exact PID only, never by matching a command line.
- Don't commit Mojang assets. Don't copy files or assets from other clients.
- Don't name other clients in commit messages, README or PRODUCT.md (`docs/` is fine).
- The brand is **Romanica**, the domain is **romanica.net**, and the API is **api.romanica.net**. `imperiummc.net` is retired and being transferred. Never reference it in new code.
- Commits use minimal conventional format (`fix:`, `feat:`, `chore:`), one logical change each.

## How to verify in this repo (RomanicaLauncher)

- `npm test` and `npx eslint app test scripts`, quoted in the PR with the test count. Files are CRLF, which lint enforces.
- `node scripts/validate-distro.cjs --full` for any distribution-index or pack change, quoted in the PR (`scripts/local-check.sh` runs exactly this, nothing else). The index is served live from `master`, so a committed index is a published index.
- **Real launch:** not available in CI (Actions permanently off, owner 2026-10-30 — never re-enable or trigger a workflow to get one) and never on the agent machine. A real launch, and anything touching natives, Java arguments or the classpath (confirm zero `UnsatisfiedLinkError` in that run's game log), is an owner-PC check: list it under "Not verified" with exact steps until Claude on the owner's PC has run it.
- Auth or Microsoft login and installer or auto-update behaviour can't be fully exercised by the local checks above. List them under "Not verified" with steps for Claude on the owner's PC.
- Release only after the local checks above pass, quoted, on the release commit, and the owner-PC launch check for that build is recorded. Upload the exe, the blockmap and `latest.yml` together.

## Lessons from past misses (don't repeat)

- The CI smoke run for 0.2.6 "passed" on the fallback verdict, but its artifacts had no `latest.log`: the game never logged anything. Quote the game log from the run, and if there isn't one, it's a fail.
- The natives "fix" shipped in five releases (0.1.4 to 0.2.4) and was wrong each time. The real search path is the `-Djava.library.path` argument in the version manifest. It was only proven by a launch with no workaround.
- `npm test` once deleted the owner's real launcher config. Tests now stub `APPDATA`; keep it that way.
- The smoke driver passed on the previous run's `latest.log`, then killed the launcher and the just-started game with it. Every "PASS" before PR #9 was hollow.
- The generated distro gave jars names like `9.0.0-fabric-undefined.jar` because the artifact ID was missing. Check generated output, not only that the generator ran.
