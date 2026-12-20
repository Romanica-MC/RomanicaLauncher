# L4 - Old repos on the second account vs the Romanica repos

**Date:** 2026-12-20
**Scope:** read-only comparison. Nothing was deleted, archived, renamed, transferred or reconfigured.
**Decision being served:** `OWNER-DECISIONS-2026-12-13.md`, line L4: "Old repos on the second account | Compare with the Romanica repos, then the owner deletes them."

## Account used (and why)

The owner-decisions line does not name the second account. The Romanica docs identify **`MylesThePro1`** as the old owner namespace, so this report covers that account:

- `docs/REMEDIATION-PLAN.md`: "**Repo:** `https://github.com/MylesThePro1/ImperiumMC-Plugin`"
- `docs/sessions/OPERATIONS-KNOWLEDGE.md`: "Backend: the REAL remote is `imperium` (MylesThePro1); `origin` is a stale wrong-account mirror"
- `docs/audit/20-ROUND-8B-FINDINGS.md`: "The backend has two remotes: `imperium` -> `MylesThePro1/imperium-backend` (the real one)"
- `docs/reviews/2026-10-23-cross-repo-audit.md`: config pins `github.com/MylesThePro1/imperiummc-resourcepack` - "Old owner namespace"

The `gh` CLI is signed in as `MylesThePro1`, and the `Romanica-MC` org is the only org the owner belongs to, so both sides were readable.

**Caveat:** the `ImperiumMC` org also exists (5 public repos: `QuickShop`, `resourcepack`, `.github`, `WorldGuard`, `ODailyQuests`). It was not treated as "the second account" because the docs name `MylesThePro1`, not that org. If the owner meant a different account, this report must be redone for it.

## Method

- `gh repo list` / `gh api` for every repo on both sides (metadata only; `gh api` never wrote anything).
- Small old repos were shallow-cloned into the temp folder and their `plugin.yml`, build files and source trees read directly.
- Successor check: targeted searches in `Romanica-MC/RomanicaPlugin` at `9214d709` (2026-12-19, shallow clone) with `rg`, plus a few GitHub code searches.
- Because the old repos are not forks of the Romanica repos, `gh api compare` is not applicable (no shared ancestry). Their own history is recorded instead (commit count, head SHA, last commit date).

## Romanica repos (baseline)

| Repo | Visibility | Size | Last push | Open items (issues+PRs) |
|---|---|---|---|---|
| RomanicaClient | public | 38,670 KB | 2026-12-20 | 16 |
| romanica-frontend | private | 326,657 KB | 2026-12-20 | 8 |
| RomanicaPlugin | private | 87,727 KB | 2026-12-20 | 15 |
| romanica-backend | private | 3,999 KB | 2026-12-20 | 9 |
| RomanicaLauncher | public | 53,400 KB | 2026-12-20 | 7 |
| romanica-resourcepack | public | 138,189 KB | 2026-12-20 | 22 |
| romanica-growth | private | 98 KB | 2026-12-19 | 50 |
| imperium-discord (archived) | private | 206 KB | 2026-12-13 | 0 |

## Summary of the 15 repos on `MylesThePro1`

| Class | Repos |
|---|---|
| SAFE TO DELETE | 2 - `GGWave`, `WarriorVouchers` |
| NEEDS CHECK | 10 - `PlayTimeReborn`, `OpenInvReborn`, `ServerListPlusReborn`, `TradeSystem`, `ResourcePackRequirer`, `U-Momentum`, `U-Rpg`, `minecraft_panel`, `Template`, `Crest` |
| KEEP | 3 - `PulseMobile`, `nebe-points`, `codeden` |

Only `codeden` is public; every other repo on the account is private.
No repo except `codeden` has open issues or PRs. Each old Minecraft plugin has exactly one release tag.

---

## SAFE TO DELETE (fully superseded, no unique work visible)

### GGWave
- **What it is:** "Fun wave event where 'gg' messages become special" (`plugin.yml`), chat listener + wave manager + sounds.
- **Successor:** `Romanica-MC/RomanicaPlugin` - `src/main/java/net/imperiummc/social/GGWaveService.kt` has `triggerWave`, `endWave` and `onChat`, wired in `Main.kt`.
- **Evidence:** 1 commit (`7eb6ecb`, 2026-05-22), 1 release (tag `GGWave`), 0 open issues/PRs, 69 KB, private.
- **Reason:** same feature, re-implemented in the live plugin; no history or artifacts worth keeping.

### WarriorVouchers
- **What it is:** voucher system for OP Prison (`plugin.yml`), voucher types + `FireworkOptions`.
- **Successor:** `RomanicaPlugin` - `economy/VoucherService.kt`, `VoucherCommand.kt`, `VoucherPolicy.kt`, `VoucherRedeemGate.kt`. The successor is larger: money, tokens, rank-skip, prestige, crate-key and fly-time vouchers, HMAC-signed payloads and a one-time redeem registry.
- **Evidence:** 2 commits (`a90e3cd`, 2026-05-30), 1 release (tag `WarriorVouchers`), 0 open issues/PRs, 95 KB, private.
- **Reason:** the only old-only item seen is the firework cosmetic (`voucher/FireworkOptions.java`); the voucher feature itself is superseded and richer.

---

## NEEDS CHECK (stale, but maybe unique commits/features/releases)

### PlayTimeReborn
- **What it is:** playtime tracker with SQLite, HikariCP, PlaceholderAPI expansion, `/playtime` and `/playtimeadmin` (top/uptime).
- **Successor:** `RomanicaPlugin` - `gameplay/PlaytimeService.kt` (DB-backed tracking, flush task, last-seen) and `/playtime | /pt` in `CommandCatalog.kt`.
- **Evidence:** 1 commit (`d4419f0`, 2026-05-25), 1 release (tag `Playtime`), 0 open issues/PRs, 68 KB, private.
- **Why not SAFE:** the old `top`, `uptime`, "check others" and PlaceholderAPI expansion were not found in a targeted search of the successor. Core tracking is covered; verify those extras before deleting.

### OpenInvReborn
- **What it is:** OpenInv clone - open/edit inventories and ender chests, item and enchant searches, container search, silent containers, toggles.
- **Successor:** `RomanicaPlugin` - `commands/InspectCommand.kt` (inventory inspect) and `commands/EcSeeCommand.kt` (ender chest view).
- **Evidence:** 2 commits (`39c2305`, 2026-05-30), 1 release (tag `OpenInv`), 0 open issues/PRs, 70 KB, private.
- **Why not SAFE:** `searchinv`, `searchender`, `searchenchant`, `searchcontainer`, `silentcontainer` and the toggle manager have no match in the successor search. The view commands exist; the search/silent features may be unique work.

### ServerListPlusReborn
- **What it is:** server-list customization - MOTD, favicon, virtual hosts, PlaceholderAPI, Gson config, SQLite cache.
- **Successor:** `RomanicaPlugin` - `network/ServerListService.kt` (MOTD lines, append text, ping listener).
- **Evidence:** 1 commit (`6548b6a`, 2026-05-23), 1 release (tag `ServerListPlusReborn`), 0 open issues/PRs, 71 KB, private.
- **Why not SAFE:** `ServerListService.kt` has no favicon/`ServerIcon`, virtual-host or placeholder handling; the old `FaviconLoader`/`VirtualHost` code is unique as far as this search shows.

### TradeSystem
- **What it is:** player-to-player trading - GUI, layout editor, blacklist, tax, proxy support, DB trade log, Vault/PlayerPoints/TokenManager integration.
- **Successor:** `RomanicaPlugin` - `economy/TradeService.kt`, `TradeSession.kt`, `TradeGUI.kt`, `commands/TradeCommand.kt` (escrow, trade log, DB writes).
- **Evidence:** 1 commit (`710aabd`, 2026-05-22), 1 release (tag `TradeSystem`), 0 open issues/PRs, 100 KB, private.
- **Why not SAFE:** the core trade flow is superseded, but blacklist, tax, proxy support and the layout editor were not found in the successor.

### ResourcePackRequirer
- **What it is:** force players to accept a resource pack, with custom placeholders (`plugin.yml`).
- **Successor:** `RomanicaPlugin` - `system/PackPushService.kt` (enabled / external-url / required / prompt, SHA1 resolution, status listener) and `system/TrackPackService.kt`. The live config already points at `Romanica-MC/romanica-resourcepack` releases.
- **Evidence:** 1 commit (`5706f26`, 2026-05-25), 1 release (tag `ResourcePackRequirer`), 0 open issues/PRs, 64 KB, private.
- **Why not SAFE:** the required-pack push is covered, but PlaceholderAPI support in the pack URL/prompt was not found in the successor.

### U-Momentum
- **What it is:** "Momentum reward system for breaking blocks consecutively" - Vault economy, reward levels, `/momentum`.
- **Successor:** none found. `RomanicaPlugin` has streak/enchant code and `MovementSimulator` anticheat, but no consecutive-block-break reward system matching this plugin.
- **Evidence:** 2 commits (`163a8fa`, 2026-05-30), 1 release (tag `U-Momentum`), 0 open issues/PRs, 68 KB, private.
- **Why not SAFE:** no evidence its behaviour exists elsewhere; the 1.0.0 jar is the only copy if the code is not ported.

### U-Rpg
- **What it is:** "Modern RPG Launcher plugin for OP Prison" - RPG launcher items (`PumpkinLauncher`), rarities, Vault dependency, `/rpg`.
- **Successor:** none found. `RomanicaPlugin` RPG/quest code is not a launcher item system.
- **Evidence:** 4 commits (`c188851`, 2026-05-22), 1 release (tag `U-Rpg`), 0 open issues/PRs, 208 KB, private.
- **Why not SAFE:** unique gameplay item behaviour, no successor identified.

### minecraft_panel
- **What it is:** PySide6 desktop "Minecraft Server Hosting Panel" (`main.py` -> `app.ui.main_window.MainWindow`), release `Panel Minecraft Server Hosting Panel v1.0.0` with 1 asset.
- **Successor:** none. The Romanica-MC repos are the game plugin, website/backend, launcher, client and resource pack, not a server-hosting panel.
- **Evidence:** 2 commits (`da67887`, 2026-05-25), 1 release, 0 open issues/PRs, 376,235 KB (~367 MB - the largest old repo), private.
- **Why not SAFE:** standalone tool with no replacement; check whether it still has value before deleting.

### Template
- **What it is:** static PayNow storefront template - `index.html`, `cart.html`, `product.html`, `category.html`, `account.html`, `complete.html`, `custom_page.html`, giftcard/payment-goal/recent-payments/top-customer modules, `schema.json`.
- **Successor:** none confirmed. Romanica has PayNow specs (`RomanicaPlugin/docs/season-2/launch/paynow-spec.md`) and the frontend/backend, but no repo was shown to supersede this template.
- **Evidence:** 3 commits (`92df164`, 2026-08-02; authors `hubm5796-blip` and `MylesThePro1`), 0 releases, 0 open issues/PRs, 1,727 KB, private.
- **Why not SAFE:** possibly an older store prototype, possibly still the storefront source; no direct successor to compare.

### Crest
- **What it is:** planning documentation for a private desktop social-media publishing tool (Rust/Tauri/React planned), with an MCP server. Status "Planning / pre-implementation".
- **Successor:** none. `romanica-growth` is marketing tooling for Romanica, not a social publishing product.
- **Evidence:** 9 commits (`3e2ea5e`, 2026-07-28), 1 release, 0 open issues/PRs, 759 KB, private.
- **Why not SAFE:** unique planning docs and a release; stale since July 2026, so the owner should decide whether to keep or abandon the idea.

---

## KEEP (active, or not part of the Romanica repo replacement story)

### PulseMobile
- **What it is:** native iOS music player (SwiftUI/AVFoundation), the owner's separate music-app product line.
- **Successor:** none in `Romanica-MC`; not a server project.
- **Evidence:** 16 commits (`9126cf1`, 2026-07-02), 0 releases, 0 open issues/PRs, 158,155 KB (~154 MB), private.
- **Reason:** active product, no Romanica replacement; deleting it is not implied by L4.

### nebe-points
- **What it is:** classroom points system for Business Management (Cloudflare Worker + D1 + static frontend), live at `nebe-points.nebe-points.workers.dev`.
- **Successor:** none; unrelated to Romanica.
- **Evidence:** 11 commits (`c21b59a`, 2026-11-12), 0 releases, 0 open issues/PRs, 372 KB, private.
- **Reason:** active unrelated app, not an old Romanica repo.

### codeden
- **What it is:** the public fork of the CodeDen agent harness (`leonvanzyl/codeden`) that this environment runs in.
- **Successor:** none; it is the tool, not legacy server code.
- **Evidence:** 1,049 commits on `main` (`87b454d`, 2026-12-20), fork of upstream, 0 releases, 28 open issues + 1 open PR, 111,662 KB (~109 MB), public.
- **Reason:** 268 commits ahead of upstream `main` (0 behind) - it carries unique work and is in active use. Do not delete.

---

## Notes and limits

- Nothing was changed on GitHub: all calls were reads, and the clones live only in the temp folder.
- Feature parity is source-level evidence (class/file search), not a runtime test. A NEEDS CHECK item can move to SAFE if the owner confirms the listed extra is unwanted, or to KEEP if it must be ported first.
- The old repos are independent histories (single "Update" squashed commits, 1-4 commits each), so there are no mergeable unique commits in the git sense; the risk is in unported features and the single release jar per repo.
- The `ImperiumMC` org's 5 public repos were listed but not classified, for the account-ambiguity reason above.
