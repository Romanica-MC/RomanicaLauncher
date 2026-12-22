const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const migration = require('../app/main/userdatamigration')
const { stubModule } = require('../test-helpers/stubs')

/* ------------------------------------------------------------------ */
/* Real-filesystem tests over temp dirs                                */
/* ------------------------------------------------------------------ */

async function makeRoot(t){
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-userdata-'))
    t.after(() => fs.remove(root))
    return root
}

test('migrate copies config.json and the distribution cache into the new userData dir', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeJson(path.join(legacy, 'config.json'), { selectedServer: 'ImperiumMC' })
    await fs.writeJson(path.join(legacy, 'distribution.json'), { version: '1.0.0' })
    // Unknown files must NOT be carried over.
    await fs.writeFile(path.join(legacy, 'GPUCache-junk'), 'junk')

    const result = migration.migrate({ appData, userData: target })

    assert.strictEqual(result.migrated, true)
    assert.deepStrictEqual(result.copied.sort(), ['config.json', 'distribution.json'])
    assert.strictEqual(fs.existsSync(path.join(target, 'config.json')), true)
    assert.strictEqual(fs.existsSync(path.join(target, 'distribution.json')), true)
    assert.strictEqual(fs.existsSync(path.join(target, 'GPUCache-junk')), false, 'unknown files must not be copied')
    assert.deepStrictEqual(
        await fs.readJson(path.join(target, 'config.json')),
        { selectedServer: 'ImperiumMC' }
    )
})

test('migrate keeps the legacy directory untouched as a backup', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    const configBody = JSON.stringify({ marker: 'legacy' }, null, 4)
    await fs.writeFile(path.join(legacy, 'config.json'), configBody)

    migration.migrate({ appData, userData: target })

    assert.strictEqual(fs.existsSync(legacy), true, 'legacy dir must survive')
    assert.strictEqual(await fs.readFile(path.join(legacy, 'config.json'), 'utf8'), configBody,
        'legacy config must be byte-identical (copy, not move)')
})

test('migrate also carries the dev distribution cache when present', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{}')
    await fs.writeFile(path.join(legacy, 'distribution_dev.json'), '{}')

    const result = migration.migrate({ appData, userData: target })

    assert.deepStrictEqual(result.copied.sort(), ['config.json', 'distribution_dev.json'])
})

test('migrate is a no-op when the new userData dir already exists', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{"legacy":true}')
    await fs.ensureDir(target)
    await fs.writeFile(path.join(target, 'config.json'), '{"current":true}')

    const result = migration.migrate({ appData, userData: target })

    assert.strictEqual(result.migrated, false)
    assert.strictEqual(result.reason, 'destination-exists')
    assert.deepStrictEqual(result.copied, [])
    // The existing profile must not have been merged into or overwritten.
    assert.deepStrictEqual(await fs.readJson(path.join(target, 'config.json')), { current: true })
})

test('migrate is a no-op when there is no legacy directory', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const target = path.join(appData, 'Romanica Launcher')

    const result = migration.migrate({ appData, userData: target })

    assert.strictEqual(result.migrated, false)
    assert.strictEqual(result.reason, 'no-legacy-directory')
    assert.strictEqual(fs.existsSync(target), false, 'nothing should be created')
})

test('migrate tolerates a legacy directory that holds none of the carry-over files', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'unrelated.txt'), 'x')

    const result = migration.migrate({ appData, userData: target })

    assert.strictEqual(result.migrated, false)
    assert.strictEqual(result.reason, 'legacy-directory-empty')
    assert.strictEqual(fs.existsSync(path.join(target, 'config.json')), false)
})

test('migrate survives a copy failure without throwing', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{}')

    const logged = []
    const result = migration.migrate({
        appData,
        userData: target,
        copyFileSync: () => { throw new Error('EACCES: disk on fire') },
        log: (msg) => logged.push(msg)
    })

    assert.strictEqual(result.migrated, false)
    assert.strictEqual(result.reason, 'copy-failed')
    assert.deepStrictEqual(result.copied, [], 'a failed copy reports nothing as carried')
    assert.strictEqual(fs.existsSync(path.join(target, 'config.json')), false,
        'ConfigManager must never see a half-migrated config')
    assert.strictEqual(logged.length, 1)
    assert.match(logged[0], /copy failed/)
})

test('migrate retries after a failed copy instead of treating the leftover destination as migrated', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{"legacy":true}')

    const failed = migration.migrate({
        appData,
        userData: target,
        copyFileSync: () => { throw new Error('EACCES: config.json locked') }
    })
    assert.strictEqual(failed.reason, 'copy-failed')

    const retried = migration.migrate({ appData, userData: target })
    assert.strictEqual(retried.reason, 'migrated', 'a later boot must retry the migration')
    assert.strictEqual(fs.existsSync(path.join(target, 'config.json')), true)
})

test('migrate replaces an empty leftover destination from an earlier failed copy', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{"legacy":true}')
    // What the old code left behind after a failed copy: the directory exists
    // but holds none of the carried files.
    await fs.ensureDir(target)

    const result = migration.migrate({ appData, userData: target })

    assert.strictEqual(result.reason, 'migrated')
    assert.deepStrictEqual(await fs.readJson(path.join(target, 'config.json')), { legacy: true })
})

test('a successful migration is not repeated and never overwrites the live profile', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{"legacy":true}')

    assert.strictEqual(migration.migrate({ appData, userData: target }).reason, 'migrated')
    // The player used the launcher after the migration: later choices live in
    // the destination and must win over the legacy copy on every later boot.
    await fs.writeJson(path.join(target, 'config.json'), { current: true })

    const second = migration.migrate({ appData, userData: target })

    assert.strictEqual(second.migrated, false)
    assert.strictEqual(second.reason, 'destination-exists')
    assert.deepStrictEqual(second.copied, [])
    assert.deepStrictEqual(await fs.readJson(path.join(target, 'config.json')), { current: true })
    assert.deepStrictEqual(await fs.readJson(path.join(legacy, 'config.json')), { legacy: true },
        'the legacy backup stays untouched')
})

test('migrate never overwrites a destination that holds any carried file', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    const target = path.join(appData, 'Romanica Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{"legacy":true}')
    await fs.ensureDir(target)
    await fs.writeFile(path.join(target, 'distribution.json'), '{"cached":true}')

    const result = migration.migrate({ appData, userData: target })

    assert.strictEqual(result.reason, 'destination-exists')
    assert.strictEqual(fs.existsSync(path.join(target, 'config.json')), false)
    assert.deepStrictEqual(await fs.readJson(path.join(target, 'distribution.json')), { cached: true })
})

test('migrate rejects invalid paths without touching the filesystem', () => {
    const result = migration.migrate({ appData: undefined, userData: null })
    assert.strictEqual(result.migrated, false)
    assert.strictEqual(result.reason, 'invalid-paths')
})

/* ------------------------------------------------------------------ */
/* init() wiring: electron stub -> real paths -> migrate               */
/* ------------------------------------------------------------------ */

test('init resolves appData/userData from the electron app and delegates to migrate', async (t) => {
    const root = await makeRoot(t)
    const appData = path.join(root, 'appdata')
    const legacy = path.join(appData, 'Imperium Launcher')
    await fs.ensureDir(legacy)
    await fs.writeFile(path.join(legacy, 'config.json'), '{"selectedServer":"ImperiumMC"}')

    // Seed the module cache with electron and helios-core stubs so the
    // lazy requires inside init() resolve to our fakes, even when those
    // packages are not installed.
    const electronPath = stubModule('electron', {
        app: { getPath: (name) => (name === 'userData' ? path.join(appData, 'Romanica Launcher') : appData) }
    })
    t.after(() => { delete require.cache[electronPath] })

    const messages = []
    const heliosCorePath = stubModule('helios-core', {
        LoggerUtil: {
            getLogger: (name) => ({
                info: (msg) => messages.push(`[${name}] ${msg}`)
            })
        }
    })
    t.after(() => { delete require.cache[heliosCorePath] })

    migration.init()

    assert.strictEqual(fs.existsSync(path.join(appData, 'Romanica Launcher', 'config.json')), true,
        'init must run the real migration against the stubbed paths')
    assert.ok(messages.some((m) => m.includes('[UserDataMigration]')), 'init logs the migration result through LoggerUtil')
})
