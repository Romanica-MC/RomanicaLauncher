const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { HeliosDistribution } = require('helios-core/common')
const {
    reapStaleManagedModules,
    MANIFEST_FILE
} = require('../app/assets/js/managedmodcleanup.js')
const { sandboxElectron, stubModule } = require('../test-helpers/stubs')

const ROOT = path.resolve(__dirname, '..')
const JS   = path.join(ROOT, 'app', 'assets', 'js')

const CLIENT_MODULE_ID = 'net.imperiummc:imperium-client:0.2.0-beta.24'

function rawDistro(){
    return {
        version: '1.0.0',
        servers: [{
            id: 'RomanicaTest',
            name: 'Romanica Test',
            description: 'fixture server',
            version: '1.0.0',
            address: 'play.romanica.net',
            minecraftVersion: '26.3',
            mainServer: true,
            modules: [{
                id: CLIENT_MODULE_ID,
                name: 'Imperium Client',
                type: 'FabricMod',
                required: { value: true, def: true },
                artifact: { size: 26, MD5: '0123456789abcdef0123456789abcdef', url: 'http://127.0.0.1:1/client.jar' }
            }]
        }]
    }
}

/* ------------------------------------------------------------------ */
/* A mid-session Data Directory change leaves the loaded distribution */
/* on the old root; cleanup must not then reap the freshly synced pack. */
/* ------------------------------------------------------------------ */

test('a data-directory change mid-session cannot make cleanup delete the freshly synced pack', { timeout: 30000 }, async (t) => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-datadir-switch-'))
    t.after(() => fs.remove(base))

    const oldCommon    = path.join(base, 'old', 'common')
    const oldInstances = path.join(base, 'old', 'instances')
    const newCommon    = path.join(base, 'new', 'common')
    const newInstances = path.join(base, 'new', 'instances')

    // The distribution was loaded at startup, before the setting changed.
    const distro = new HeliosDistribution(rawDistro(), oldCommon, oldInstances)
    const clientModule = distro.servers[0].modules[0]

    // A launcher-managed file in the old root, and the current pack synced
    // under the new root after the change (same maven-relative path).
    const oldPath   = clientModule.getPath()
    const freshPath = path.join(newCommon, path.relative(oldCommon, oldPath))
    await fs.outputFile(oldPath, 'pack in the old root')
    await fs.outputFile(freshPath, 'freshly synced pack payload')

    // Launch cleanup still receives the startup distribution object and the
    // new common directory from ConfigManager.
    const result = await reapStaleManagedModules(distro, newCommon)

    assert.deepStrictEqual(
        result.removed.map(p => path.resolve(p)),
        [],
        'the current pack under the new root must not be reaped as stale'
    )
    assert.strictEqual(await fs.pathExists(freshPath), true, 'the freshly synced pack must survive cleanup')
    assert.strictEqual(await fs.pathExists(oldPath), true, 'files in the old directory must survive too')

    // After the restart the distribution is rebuilt against the new root, so
    // cleanup recognizes the pack as current and records it.
    const restarted = new HeliosDistribution(rawDistro(), newCommon, newInstances)
    const second = await reapStaleManagedModules(restarted, newCommon)
    assert.deepStrictEqual(second.removed, [], 'a restarted launcher reaps nothing')
    assert.strictEqual(second.kept, 1, 'the restarted distribution references the pack')

    const manifest = await fs.readJson(path.join(newCommon, MANIFEST_FILE))
    assert.deepStrictEqual(
        manifest.files,
        [path.relative(newCommon, freshPath).split(path.sep).join('/')],
        'the manifest records the current pack instead of being emptied'
    )
    assert.strictEqual(await fs.pathExists(oldPath), true, 'the old directory is never cleaned by the new one')
})

/* ------------------------------------------------------------------ */
/* setDataDirectory is the boundary of the launcher's territory: it   */
/* must reject roots that would let OPEN_PATH / TRASH_ITEM reach a     */
/* player's whole profile.                                             */
/* ------------------------------------------------------------------ */

test('setDataDirectory rejects paths that would widen the launcher territory', { timeout: 30000 }, async (t) => {
    const handlers = new Map()
    const ipcMain = {
        handle: (channel, fn) => handlers.set(channel, fn),
        on: () => {}
    }
    const { userData } = sandboxElectron({
        ipcMain,
        clipboard: {},
        dialog: {},
        shell: { openPath: async () => '' }
    })

    stubModule(path.join(JS, 'distromanager.js'), {
        DistroAPI: { getDistribution: async () => null, isDevMode: () => false }
    })
    stubModule(path.join(JS, 'authmanager.js'), {})
    stubModule(path.join(JS, 'dropinmodutil.js'), {})
    stubModule(path.join(JS, 'highdetail.js'), { reconcileModConfigs(){} })
    stubModule(path.join(ROOT, 'app', 'main', 'launchercore.js'), { configSnapshot: () => ({}) })
    stubModule(path.join(ROOT, 'app', 'main', 'launchservice.js'), {})
    stubModule(path.join(ROOT, 'app', 'main', 'crashreport.js'), { LIMITS: {}, upload: async () => ({}) })

    const ipc = require('../app/main/ipc')
    ipc.register(() => null)
    const apply = handlers.get('IMPERIUM_CONFIG_APPLY')
    assert.strictEqual(typeof apply, 'function', 'CONFIG_APPLY handler must be registered')

    const ConfigManager = require('../app/assets/js/configmanager')
    ConfigManager.load()
    const safeDir = path.join(userData, 'launcher-data')
    await fs.ensureDir(safeDir)

    const cases = [
        ['a relative path', path.join('relative', 'data')],
        ['a path that is not a directory', path.join(userData, 'missing-dir')],
        ['an OS root', path.parse(userData).root],
        ['the user profile', os.homedir()],
        ['a parent of userData', path.dirname(userData)]
    ]

    for(const [name, value] of cases){
        await t.test(`rejects ${name}`, async () => {
            const before = ConfigManager.getDataDirectory()
            const res = await apply({}, 'setDataDirectory', [value])
            assert.notStrictEqual(res.ok, true, `${name} must be rejected`)
            assert.strictEqual(ConfigManager.getDataDirectory(), before, `${name} must not become the data directory`)
        })
    }

    await t.test('still accepts an ordinary launcher directory', async () => {
        const res = await apply({}, 'setDataDirectory', [safeDir])
        assert.strictEqual(res.ok, true, 'a normal directory must stay selectable')
        assert.strictEqual(ConfigManager.getDataDirectory(), safeDir)
    })

    await t.test('OPEN_PATH cannot reach an arbitrary data directory', async () => {
        // The configured data directory is not a blanket shell permission:
        // only the instance, modstore and launcher-profile subtrees are.
        const externalData = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-external-data-'))
        const target = path.join(externalData, 'not-a-shell-root')
        await fs.ensureDir(target)
        const before = ConfigManager.getDataDirectory()
        ConfigManager.setDataDirectory(externalData)
        try {
            const openPath = handlers.get('IMPERIUM_OPEN_PATH')
            const res = await openPath({}, target)
            assert.strictEqual(res.ok, false, 'a configured data directory is not a shell root')
        } finally {
            ConfigManager.setDataDirectory(before)
            await fs.remove(externalData)
        }
    })
})
