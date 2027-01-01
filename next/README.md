# next/ — Rust launcher workspace

Step 1 of the plan in issue #238 (`rl-core`): config, paths, the distribution index and
the downloader, with no UI dependency so they can be tested headless.

| Crate | Does | Replaces |
| --- | --- | --- |
| `rl-core` | config, paths, distribution index, downloads, checksums | `configmanager`, `distromanager`, `fileverifier` |
| `rl-java` | find/install Java, pick RAM and GC | `hardwaretuning`, part of `processbuilder` |
| `rl-launch` | arguments, classpath, start and watch the game | `processbuilder` |
| `rl-mods` | drop-in mods, managed cleanup, presets, backups | `dropinmodutil`, `managedmodcleanup`, `optionspreset` |
| `rl-crash` | read crashes, offer the fix, upload | `crashscreen`, `crashui` |
| `rl-auth` | Microsoft sign-in, OS secure storage | `authmanager` (protected: owner) |
| `rl-ui` | Slint screens and shared parts | `app/assets/js/scripts`, EJS, CSS |

Only `rl-core` exists so far.

## Run the checks

```
cd next
cargo test -p rl-core
```

`rl-core` reads the Helios-format distribution index. `docs/distribution-index.md` and
`docs/sample_distribution.json` are the spec fixtures:

- `distribution::DistroIndex::from_path` parses both the upstream sample
  (`docs/sample_distribution.json`) and the live Romanica index
  (`distribution/distribution.json`).
- `DistroIndex::validate_romanica` enforces the rules the live index must meet (full
  Maven IDs, sha256 + MD5, one Fabric module with a VersionManifest submodule, https
  artifact URLs, and so on).
- `download::ensure_file` downloads an artifact to `<name>.part`, resumes it with an
  HTTP `Range` request, then verifies size and the strongest declared hash (sha256,
  MD5 fallback) before moving it into place.

## Verify the live distribution

```
cargo run -p rl-core --bin rl-distro-check -- --cache <scratch dir>
```

With no source it reads the index from `master`, validates it and downloads and
verifies every artifact through the resumable downloader. Pass a local path as the
first argument for an offline check, or `--no-download` to validate the index only.

## Ratchet for later steps

`next/fixtures/command-line-0.2.9.json` is the command line the Electron launcher
(0.2.9) builds for a fixed Romanica profile. Step 2 (`rl-launch`) must produce the same
arguments for the same inputs; it was captured from `app/assets/js/processbuilder.js`
with `scripts/capture-command-line.cjs`.
