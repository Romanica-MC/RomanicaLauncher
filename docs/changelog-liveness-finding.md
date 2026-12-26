# Why six client and launcher changelog drafts never post

Read from `Romanica-MC/romanica-backend` `master` on 2026-12-27 (`gh api`, files
`src/changelog/liveness.ts`, `prSync.ts`, `store.ts`, `releaseSync.ts`). This page records the
finding and the exact change the backend needs. Nothing here changes the launcher.

## The rule the backend applies

`checkChangelogLive()` only calls an entry live when it can name evidence:

1. a **running version** reported for the entry's product that matches the entry's version;
2. a **published release URL** on the entry (`links.release`);
3. a newer deployed website build (website entries);
4. the running plugin build (plugin-origin server entries);
5. a newer backend deploy stamp (backend/bot `server` entries only).

Client, launcher and pack entries cannot use 3, 4 or 5, and no surface reports a running
launcher, client or pack version (`runningVersions` is not populated for them). So for these
three products the **only** live signal is `links.release`.

## How that link is filled

`firstReleaseLinkAfter(product, since)` in `store.ts` picks the earliest stored release entry
with

```
product = ?  AND  date > since  AND  synced_at IS NOT NULL  AND  links LIKE '%release%'
ORDER BY date ASC, id ASC LIMIT 25
```

where `since` is the draft's own date. `linkWaitingDraftsToReleases()` runs on every sync pass
over rows with `status = 'draft'`, `discord_message_id IS NULL`, and `id LIKE 'pr-%' OR
'backfill-%'`, and fills a **missing** link only — it never rewrites one.

Drafts made by the PR sync are written with `version: null` and `links: { pr: <url> }`
(`prToChangelogDraft()`). They have no version for signal 1 and no way to earn signal 2 unless a
release is published strictly *after* them.

## The observed state

| Product | Newest published release | Merged PRs behind the held drafts |
| - | - | - |
| launcher | `v0.2.9`, 2026-12-23 | #197, #198, #199, #203, #204, #210, #211, #212 (2026-12-23 → 12-26) |
| client | `0.2.0-beta.27`, 2026-10-27 | #101–#126 (2026-12-22 → 12-25) |
| pack | `v2.0.11`, 2026-12-23 | — |

Every held draft has a `date` after its product's newest release, so `date > since` returns no
row, `links.release` stays null, and the auto-publish leg correctly holds the draft. The drafts
are not broken and the liveness check is not wrong: nothing has shipped yet that contains the
changes.

## The change the backend needs

Two ways out. The owner picks one; code change is only needed for option 1.

### Option 1 (backend code) — let a PR draft link to the release that *ships* it

A release published after the PR merged but before the draft's own recorded date is a real
signal, and the current `date > since` filter throws it away — for example a release cut at
23:00 that the sync only sees on a pass at 01:00 the next day. Widen the window to the PR's
merge date rather than the draft date.

In `src/changelog/prSync.ts`, pass the PR merge date (not the draft date) to the lookup in
`processPr()`:

```ts
const draft = prToChangelogDraft(pr, repo);
if (draft) {
  if (!draft.links?.release) {
    // A release published after the merge may still predate this draft row:
    // the draft is only written on the next sync pass.
    const release = await firstReleaseLinkAfter(draft.product, Date.parse(pr.merged_at!));
    if (release) draft.links = { ...draft.links, release };
  }
  ...
}
```

and in `store.ts` make the same change in `firstReleaseLinkAfter`'s callers' shared helper for
the held backlog (`linkWaitingDraftsToReleases()`), which needs the merge date it does not
currently store. `changelog_entry.date` is the merge date for `pr-*` rows, so
`firstReleaseLinkAfter(draft.product, draft.date)` there is already correct **once the draft row
exists**; the only gap is the same-pass case above.

Keep the strict `date > since` ordering — do not drop it to `>=`, or a draft can link to a
release that shipped *before* its change and claim a live signal it does not have.

Tests that must fail before this change and pass after, in the backend's own suite:

- a PR merged before a release, whose draft row is created on a pass that runs after the
  release was published, gets `links.release` on creation (today: stays null);
- an unchanged replay of the same pass does not produce a second row or rewrite the link;
- a draft whose only candidate release predates its merge date still gets no link.

### Option 2 (no code change) — publish the next release of each product

Each held draft clears on the next release of its own product, because `linkWaitingDraftsToReleases()`
runs every pass. That means one launcher release above `v0.2.9`, one client release above
`0.2.0-beta.27`, and one pack release above `v2.0.11`. Release only from the default branch, per
`AGENTS.md`, and only with the evidence that page requires.

## What this launcher repo supplies and what it cannot

Released launchers report no version to the backend today: `app/main/launchercore.js` and
`app/main/ipc.js` pass `app.getVersion()` only to the game's ProcessBuilder and to the crash
report, and the distribution index carries no launcher-version field for the backend to read.
So the launcher cannot satisfy signal 1 and cannot supply the release URL itself — the backend
writes that link from the GitHub release it reads. The launcher's contribution at release time
is simply the release: `electron-builder.yml` already generates `latest.yml` and the update feed
for `Romanica-MC/RomanicaLauncher`, and the release body is composed from the release notes
(issue #122), never edited in-tree.

**Not verified:** none of the above was exercised against a running backend or a real release;
it is a reading of `master` plus the live release and PR lists. Confirming it needs either a new
release of one of the three products and a changelog sync pass, or the option 1 patch with the
backend's tests.
