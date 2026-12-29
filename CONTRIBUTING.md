# Contributing to Romanica Launcher

Read [AGENTS.md](AGENTS.md) first. It is the full working agreement for this repo (for humans and agents).

## Setup

Requires Node.js 22 (see `package.json` `engines`). Node 24 also builds.

```console
npm ci
npm test
npx eslint app test scripts
```

See [README.md](README.md) for build and run commands.

## Evidence for bug fixes and behaviour changes

Every pull request that fixes a bug or adds behaviour must include **evidence from a real run** of that change. "Tests pass" alone is not evidence.

### Acceptable evidence

Put the evidence in the PR template's **"Evidence from a real run"** section. Acceptable evidence is one of:

- Quoted **local command output** from this run that proves the behaviour (for example `npm test` with the test count, `npx eslint app test scripts`, `npx tsc -p jsconfig.json`, or `node scripts/validate-distro.cjs --full`). Quote the lines that matter; do not paraphrase them as "it passed".
- A **screenshot** of the changed UI from a real run, with a note of what produced it.
- A **`curl`** (or equivalent) against the deployed or preview endpoint, with the command, status code, and the relevant response body.
- A link to a **CI run** that exercised this change, with the relevant log lines or artifacts quoted (for example a smoke-workflow verdict plus the first line of `latest.log` from the `smoke-artifacts` artifact, or a gametest screenshot/artifact).

For a bug fix, also say that the new test failed on the old code before the fix, and paste the failing line.

### When something cannot be verified

If you could not verify something, list it under the PR template's **"Not verified"** section. Do not leave it out and do not write "fixed" for it.

Each "Not verified" item must include:

- **What** was not verified.
- **Why** it could not be verified (for example "requires the owner's PC / real Microsoft sign-in / installer run / GPU").
- **Exact steps** someone with the right environment can follow to verify it.

"None" is allowed only when every claim in the PR is covered by evidence from a real run.

## Pull requests

- Use the PR template. Fill in "Evidence from a real run" and "Not verified".
- Keep commits small and conventional (`fix:`, `feat:`, `chore:`), one logical change each.
- Don't commit secrets, Mojang assets, or files copied from other clients.
- Never launch Minecraft on an agent machine. List anything that can only be checked on a real PC as "Not verified" with exact steps.
