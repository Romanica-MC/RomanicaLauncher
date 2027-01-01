const test   = require('node:test')
const assert = require('node:assert')
const { spawnSync } = require('node:child_process')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const worldbackup = require('../app/main/worldbackup')

/* ------------------------------------------------------------------ */
/* Real-filesystem tests over temp dirs (never %APPDATA%)              */
/* ------------------------------------------------------------------ */

const T0 = '2026-10-28T14:30:15Z'
const T1 = '2026-10-28T14:30:16Z'
const T2 = '2026-10-28T14:30:17Z'
const T3 = '2026-10-28T14:30:18Z'
const T4 = '2026-10-28T14:30:19Z'

const at = (iso) => () => new Date(iso)

async function makeRoot(t){
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-worldbackup-'))
    t.after(() => fs.remove(root))
    return root
}

async function writeWorld(instanceDir, name, files){
    for(const [rel, body] of Object.entries(files)){
        const file = path.join(instanceDir, 'saves', name, rel)
        await fs.ensureDir(path.dirname(file))
        await fs.writeFile(file, body)
    }
}

async function touch(file, body, iso){
    await fs.writeFile(file, body)
    const date = new Date(iso)
    await fs.utimes(file, date, date)
}

async function snapshot(dir){
    const out = {}
    const walk = async (current, rel) => {
        for(const entry of await fs.readdir(current, { withFileTypes: true })){
            const abs = path.join(current, entry.name)
            const key = rel === '' ? entry.name : `${rel}/${entry.name}`
            if(entry.isDirectory()){
                await walk(abs, key)
            } else {
                out[key] = await fs.readFile(abs, 'utf8')
            }
        }
    }
    await walk(dir, '')
    return out
}

async function backupNames(root){
    try {
        return (await fs.readdir(root, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
            .map((entry) => entry.name)
            .sort()
    } catch {
        return []
    }
}

async function tempNames(root){
    try {
        return (await fs.readdir(root)).filter((name) => name.startsWith('.tmp-'))
    } catch {
        return []
    }
}

function deadPid(){
    const child = spawnSync(process.execPath, ['-e', ''])
    assert.strictEqual(child.status, 0)
    return child.pid
}

test('copies every world into a timestamped folder and leaves saves untouched', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'survival-level', 'region/r.0.0.mca': 'region' })
    await writeWorld(instance, 'Creative', { 'level.dat': 'creative-level' })
    const saves = path.join(instance, 'saves')
    const before = await snapshot(saves)

    const result = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    assert.strictEqual(result.created, true)
    assert.strictEqual(result.reason, 'created')
    assert.deepStrictEqual(result.copied, ['Creative', 'Survival'])
    assert.deepStrictEqual(result.skipped, [])
    assert.strictEqual(path.basename(result.backupDir), '20261028-143015')
    assert.strictEqual(await fs.readFile(path.join(result.backupDir, 'Survival', 'level.dat'), 'utf8'), 'survival-level')
    assert.strictEqual(await fs.readFile(path.join(result.backupDir, 'Survival', 'region', 'r.0.0.mca'), 'utf8'), 'region')
    assert.strictEqual(await fs.readFile(path.join(result.backupDir, 'Creative', 'level.dat'), 'utf8'), 'creative-level')
    assert.deepStrictEqual(await snapshot(saves), before, 'saves must be byte-identical after a backup')
})

test('a second run with unchanged saves creates no backup', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'level' })

    const first = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })
    const second = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T1) })

    assert.strictEqual(first.created, true)
    assert.strictEqual(second.created, false)
    assert.strictEqual(second.reason, 'unchanged')
    assert.deepStrictEqual(second.skipped, ['Survival'])
    assert.strictEqual(second.backupDir, '')
    assert.deepStrictEqual(await backupNames(path.join(instance, 'backups', 'worlds')), ['20261028-143015'])
})

test('only changed worlds are copied, unchanged ones are skipped', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'level-1' })
    await writeWorld(instance, 'Creative', { 'level.dat': 'level-2' })
    await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    await touch(path.join(instance, 'saves', 'Survival', 'level.dat'), 'level-1-changed', T1)
    const result = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T1) })

    assert.strictEqual(result.created, true)
    assert.deepStrictEqual(result.copied, ['Survival'])
    assert.deepStrictEqual(result.skipped, ['Creative'])
    assert.strictEqual(await fs.readFile(path.join(result.backupDir, 'Survival', 'level.dat'), 'utf8'), 'level-1-changed')
    // Creative was skipped from saves but is still carried into the backup, so
    // the folder is a complete snapshot.
    assert.strictEqual(await fs.readFile(path.join(result.backupDir, 'Creative', 'level.dat'), 'utf8'), 'level-2')
})

test('retention keeps the newest N backups and never touches foreign entries', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    const backupRoot = path.join(instance, 'backups', 'worlds')
    const worldFile = path.join(instance, 'saves', 'Survival', 'level.dat')
    await writeWorld(instance, 'Survival', { 'level.dat': 'v0' })

    // Entries a player (or an older launcher) could leave beside the backups.
    await fs.ensureDir(path.join(backupRoot, 'my-own-notes'))
    await fs.writeFile(path.join(backupRoot, 'my-own-notes', 'keep.txt'), 'keep me')
    await fs.ensureDir(path.join(backupRoot, '20200101-000000'))
    await fs.writeFile(path.join(backupRoot, '20200101-000000', 'no-manifest.txt'), 'not ours')

    const stamps = [T0, T1, T2, T3, T4]
    let lastPruned = []
    for(let i = 0; i < stamps.length; i++){
        await touch(worldFile, `v${i}`, stamps[i])
        const result = await worldbackup.backupWorlds({ instanceDir: instance, now: at(stamps[i]) })
        assert.strictEqual(result.created, true, `run ${i} should create a backup`)
        lastPruned = result.pruned
    }

    // Five backups were made; the default keeps three, so two were pruned over
    // the last runs. The newest three survive.
    assert.strictEqual(lastPruned.length, 1)
    assert.deepStrictEqual(
        await backupNames(backupRoot),
        ['20200101-000000', '20261028-143017', '20261028-143018', '20261028-143019', 'my-own-notes']
    )
    assert.strictEqual(await fs.readFile(path.join(backupRoot, 'my-own-notes', 'keep.txt'), 'utf8'), 'keep me')
    assert.strictEqual(await fs.readFile(path.join(backupRoot, '20200101-000000', 'no-manifest.txt'), 'utf8'), 'not ours')
})

test('keep is clamped so the backup just made is never pruned', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'v0' })
    await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    await touch(path.join(instance, 'saves', 'Survival', 'level.dat'), 'v1', T1)
    const result = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T1), keep: 0 })

    assert.strictEqual(result.created, true)
    // keep 0 is clamped to 1: the older backup goes, the new one stays.
    assert.deepStrictEqual(result.pruned, [path.join(instance, 'backups', 'worlds', '20261028-143015')])
    assert.strictEqual(await fs.pathExists(result.backupDir), true)
})

test('a failed copy leaves no final or temp folder and keeps older backups', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    const backupRoot = path.join(instance, 'backups', 'worlds')
    await writeWorld(instance, 'Survival', { 'level.dat': 'v0' })
    const first = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    await touch(path.join(instance, 'saves', 'Survival', 'level.dat'), 'v1', T1)
    const result = await worldbackup.backupWorlds({
        instanceDir: instance,
        now: at(T1),
        copy: async () => { throw new Error('disk full') }
    })

    assert.strictEqual(result.created, false)
    assert.strictEqual(result.reason, 'copy-failed')
    assert.deepStrictEqual(result.copied, [])
    assert.deepStrictEqual(await backupNames(backupRoot), ['20261028-143015'])
    assert.deepStrictEqual(await tempNames(backupRoot), [], 'the temp copy must be removed')
    assert.strictEqual(await fs.readFile(path.join(first.backupDir, 'Survival', 'level.dat'), 'utf8'), 'v0')
})

test('two backups in the same second get distinct folder names', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    const worldFile = path.join(instance, 'saves', 'Survival', 'level.dat')
    await writeWorld(instance, 'Survival', { 'level.dat': 'v0' })

    const first = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })
    await touch(worldFile, 'v1', T1)
    const second = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    assert.strictEqual(path.basename(first.backupDir), '20261028-143015')
    assert.strictEqual(path.basename(second.backupDir), '20261028-143015-2')
    assert.strictEqual(await fs.readFile(path.join(second.backupDir, 'Survival', 'level.dat'), 'utf8'), 'v1')
})

test('cleanup keeps a live backup temp, removes dead and over-age ones', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    const backupRoot = path.join(instance, 'backups', 'worlds')
    await writeWorld(instance, 'Survival', { 'level.dat': 'v0' })

    const live = path.join(backupRoot, `.tmp-20261028-143015-${process.pid}-0`)
    const dead = path.join(backupRoot, `.tmp-20261028-143015-${deadPid()}-0`)
    const old  = path.join(backupRoot, `.tmp-20200101-000000-${process.pid}-0`)
    // Names from an unknown naming scheme: only their age may prove they are stale.
    const unknown = path.join(backupRoot, '.tmp-some-other-scheme')
    const unknownOld = path.join(backupRoot, '.tmp-some-older-scheme')
    for(const dir of [live, dead, old, unknown, unknownOld]){
        await fs.ensureDir(dir)
        await fs.writeFile(path.join(dir, 'partial.dat'), 'copy in progress')
    }
    const anHourBefore = new Date(new Date(T0).getTime() - 60 * 60 * 1000)
    await fs.utimes(unknown, anHourBefore, anHourBefore)
    await fs.utimes(unknownOld, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))

    const result = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    assert.strictEqual(result.created, true)
    assert.strictEqual(await fs.pathExists(live), true, 'a live process may still be using its temp directory')
    assert.strictEqual(await fs.pathExists(dead), false)
    assert.strictEqual(await fs.pathExists(old), false, 'a reused pid must not keep junk forever')
    assert.strictEqual(await fs.pathExists(unknown), true, 'an unparseable temp is kept while it is recent')
    assert.strictEqual(await fs.pathExists(unknownOld), false, 'an unparseable temp goes once it is old')
})

test('a backup running during another one still copies every world', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'survival' })
    await writeWorld(instance, 'Creative', { 'level.dat': 'creative' })

    let startedResolve
    const started = new Promise((resolve) => { startedResolve = resolve })
    let releaseResolve
    const release = new Promise((resolve) => { releaseResolve = resolve })
    let copies = 0
    const pausedCopy = async (src, dest, opts) => {
        await fs.copy(src, dest, opts)
        copies++
        if(copies === 1){
            startedResolve()
            await release
        }
    }

    const firstRun = worldbackup.backupWorlds({ instanceDir: instance, now: at(T0), copy: pausedCopy })
    await started
    const second = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T1) })
    releaseResolve()
    const first = await firstRun

    assert.strictEqual(second.created, true)
    assert.strictEqual(first.created, true)
    assert.strictEqual(await fs.readFile(path.join(first.backupDir, 'Creative', 'level.dat'), 'utf8'), 'creative')
    assert.strictEqual(await fs.readFile(path.join(first.backupDir, 'Survival', 'level.dat'), 'utf8'), 'survival')
})

test('retention never prunes the last copy of an unchanged world', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    const backupRoot = path.join(instance, 'backups', 'worlds')
    await writeWorld(instance, 'Alpha', { 'level.dat': 'alpha' })
    await writeWorld(instance, 'Beta', { 'level.dat': 'beta-0' })

    const stamps = [T0, T1, T2, T3]
    let last
    for(let i = 0; i < stamps.length; i++){
        await touch(path.join(instance, 'saves', 'Beta', 'level.dat'), `beta-${i + 1}`, stamps[i])
        last = await worldbackup.backupWorlds({ instanceDir: instance, now: at(stamps[i]), keep: 1 })
        assert.strictEqual(last.created, true, `run ${i} should create a backup`)
    }

    // Alpha never changed, so every run after the first skipped it. With
    // keep: 1 the only surviving backup must still contain it.
    assert.deepStrictEqual(await backupNames(backupRoot), ['20261028-143018'])
    assert.strictEqual(await fs.readFile(path.join(last.backupDir, 'Alpha', 'level.dat'), 'utf8'), 'alpha')
    assert.strictEqual(await fs.readFile(path.join(last.backupDir, 'Beta', 'level.dat'), 'utf8'), 'beta-4')
})

test('keep 3 still has the unchanged world in the newest backup after every run', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Alpha', { 'level.dat': 'alpha' })
    await writeWorld(instance, 'Beta', { 'level.dat': 'beta-0' })

    const stamps = [T0, T1, T2, T3]
    for(let i = 0; i < stamps.length; i++){
        await touch(path.join(instance, 'saves', 'Beta', 'level.dat'), `beta-${i + 1}`, stamps[i])
        const result = await worldbackup.backupWorlds({ instanceDir: instance, now: at(stamps[i]), keep: 3 })
        assert.strictEqual(result.created, true, `run ${i} should create a backup`)
        // Complete after every run, not only every second one.
        assert.strictEqual(await fs.readFile(path.join(result.backupDir, 'Alpha', 'level.dat'), 'utf8'), 'alpha')
    }
})

test('a skipped world is carried into the new backup with its fingerprint', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Alpha', { 'level.dat': 'alpha' })
    await writeWorld(instance, 'Beta', { 'level.dat': 'beta-0' })
    await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    const betaFile = path.join(instance, 'saves', 'Beta', 'level.dat')
    await touch(betaFile, 'beta-1', T1)
    const second = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T1) })

    assert.deepStrictEqual(second.skipped, ['Alpha'])
    assert.strictEqual(await fs.readFile(path.join(second.backupDir, 'Alpha', 'level.dat'), 'utf8'), 'alpha')
    const manifest = await fs.readJson(path.join(second.backupDir, worldbackup.MANIFEST_NAME))
    assert.ok(manifest.worlds.Alpha, 'a skipped world must keep its fingerprint')

    // The carried fingerprint means the next run still skips Alpha instead of
    // recopying a potentially huge save.
    await touch(betaFile, 'beta-2', T2)
    const third = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T2) })
    assert.deepStrictEqual(third.copied, ['Beta'])
    assert.deepStrictEqual(third.skipped, ['Alpha'])
    assert.strictEqual(await fs.readFile(path.join(third.backupDir, 'Alpha', 'level.dat'), 'utf8'), 'alpha')
})

test('missing or empty saves creates nothing', async (t) => {
    const root = await makeRoot(t)

    const missing = path.join(root, 'instances', 'Missing')
    const missingResult = await worldbackup.backupWorlds({ instanceDir: missing, now: at(T0) })
    assert.strictEqual(missingResult.created, false)
    assert.strictEqual(missingResult.reason, 'no-saves')
    assert.strictEqual(await fs.pathExists(path.join(missing, 'backups')), false)

    const empty = path.join(root, 'instances', 'Empty')
    await fs.ensureDir(path.join(empty, 'saves'))
    const emptyResult = await worldbackup.backupWorlds({ instanceDir: empty, now: at(T0) })
    assert.strictEqual(emptyResult.created, false)
    assert.strictEqual(emptyResult.reason, 'no-saves')
    assert.strictEqual(await fs.pathExists(path.join(empty, 'backups')), false)
})

test('an invalid instance path is reported, not thrown', async () => {
    const result = await worldbackup.backupWorlds({ instanceDir: '' })
    assert.strictEqual(result.created, false)
    assert.strictEqual(result.reason, 'invalid-instance')
})

test('listWorldBackups returns backups newest first with name/dir/manifest metadata', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'v1' })
    const b1 = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })
    await touch(path.join(instance, 'saves', 'Survival', 'level.dat'), 'v2', T1)
    const b2 = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T1) })

    const backups = await worldbackup.listWorldBackups(instance)
    assert.strictEqual(backups.length, 2)
    assert.deepStrictEqual(backups.map((b) => b.name), [b2.backupDir && path.basename(b2.backupDir), b1.backupDir && path.basename(b1.backupDir)])
    assert.strictEqual(backups[0].dir, b2.backupDir)
    assert.strictEqual(backups[1].dir, b1.backupDir)
    assert.strictEqual(backups[0].manifest.version, 1)
    assert.deepStrictEqual(Object.keys(backups[0].manifest.worlds), ['Survival'])
    assert.strictEqual(typeof backups[1].manifest.worlds, 'object')

    // empty/invalid instance returns an empty list (no throw)
    assert.deepStrictEqual(await worldbackup.listWorldBackups(''), [])
})

test('restoreWorld restores a world into an empty saves dir (copy only)', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'level-v1', 'region/r.0.0.mca': 'region-v1' })
    const backup = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })
    const backupSource = path.join(backup.backupDir, 'Survival')
    const sourceBefore = await snapshot(backupSource)

    // Remove the world so saves is empty, then restore.
    await fs.remove(path.join(instance, 'saves', 'Survival'))
    await fs.ensureDir(path.join(instance, 'saves'))
    const result = await worldbackup.restoreWorld({
        instanceDir: instance,
        backup: path.basename(backup.backupDir),
        worldName: 'Survival',
        now: at(T1)
    })

    assert.strictEqual(result.restored, true)
    assert.strictEqual(result.ok, true)
    assert.strictEqual(result.reason, 'restored')
    assert.strictEqual(result.restoredName, 'Survival')
    assert.strictEqual(result.backupName, path.basename(backup.backupDir))
    const restoredDir = path.join(instance, 'saves', 'Survival')
    assert.deepStrictEqual(await snapshot(restoredDir), sourceBefore, 'restored world must match the backup copy')
    assert.deepStrictEqual(await snapshot(backupSource), sourceBefore, 'restore must not move or alter the backup copy')
})

test('restoreWorld does not overwrite an existing world and uses a non-conflicting name', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'original' })
    const backup = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    // Change the live world after the backup so we can prove it is untouched.
    await touch(path.join(instance, 'saves', 'Survival', 'level.dat'), 'live-changed', T1)
    const liveBefore = await snapshot(path.join(instance, 'saves', 'Survival'))

    const result = await worldbackup.restoreWorld({
        instanceDir: instance,
        backup: path.basename(backup.backupDir),
        worldName: 'Survival',
        now: at(T2)
    })

    const expectedName = 'Survival (Restored 20261028-143017)'
    assert.strictEqual(result.restored, true)
    assert.strictEqual(result.reason, 'restored')
    assert.strictEqual(result.restoredName, expectedName)
    assert.strictEqual(result.path, path.join(instance, 'saves', expectedName))

    // Existing world untouched.
    assert.deepStrictEqual(await snapshot(path.join(instance, 'saves', 'Survival')), liveBefore, 'existing world must not be modified')
    // Restored copy has the backup contents.
    assert.strictEqual(await fs.readFile(path.join(instance, 'saves', expectedName, 'level.dat'), 'utf8'), 'original')
    // Backup copy still intact.
    assert.strictEqual(await fs.readFile(path.join(backup.backupDir, 'Survival', 'level.dat'), 'utf8'), 'original')

    // A second restore at the same timestamp gets another non-conflicting name.
    const second = await worldbackup.restoreWorld({
        instanceDir: instance,
        backup: path.basename(backup.backupDir),
        worldName: 'Survival',
        now: at(T2)
    })
    assert.strictEqual(second.restored, true)
    assert.strictEqual(second.restoredName, 'Survival (Restored 20261028-143017-2)')
    assert.strictEqual(await fs.readFile(path.join(instance, 'saves', 'Survival (Restored 20261028-143017-2)', 'level.dat'), 'utf8'), 'original')
    assert.deepStrictEqual(await snapshot(path.join(instance, 'saves', 'Survival')), liveBefore, 'existing world still untouched after second restore')
})

test('restoreWorld reports missing backup or missing world', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'level' })
    const backup = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })

    const missingBackup = await worldbackup.restoreWorld({
        instanceDir: instance,
        backup: '20990101-000000',
        worldName: 'Survival',
        now: at(T1)
    })
    assert.strictEqual(missingBackup.restored, false)
    assert.strictEqual(missingBackup.ok, false)
    assert.strictEqual(missingBackup.reason, 'invalid-backup')

    const missingWorld = await worldbackup.restoreWorld({
        instanceDir: instance,
        backup: path.basename(backup.backupDir),
        worldName: 'Nope',
        now: at(T1)
    })
    assert.strictEqual(missingWorld.restored, false)
    assert.strictEqual(missingWorld.reason, 'missing-world')

    // no throw / structured result, and nothing was created
    assert.deepStrictEqual(await fs.readdir(path.join(instance, 'saves')), ['Survival'])
})

test('restoreWorld rejects invalid or path-traversal names', async (t) => {
    const root = await makeRoot(t)
    const instance = path.join(root, 'instances', 'Romanica')
    await writeWorld(instance, 'Survival', { 'level.dat': 'level' })
    const backup = await worldbackup.backupWorlds({ instanceDir: instance, now: at(T0) })
    const savesBefore = await snapshot(path.join(instance, 'saves'))

    const badWorldNames = ['../evil', '..', '.', 'a/b', 'a\\b', '', null, undefined]
    for(const worldName of badWorldNames){
        const res = await worldbackup.restoreWorld({
            instanceDir: instance,
            backup: path.basename(backup.backupDir),
            worldName,
            now: at(T1)
        })
        assert.strictEqual(res.restored, false, `worldName ${String(worldName)} must be rejected`)
        assert.strictEqual(res.reason, 'invalid-world', `worldName ${String(worldName)} reason`)
    }

    const badBackups = ['../evil', '..', '.', 'a/b', 'a\\b', path.join(instance, 'saves', 'Survival')]
    for(const badBackup of badBackups){
        const res = await worldbackup.restoreWorld({
            instanceDir: instance,
            backup: badBackup,
            worldName: 'Survival',
            now: at(T1)
        })
        assert.strictEqual(res.restored, false, `backup ${String(badBackup)} must be rejected`)
        assert.strictEqual(res.reason, 'invalid-backup', `backup ${String(badBackup)} reason`)
    }

    // Nothing changed.
    assert.deepStrictEqual(await snapshot(path.join(instance, 'saves')), savesBefore)
})
