# Romanica distribution index

The launcher downloads one JSON file, the *distribution index*, on every start. It lists the Minecraft version, the mod loader and every file to sync, so each player runs the server's exact pack. The launcher validates each file by size and by sha256 where the index declares it, falling back to MD5 only when it doesn't (at HEAD, every artifact in the live index declares both MD5 and sha256) — before launch and re-downloads anything that's missing or wrong.

The format is Helios' own. [distro.md](distro.md) documents every field, and [helios-distribution-types](https://github.com/dscalzi/helios-distribution-types) is the source of truth. This page covers what Romanica's index must contain.

## Where it lives

| | |
| - | - |
| Launcher setting | `REMOTE_DISTRO_URL` in [`app/assets/js/distromanager.js`](../app/assets/js/distromanager.js), resolved by `resolveDistroUrl()` from `MASTER_DISTRO_URL` |
| Now | `https://raw.githubusercontent.com/Romanica-MC/RomanicaLauncher/master/distribution/distribution.json` |

There is no Romanica-hosted distro URL at HEAD: `distromanager.js` serves the index from this repo's `master` branch, and only a smoke run (`IMPERIUM_SMOKE_LAUNCH=1` with `IMPERIUM_SMOKE_DISTRO_URL`) overrides it. Because released installers poll `master`, an index committed to `master` goes live to existing players without an installer update.

> **DISTRO HOSTING — THREE STATES (verified 2026-12-11 against HEAD, the v0.2.8 tag and the GitHub releases list):**
> 1. **Released installers (v0.2.2–v0.2.6):** poll `raw.githubusercontent.com/Imperium-MC/ImperiumLauncher/master/...` (old org name — works via GitHub rename redirect; do NOT re-create that repo name).
> 2. **origin/master @ `5a34db0`+ (unreleased until v0.2.7):** flipped to `Romanica-MC/RomanicaLauncher`.
> 3. **v0.2.7 onwards (`1ee2116`, Oct 24) — including the latest published installer release, v0.2.8 (2026-10-27):** poll the Romanica-MC URL above. HEAD carries this further in-tree: `package.json` is `0.2.9` (no v0.2.9 GitHub release existed at verification time), the index's pack `server.version` is `1.0.0`, and the pinned client is Romanica Client `0.2.0-beta.27`.
> Keep this table current whenever `distromanager.js` changes.

The live index is no longer a placeholder: at HEAD it carries the Fabric loader module and the full mod list below, so Play has a real pack to sync.

If the index can't be downloaded, the launcher falls back to its last cached copy in `%APPDATA%\Romanica Launcher\distribution.json` (the userData directory). With no cache either, it can't start. Keep the URL stable, and always serve valid JSON from it.

## Required contents

### Index root

```json
{
    "version": "1.0.0",
    "rss": "https://romanica.net/news.rss",
    "discord": { "clientId": "...", "smallImageText": "Romanica", "smallImageKey": "seal" },
    "servers": [ { "...": "the server object below" } ]
}
```

`rss` and `discord` are optional. Without `rss` the news panel stays empty, and without `discord` Rich Presence is off. The `clientId` is the Discord application id of the Romanica bot (`DISCORD_APP_ID` in the imperium-discord worker's secrets — never committed). The shipped `REPLACE_WITH_BOT_CLIENT_ID` placeholder makes `login()` fail and Rich Presence stay silently off until a real id is wired.

### Server object

| Field | Value |
| ----- | ----- |
| `id` | `Romanica` (the generator's `SERVER_ID`; the deployed index serves `Romanica` at HEAD). **Never change it.** The launcher keys instance folders and settings by this ID, and changing it orphans every player's installed instance (`instances/ImperiumMC` is left behind and the pack re-downloads to `instances/Romanica`). |
| `name` / `description` / `icon` | Shown on the landing page. |
| `version` | The pack version: `PACK_VERSION` in the generator (`1.0.0` at HEAD), deliberately decoupled from the launcher `package.json` version — bump it when pack content changes, not on a launcher release alone. `test/distro-packs.test.js` fails if the index and the declared `PACK_VERSION` drift apart. |
| `address` | `play.romanica.net` |
| `minecraftVersion` | `26.3` |
| `mainServer` | `true` |
| `autoconnect` | `true` (joins the server on launch via Quick Play) |
| `javaOptions` | `{ "supported": ">=25", "suggestedMajor": 25, "distribution": "TEMURIN", "ram": { "recommended": 4096, "minimum": 2048 } }`. MC 26.x needs Java 25. Without this, Helios guesses the Java version from the game version and picks the wrong one; without the vendor pin it defaults macOS to Corretto instead of the managed Temurin 25 used everywhere. |
| `modules` | The groups below. There are no `File` modules in the live index at HEAD — the texture packs are gated out, see group 4. |

### Modules

Every module with a download needs an `artifact` with `size` (bytes), `MD5`, `sha256` and `url`. All IDs except those of `File` modules are Maven coordinates (`group:artifact:version[@ext]`), which also decide where the file is stored — and every Maven ID must be a full three-part coordinate, or helios-core renders the file name with a literal `undefined` (the generator refuses to emit one; issue #14).

#### 1. Fabric loader (`type: "Fabric"`)

```json
{
    "id": "net.fabricmc:fabric-loader:<loader-version>",
    "name": "Fabric Loader",
    "type": "Fabric",
    "artifact": { "size": 0, "MD5": "...", "sha256": "...", "url": "https://maven.fabricmc.net/net/fabricmc/fabric-loader/<v>/fabric-loader-<v>.jar" },
    "subModules": [
        {
            "id": "fabric-loader-<loader-version>-26.3",
            "name": "Fabric Version Manifest",
            "type": "VersionManifest",
            "artifact": { "size": 0, "MD5": "...", "sha256": "...", "url": "https://raw.githubusercontent.com/Romanica-MC/RomanicaLauncher/master/distribution/vendor/fabric-profile-26.3-<loader-version>.json" }
        },
        { "id": "<every library in that profile JSON>", "type": "Library", "artifact": { "size": 0, "MD5": "...", "sha256": "...", "url": "..." } }
    ]
}
```

- Exactly one mod-loader module per server. The launcher reads `mainClass` and arguments from the `VersionManifest` submodule.
- Every library listed in the Fabric profile JSON must also appear as a `Library` submodule (or a top-level `Library` module), with its own size, MD5 and sha256.
- The `VersionManifest` submodule points at the vendored copy in `distribution/vendor/`, not at the live `meta.fabricmc.net` profile URL: meta re-stamps that JSON server-side, so a hash pinned against the live URL breaks every client's download the moment Fabric republishes it (live incident 2026-10-25, see `generate-distro.cjs`). At HEAD the loader is `0.20.1` for Minecraft 26.3.

#### 2. Romanica Client (`type: "FabricMod"`)

```json
{
    "id": "net.imperiummc:imperium-client:<version>",
    "name": "Romanica Client",
    "type": "FabricMod",
    "artifact": { "size": 0, "MD5": "...", "sha256": "...", "url": "https://github.com/Romanica-MC/RomanicaClient/releases/download/v<version>/RomanicaClient-<version>%2B26.3.jar" }
}
```

The Maven ID keeps the old `net.imperiummc:imperium-client` coordinates (the generator emits it that way and players' files are keyed by it); the display name and the release URL are the renamed Romanica ones. At HEAD the pinned version is `0.2.0-beta.27`. The module carries no `required` block in the live index.

Add its dependencies as further `FabricMod` modules: at HEAD, Fabric API and Fabric Language Kotlin both ship `required: { "value": true, "def": true }`, plus anything else its `fabric.mod.json` declares in `depends`. `FabricMod` files go in the shared `mods/fabric` store, and the launcher passes the enabled ones to Fabric. They are not copied into the instance folder.

#### 3. Performance pack (`FabricMod` modules plus `File` configs)

The pack is not one file. Each mod is its own `FabricMod` module, all built for 26.3, and the list is fixed by owner directive (2026-11-15, `PERFORMANCE_MODS` / `QUALITY_MODS` / `OPTIONAL_MODS` in `generate-distro.cjs`; `test/distro-packs.test.js` fails on any drift):

- **On by default, switchable** (`required: { "value": false, "def": true }`): Sodium, Lithium, ImmediatelyFast, EntityCulling, MoreCulling, FerriteCore, Dynamic FPS, plus the quality helpers ModMenu, Cloth Config and Placeholder API.
- **Off by default** (`required: { "value": false, "def": false }`): Iris, No Chat Reports, Sodium Extra, Reese's Sodium Options, Distant Horizons.

- Use `required` as above for mods players may switch off in the launcher's Mods tab. Mods Romanica Client depends on (Fabric API, Fabric Language Kotlin) ship `required: { "value": true, "def": true }`.
- Point `url` at the Modrinth CDN (`cdn.modrinth.com/...`) rather than re-hosting jars, unless a mod's licence permits redistribution.
- Config defaults would ship as `File` modules with an explicit `path` (paths are relative to the instance folder, `instances/<server id>/`), but the generator emits no config `File` modules at HEAD and the live index has none.

#### 4. Server resource packs (`type: "File"`) — gated OUT of the live index

The live index at HEAD contains **no** `File` modules. The two texture packs are staged in the generator (`RESOURCE_PACKS` in `generate-distro.cjs`) but deliberately kept out:

- `a5a5ad1` shipped them: BASE (`net.romanica:texture-pack-base:2.0.9`, required, `resourcepacks/Romanica_TexturePack_v2.0.9_26.2_BASE.zip`) on by default, EFFECTS (`net.romanica:texture-pack-effects:2.0.1`, opt-in, `resourcepacks/MINARECRAFTORVM_v2.0.1_26.2_EFFECTS.zip`) above it behind the "High-detail textures" toggle, with `packpreferences.js` managing the `options.txt` `resourcePacks` entries.
- `f462b44` gated the `options.txt` writes off (`packOptionWritesEnabled` defaults to `false` in `configmanager.js`): smoke run 40663424467 showed 26.3's folder-repository path rejecting the packs repo's current metadata ("Removed resource pack ... no longer compatible"; the EFFECTS zip declares format 88 against 26.3's 97).
- `19b5ce7` then removed both zips (46.5/53.4 MB) from the live index: with writes gated and the game rejecting the metadata, players could not enable them even by hand.
- `f07269f` (owner directive 2026-11-15) also trimmed the EFFECTS reader mods (ETF, EMF, PolyTone, Skyboxify, YACL) out of the pack, so `HIGH_DETAIL_MOD_IDS` in `highdetail.js` is now empty and the toggle governs only the texture-pack layer.

The packs re-enter the index only together: a regenerate **and** the `packOptionWritesEnabled` flip, once the packs repo publishes metadata the game accepts (issue #15, packs-repo item 1 — still open at verification). `test/distro-packs.test.js` enforces both halves: zero pack modules in the live index, and the staging declarations still present in the generator.

Warning: because the generator emits `RESOURCE_PACKS` unconditionally, a fresh regenerate at HEAD does **not** reproduce the live index — it re-adds the gated packs. Remove them again before committing a regenerated index while the gate is off. No `options.txt` or `servers.dat` `File` modules ship either.

#### 5. Minecraft 26.3 itself

You don't list it. The launcher fetches the vanilla client, libraries and assets from Mojang using `minecraftVersion`.

## Generating it

Writing hashes and sizes by hand doesn't scale. This repo has its own generator, [`scripts/generate-distro.cjs`](../scripts/generate-distro.cjs); [Nebula](https://github.com/dscalzi/Nebula), Helios' index generator, is the upstream alternative. The generator resolves the Fabric profile (and vendors it under `distribution/vendor/`), pins Romanica Client from its latest GitHub release (`--client-version` / `--client <jar>` override), resolves the owner mod list against the Modrinth API for 26.3, downloads each artifact once through a content-addressed cache, and computes every size, MD5 and sha256. It refuses to write an index whose Maven IDs would download as `*-undefined.jar` (issue #14), and the server pack `version` is its declared `PACK_VERSION`, decoupled from the launcher version.

GitHub Actions is permanently off (owner 2026-10-30; `b6fa757`, the header in `.github/workflows/ci.yml`), so there is no CI generation or validation run: regenerate locally whenever the pack changes, remove the gated texture packs again (see group 4), and verify locally with `scripts/local-check.sh`, quoted in the PR. That script fetches the index players actually poll from `master`, fails on any semantic difference from the local index (`validate-distro.cjs --remote --compare`), then runs the full artifact checks on the fetched index. Remember the index is live from `master`: committing it is publishing it.

## Checklist before committing a regenerated index to `master`

- [ ] `minecraftVersion` is `26.3` and `javaOptions` asks for Java 25
- [ ] Exactly one `Fabric` module, with a vendored `VersionManifest` submodule and every library from its profile, each with size, MD5 and sha256
- [ ] Romanica Client and all of its declared dependencies (at HEAD: Fabric API and Fabric Language Kotlin, both required)
- [ ] The owner mod list exactly as in `generate-distro.cjs` (performance + quality on by default, optional extras off), each built for 26.3
- [ ] Texture-pack `File` modules absent while `packOptionWritesEnabled` is off (enforced by `test/distro-packs.test.js`)
- [ ] Every artifact URL returns 200, and every `size`, `MD5` and `sha256` matches the file served (`validate-distro.cjs --full`: 0 failures)
- [ ] A clean install (delete `%APPDATA%\Romanica Launcher` and `%APPDATA%\.imperiumlauncher`) launches and auto-joins `play.romanica.net` — owner-PC check only; never launch the game on the agent machine
