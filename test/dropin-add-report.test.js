/**
 * Issue #47: skipped drop-in mods/shaderpacks must be reported, not
 * swallowed as a plain success. Drives the real MODS_ADD handler in
 * app/main/ipc.js with a stubbed distribution (one fake server) and
 * temp directories only.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { stubModule, sandboxElectron } = require('../test-helpers/stubs')

const handlers = {}
sandboxElectron({
    ipcMain: {
        handle: (channel, fn) => { handlers[channel] = fn },
        on: () => {}
    },
    clipboard: {},
    dialog: {}
})

const realMojang = require('helios-core/mojang')
stubModule('helios-core/mojang', Object.assign({}, realMojang, { MojangRestAPI: {} }))

// Fake servers so MODS_ADD can resolve a destination without the
// network or the live distribution index.
const fakeServers = {
    Romanica: { rawServer: { id: 'Romanica', minecraftVersion: '26.3' }, modules: [] },
    OtherServer: { rawServer: { id: 'OtherServer', minecraftVersion: '26.3' }, modules: [] },
    ForgeServer: { rawServer: { id: 'ForgeServer', minecraftVersion: '26.3' }, modules: [{ rawModule: { id: 'net.minecraftforge:forge:1.0' } }] }
}
stubModule(require.resolve('../app/assets/js/distromanager'), {
    DistroAPI: {
        getDistribution: async () => ({ getServerById: (id) => fakeServers[id] || null })
    },
    MASTER_DISTRO_URL: '',
    REMOTE_DISTRO_URL: '',
    resolveDistroUrl: () => ''
})

const { fabricJar } = require('../test-helpers/jars')
require('../app/assets/js/langloader').setupLanguage()
const ConfigManager = require('../app/assets/js/configmanager')
ConfigManager.load()
require('../app/main/ipc').register(() => null)

const addFiles = (kind, names, srcPaths) => handlers.IMPERIUM_MODS_ADD(null, 'Romanica', kind, names, srcPaths)

async function staging(t){
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-dropin-add-'))
    t.after(() => fs.remove(root))
    const srcDir = path.join(root, 'downloads')
    await fs.ensureDir(srcDir)
    const instanceDir = path.join(ConfigManager.getInstanceDirectory(), 'Romanica')
    return { srcDir, instanceDir, modsDir: path.join(instanceDir, 'mods'), shadersDir: path.join(instanceDir, 'shaderpacks') }
}

test('a duplicate mod is reported as skipped with its reason, valid files still added', async (t) => {
    const { srcDir, modsDir } = await staging(t)
    await fs.ensureDir(modsDir)
    await fs.writeFile(path.join(modsDir, 'example.jar'), 'existing-bytes')
    const dupSrc = path.join(srcDir, 'example.jar')
    const newSrc = path.join(srcDir, 'other.jar')
    const jar = fabricJar()
    await fs.writeFile(dupSrc, 'new-bytes')
    await fs.writeFile(newSrc, jar)

    const res = await addFiles('mod', ['example.jar', 'other.jar'], [dupSrc, newSrc])

    assert.strictEqual(res.ok, true)
    assert.deepStrictEqual(res.added, ['other.jar'], 'handler passes the added names back')
    assert.strictEqual(res.skipped.length, 1, 'handler passes the skipped files back instead of a plain success')
    assert.strictEqual(res.skipped[0].name, 'example.jar')
    assert.match(res.skipped[0].reason, /already exists/)
    assert.strictEqual(await fs.readFile(path.join(modsDir, 'example.jar'), 'utf8'), 'existing-bytes', 'existing file not overwritten')
    assert.deepStrictEqual(await fs.readFile(path.join(modsDir, 'other.jar')), jar, 'valid file in the mixed batch was added')
    assert.strictEqual(await fs.readFile(dupSrc, 'utf8'), 'new-bytes', 'player original untouched')
    assert.deepStrictEqual(await fs.readFile(newSrc), jar, 'player original untouched')
})

test('a duplicate shaderpack is reported as skipped with its reason', async (t) => {
    const { srcDir, shadersDir } = await staging(t)
    await fs.ensureDir(shadersDir)
    await fs.writeFile(path.join(shadersDir, 'CoolShaders.zip'), 'existing-pack')
    const src = path.join(srcDir, 'CoolShaders.zip')
    await fs.writeFile(src, 'new-pack')

    const res = await addFiles('shader', ['CoolShaders.zip'], [src])

    assert.strictEqual(res.ok, true)
    assert.deepStrictEqual(res.added, [])
    assert.strictEqual(res.skipped.length, 1)
    assert.strictEqual(res.skipped[0].name, 'CoolShaders.zip')
    assert.match(res.skipped[0].reason, /already exists/)
    assert.strictEqual(await fs.readFile(path.join(shadersDir, 'CoolShaders.zip'), 'utf8'), 'existing-pack', 'existing pack not overwritten')
    assert.strictEqual(await fs.readFile(src, 'utf8'), 'new-pack', 'player original untouched')
})

test('a clean add reports added files and no skipped files', async (t) => {
    const { srcDir, modsDir } = await staging(t)
    const src = path.join(srcDir, 'clean.jar')
    const jar = fabricJar()
    await fs.writeFile(src, jar)

    const res = await addFiles('mod', ['clean.jar'], [src])

    assert.strictEqual(res.ok, true)
    assert.deepStrictEqual(res.added, ['clean.jar'])
    assert.deepStrictEqual(res.skipped, [])
    assert.deepStrictEqual(await fs.readFile(path.join(modsDir, 'clean.jar')), jar)
    assert.deepStrictEqual(await fs.readFile(src), jar, 'player original untouched')
})

test('the MODS_ADD handler refuses a jar built for another Minecraft or loader and names why', async (t) => {
    const { srcDir, modsDir } = await staging(t)
    const oldSrc = path.join(srcDir, 'old.jar')
    const forgeSrc = path.join(srcDir, 'forge.jar')
    await fs.writeFile(oldSrc, fabricJar({ minecraft: '>=1.20.1 <1.21' }))
    await fs.writeFile(forgeSrc, require('../test-helpers/jars').forgeJar())

    const res = await addFiles('mod', ['old.jar', 'forge.jar'], [oldSrc, forgeSrc])

    assert.strictEqual(res.ok, true)
    assert.deepStrictEqual(res.added, [])
    assert.strictEqual(res.skipped.length, 2)
    assert.match(res.skipped.find(s => s.name === 'old.jar').reason, /Minecraft/)
    assert.match(res.skipped.find(s => s.name === 'forge.jar').reason, /Fabric/)
    assert.ok(!await fs.pathExists(path.join(modsDir, 'old.jar')), 'incompatible jar never lands in the mods folder')
    assert.ok(!await fs.pathExists(path.join(modsDir, 'forge.jar')), 'wrong-loader jar never lands in the mods folder')
    assert.ok(await fs.pathExists(oldSrc), 'player original is untouched')
})

/* The settings page half: addDroppedFiles must show the player each
 * skipped file. settings.js is a bare renderer script (no exports), so
 * the function is extracted and run in a vm with stubbed bridge/DOM
 * globals, using the real language strings. */
const vm = require('vm')
const LangLoader = require('../app/assets/js/langloader')

function loadAddDroppedFiles(modsAddResult){
    const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8').replace(/\r\n/g, '\n')
    const start = src.indexOf('async function addDroppedFiles')
    assert.notStrictEqual(start, -1, 'addDroppedFiles not found in settings.js')
    const end = src.indexOf('\n}\n', start)
    assert.notStrictEqual(end, -1, 'addDroppedFiles end not found in settings.js')
    const fnSrc = src.slice(start, end + 3)

    const overlay = { shown: [], toggled: [] }
    const ctx = {
        Imperium: {
            pathForFile: (file) => file.path,
            modsAdd: async () => modsAddResult
        },
        ConfigManager: { getSelectedServer: () => 'Romanica' },
        Lang: { queryJS: (k) => LangLoader.queryJS(k) },
        msftLoginLogger: { error: () => {} },
        isOverlayVisible: () => false,
        setOverlayContent: (title, desc, button) => overlay.shown.push({ title, desc, button }),
        setOverlayHandler: () => {},
        toggleOverlay: (state) => overlay.toggled.push(state),
        console
    }
    vm.createContext(ctx)
    vm.runInContext(fnSrc, ctx)
    return { addDroppedFiles: ctx.addDroppedFiles, overlay }
}

test('settings page shows each skipped file name and reason when the handler reports skips', async () => {
    const { addDroppedFiles, overlay } = loadAddDroppedFiles({
        ok: true,
        added: ['other.jar'],
        skipped: [{ name: 'example.jar', reason: 'A file with this name already exists.' }]
    })

    await addDroppedFiles([{ name: 'example.jar', path: 'C:\\downloads\\example.jar' }, { name: 'other.jar', path: 'C:\\downloads\\other.jar' }], 'mod')

    assert.strictEqual(overlay.shown.length, 1, 'player is shown an overlay for the skipped file')
    assert.match(overlay.shown[0].title, /Some Files Couldn't Be Added/)
    assert.ok(overlay.shown[0].desc.includes('example.jar'), 'overlay names the skipped file')
    assert.ok(overlay.shown[0].desc.includes('already exists'), 'overlay gives the plain reason')
    assert.deepStrictEqual(overlay.toggled, [true])
})

test('settings page shows nothing when every dropped file was added', async () => {
    const { addDroppedFiles, overlay } = loadAddDroppedFiles({ ok: true, added: ['clean.jar'], skipped: [] })

    await addDroppedFiles([{ name: 'clean.jar', path: 'C:\\downloads\\clean.jar' }], 'shader')

    assert.deepStrictEqual(overlay.shown, [])
    assert.deepStrictEqual(overlay.toggled, [])
})

test('adding and disabling a mod affect only that profile, leaving the other profile alone', async (t) => {
    const { srcDir, modsDir } = await staging(t)
    const otherModsDir = path.join(ConfigManager.getInstanceDirectory(), 'OtherServer', 'mods')
    await fs.ensureDir(otherModsDir)
    const otherJar = fabricJar({ id: 'other', name: 'Other Mod', version: '1.0.0' })
    await fs.writeFile(path.join(otherModsDir, 'other.jar'), otherJar)
    const src = path.join(srcDir, 'added.jar')
    await fs.writeFile(src, fabricJar({ id: 'added', name: 'Added Mod', version: '1.0.0' }))

    const add = await addFiles('mod', ['added.jar'], [src])
    assert.strictEqual(add.ok, true)
    assert.deepStrictEqual(add.added, ['added.jar'])
    assert.ok(await fs.pathExists(path.join(modsDir, 'added.jar')), 'added to the selected profile')
    assert.ok(!await fs.pathExists(path.join(otherModsDir, 'added.jar')), 'other profile untouched')

    const toggle = await handlers.IMPERIUM_MODS_TOGGLE(null, 'Romanica', 'added.jar', false)
    assert.strictEqual(toggle.ok, true)
    assert.ok(await fs.pathExists(path.join(modsDir, 'added.jar.disabled')), 'disabled in the selected profile')
    assert.deepStrictEqual(await fs.readFile(path.join(otherModsDir, 'other.jar')), otherJar, 'other profile file untouched')

    const otherScan = await handlers.IMPERIUM_MODS_SCAN(null, 'OtherServer')
    assert.deepStrictEqual(otherScan.mods.map(m => m.fullName), ['other.jar'], 'other profile scans its own folder only')
})

test('a Forge profile refuses a Forge jar for another Minecraft version through MODS_ADD', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-dropin-add-forge-'))
    t.after(() => fs.remove(root))
    const { forgeJar } = require('../test-helpers/jars')
    const oldSrc = path.join(root, 'old.jar')
    const goodSrc = path.join(root, 'good.jar')
    await fs.writeFile(oldSrc, forgeJar({ loader: 'forge', minecraftRange: '[1.20.1]' }))
    await fs.writeFile(goodSrc, forgeJar({ loader: 'forge', minecraftRange: '[26.3,27)' }))

    const res = await handlers.IMPERIUM_MODS_ADD(null, 'ForgeServer', 'mod', ['old.jar', 'good.jar'], [oldSrc, goodSrc])

    assert.strictEqual(res.ok, true)
    assert.deepStrictEqual(res.added, ['good.jar'])
    assert.strictEqual(res.skipped.length, 1)
    assert.match(res.skipped[0].reason, /\[1\.20\.1\]/)
    assert.match(res.skipped[0].reason, /26\.3/)
    const forgeModsDir = path.join(ConfigManager.getInstanceDirectory(), 'ForgeServer', 'mods')
    assert.ok(await fs.pathExists(path.join(forgeModsDir, 'good.jar')))
    assert.ok(!await fs.pathExists(path.join(forgeModsDir, 'old.jar')))
})
