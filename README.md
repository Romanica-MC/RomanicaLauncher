<p align="center"><img src="./app/assets/images/SealCircle.png" width="150px" height="150px" alt="Romanica"></p>

<h1 align="center">Romanica Launcher</h1>

<!-- ROMANICA CUTOVER: site link and server address flip to romanica.net when DNS is live -->
<p align="center">The official launcher for <a href="https://romanica.net">Romanica</a> (<code>play.romanica.net</code>).<br>It keeps the client and the server's pack in sync and starts Minecraft with your real Microsoft session.</p>

![Login screen](docs/screenshots/login.jpg)

Romanica Launcher is a fork of [Helios Launcher](https://github.com/dscalzi/HeliosLauncher) by Daniel Scalzi, released under the MIT licence. Almost everything here is Helios' work; this fork changes the branding, theme and distribution index. See [Credits and licence](#credits-and-licence).

## Status

Fully functional end to end (Microsoft sign-in owner-verified 2026-10-20; distribution index verified against current HEAD):

| Area | State |
| ---- | ----- |
<| Launcher release | Latest published installer is v0.2.8 (2026-10-27). HEAD carries `package.json` 0.2.9 in-tree, with no v0.2.9 GitHub release at verification time. |
| Distribution index | Live at [`distribution/distribution.json`](distribution/distribution.json), served from `master` - Minecraft 26.3, Fabric, Romanica Client 0.2.0-beta.27, Fabric API, Fabric Language Kotlin and the owner mod list (performance/quality on by default, optional extras off), every file size- and hash-verified on each launch (sha256 for the pack where the index declares it, MD5 only as a fallback; SHA-1 for Mojang's own files). The server texture packs are gated out of the live index until the packs repo publishes game-valid metadata (issue #15); see [`docs/distribution-index.md`](docs/distribution-index.md). The index's `server.version` is the pack version (`PACK_VERSION` in the generator, 1.0.0), deliberately decoupled from the launcher `package.json` version. |
| Microsoft login | **Working - owner-verified sign-in 2026-10-20.** Mojang Enforcement allow-listed the Azure app (`8b0c9e33-b6ce-40ec-ac30-c85a35dd8163`) on 2026-10-19. |
| Logo | All launcher branding (exe/installer icon, window icon, welcome/login seal, loading emblem) is the website's `Logo.png` emblem, byte-identical for the PNGs, multi-size ICOs generated from it. |
| Self-update | Auto-updater wired to this repo's GitHub releases. |
| macOS / Linux installers | Config is inherited from Helios but untested. |

## Microsoft login

Helios' Microsoft login is used unchanged. Romanica needs its own Azure app registration, and Mojang must approve that app before it can call the Minecraft services API. Don't copy another launcher's client ID: reusing one breaks Microsoft's and Mojang's terms. Approval can take weeks, so start early.

### The config value

The app ID is set in one place: `AZURE_CLIENT_ID` in [`app/assets/js/ipcconstants.js`](app/assets/js/ipcconstants.js). It is set to the launcher's registered app, `8b0c9e33-b6ce-40ec-ac30-c85a35dd8163` (personal accounts only, `nativeclient` redirect).

If it's ever set back to the all-zero placeholder, the launcher doesn't open the Microsoft window. Clicking **Login with Microsoft** (or **Add Microsoft Account** in settings) instead shows *"Microsoft login isn't configured yet: this build has no Azure app ID."*

Any valid non-zero GUID turns sign-in on. The client ID is public (it ships in every installer), so it can live in git.

### 1. Register the Azure app

1. Sign in at <https://portal.azure.com> and open **App registrations** → **New registration**.
2. **Name:** `Romanica Launcher`.
3. **Supported account types:** *Personal Microsoft accounts only*. The launcher signs in against the `consumers` endpoint, and Minecraft accounts are personal accounts.
4. **Redirect URI:** choose *Public client/native (mobile & desktop)* and enter
   `https://login.microsoftonline.com/common/oauth2/nativeclient`
   The launcher's sign-in window ([`index.js`](index.js)) watches for that redirect to collect the auth code. Click **Register**.
5. Open **Authentication**, set **Allow public client flows** to **Yes**, and save.
6. On **Overview**, copy the **Application (client) ID**. Also note the **Directory (tenant) ID** for the review form.
7. Paste the client ID into `AZURE_CLIENT_ID` and rebuild (`npm run dist`).

No client secret is needed. The launcher is a public client, and a secret in an installer wouldn't stay secret anyway.

### 2. Get Minecraft API access

**Done.** Mojang Enforcement allow-listed the Azure app on 2026-10-19, and
sign-in was owner-verified on 2026-10-20 (see the Status table). Issue #2's
"waiting on Mojang approval" item is superseded. The steps below are kept
as the record of how approval was obtained, in case the app ever needs
re-registering; token refresh (Minecraft and Microsoft) and account
switching are implemented in
[`authmanager.js`](app/assets/js/authmanager.js) and were not found broken.

1. In the rebuilt launcher, **try to sign in at least once**. (Historically
   this failed with 403 until approval; Microsoft wants to see activity on
   the app before reviewing it.)
2. Submit the app ID at <https://aka.ms/mce-reviewappid>, describing it as the official launcher for Romanica that signs players in to Minecraft: Java Edition.
3. Wait for the approval email. After approval it can take up to 24 hours before tokens are accepted.

Before approval, the Microsoft and Xbox steps succeed but the Minecraft token step (`api.minecraftservices.com/authentication/login_with_xbox`) returns **403**. The launcher still detects that 403 and shows *Awaiting Minecraft API Approval* instead of a generic error ([`authmanager.js`](app/assets/js/authmanager.js)) — that state is now only a fallback if approval is ever revoked.

More detail: Helios' own guide in [docs/MicrosoftAuth.md](docs/MicrosoftAuth.md), and Minecraft's [help article on launcher app registration](https://help.minecraft.net/hc/en-us/articles/16254801392141).

## Development

Requires [Node.js](https://nodejs.org/) 22 (`engines` in `package.json`). Node 24 also builds.

```console
git clone https://github.com/Romanica-MC/RomanicaLauncher.git
cd RomanicaLauncher
npm ci
npm start
```

npm 11 skips dependency install scripts that aren't on its allow list, which leaves `node_modules/electron/dist` empty. If `npm start` says Electron failed to install, run `node node_modules/electron/install.js`, or extract the cached `electron-v<version>-win32-x64.zip` from `%LOCALAPPDATA%\electron\Cache` into `node_modules/electron/dist` and write `electron.exe` to `node_modules/electron/path.txt`.

### Build installers

```console
npm run dist
```

| Platform | Command | Output |
| -------- | ------- | ------ |
| Windows x64 | `npm run dist:win` | `dist/Romanica-Launcher-setup-VERSION.exe` |
| macOS | `npm run dist:mac` | `dist/Romanica-Launcher-setup-VERSION-{x64,arm64}.dmg` |
| Linux x64 | `npm run dist:linux` | `dist/Romanica-Launcher-setup-VERSION.AppImage` |

Installers aren't code-signed yet, so Windows SmartScreen warns on first run.

On Windows without Developer Mode, electron-builder fails while extracting `winCodeSign-2.6.0.7z` ("Cannot create symbolic link"). The failing links are macOS-only files. Extract the archive once with errors ignored into `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0`, and later builds reuse it.

### Console

`Ctrl+Shift+I` opens DevTools. Don't paste anything into it unless you know what it does.

### Where things live

| What | Where |
| ---- | ----- |
| Distribution index URL | `REMOTE_DISTRO_URL` in [`app/assets/js/distromanager.js`](app/assets/js/distromanager.js) |
| Azure client ID | `AZURE_CLIENT_ID` in [`app/assets/js/ipcconstants.js`](app/assets/js/ipcconstants.js) |
| UI strings, links, welcome text | [`app/assets/lang/_custom.toml`](app/assets/lang/_custom.toml) and `en_US.toml` |
| Theme | [`app/assets/css/launcher.css`](app/assets/css/launcher.css) (gold `#d4a54f` / `#e8c563` / `#b8923d`, matching romanica.net) |
| Logo (all icons, header, splash) | The website's `frontend/public/Logo.png`, only resized: `build/icon.png`, `build/icon.ico`, `app/assets/images/SealCircle.{png,ico}`, `LoadingSeal.png` |
| Backgrounds | `app/assets/images/backgrounds/` |
| Launcher data on the player's PC | Config + distro cache: `%APPDATA%\Romanica Launcher` (migrated from `%APPDATA%\Imperium Launcher` on first boot); game files: `%APPDATA%\.imperiumlauncher` (Windows) |
| Auto-update source | GitHub Releases of this repo (`electron-builder` publish config + `dev-app-update.yml`) |

## Credits and licence

Romanica Launcher is based on [Helios Launcher](https://github.com/dscalzi/HeliosLauncher), Copyright (c) 2017-2026 Daniel D. Scalzi, used under the MIT licence. The full licence text is in [LICENSE.txt](LICENSE.txt) and must stay with every copy. The Helios source is tracked as the `upstream` remote so fixes can be merged in.

Helios is supported by its own projects: [Nebula](https://github.com/dscalzi/Nebula) generates distribution indexes, and [helios-core](https://github.com/dscalzi/helios-core) handles downloads, Java management and auth.

Romanica names, logos and artwork are not covered by the MIT licence and belong to the project owner.

Romanica Launcher is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft.
