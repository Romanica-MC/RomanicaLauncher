const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { stubModule } = require('../test-helpers/stubs')
stubModule('electron', { shell: {} })

const DropinModUtil = require('../app/assets/js/dropinmodutil')
const { fabricJar } = require('../test-helpers/jars')

async function modsDir(t){
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-dropin-'))
    t.after(() => fs.remove(root))
    const dir = path.join(root, 'mods')
    await fs.ensureDir(dir)
    return dir
}

test('enabling an already-enabled mod is rejected and never renames the mods folder', async (t) => {
    const dir = await modsDir(t)
    await fs.writeFile(path.join(dir, 'example.jar'), 'jar')

    await assert.rejects(DropinModUtil.toggleDropinMod(dir, 'example.jar', true))

    assert.ok(await fs.pathExists(dir), 'mods folder still exists')
    assert.ok(!await fs.pathExists(dir + '.disabled'), 'mods folder was not renamed')
    assert.ok(await fs.pathExists(path.join(dir, 'example.jar')))
})

test('enabling only strips a trailing .disabled, never one mid-name', async (t) => {
    const dir = await modsDir(t)
    await fs.writeFile(path.join(dir, 'tweaks.disabled-fix.jar'), 'jar')

    await assert.rejects(DropinModUtil.toggleDropinMod(dir, 'tweaks.disabled-fix.jar', true))
    assert.deepStrictEqual(await fs.readdir(dir), ['tweaks.disabled-fix.jar'], 'the mod keeps its name')
})

test('disabling an already-disabled mod is rejected', async (t) => {
    const dir = await modsDir(t)
    await fs.writeFile(path.join(dir, 'example.jar.disabled'), 'jar')

    await assert.rejects(DropinModUtil.toggleDropinMod(dir, 'example.jar.disabled', false))
    assert.ok(await fs.pathExists(path.join(dir, 'example.jar.disabled')))
    assert.ok(!await fs.pathExists(path.join(dir, 'example.jar.disabled.disabled')))
})

async function staging(t){
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-dropin-'))
    t.after(() => fs.remove(root))
    const srcDir = path.join(root, 'downloads')
    const instanceDir = path.join(root, 'instance')
    await fs.ensureDir(srcDir)
    await fs.ensureDir(instanceDir)
    return { srcDir, instanceDir, modsDir: path.join(instanceDir, 'mods') }
}

test('addDropinMods copies a mod and leaves the original in place', async (t) => {
    const { srcDir, modsDir: dir } = await staging(t)
    const src = path.join(srcDir, 'example.jar')
    const jar = fabricJar()
    await fs.writeFile(src, jar)

    const result = DropinModUtil.addDropinMods([src], ['example.jar'], dir)

    assert.deepStrictEqual(await fs.readFile(src), jar, 'original file still exists with its content')
    assert.deepStrictEqual(await fs.readFile(path.join(dir, 'example.jar')), jar, 'copy landed in the mods folder')
    assert.deepStrictEqual(result.added.map(a => a.name), ['example.jar'])
    assert.deepStrictEqual(result.skipped, [])
})

test('addShaderpacks copies a shaderpack and leaves the original in place', async (t) => {
    const { srcDir, instanceDir } = await staging(t)
    const src = path.join(srcDir, 'CoolShaders.zip')
    await fs.writeFile(src, 'pack-bytes')

    const result = DropinModUtil.addShaderpacks([src], ['CoolShaders.zip'], instanceDir)

    assert.strictEqual(await fs.readFile(src, 'utf8'), 'pack-bytes', 'original file still exists with its content')
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'shaderpacks', 'CoolShaders.zip'), 'utf8'), 'pack-bytes', 'copy landed in the shaderpacks folder')
    assert.deepStrictEqual(result.added.map(a => a.name), ['CoolShaders.zip'])
    assert.deepStrictEqual(result.skipped, [])
})

test('a name that already exists is skipped, never overwritten, and does not abort the batch', async (t) => {
    const { srcDir, modsDir: dir } = await staging(t)
    await fs.ensureDir(dir)
    await fs.writeFile(path.join(dir, 'example.jar'), 'existing-bytes')
    const dupSrc = path.join(srcDir, 'example.jar')
    const newSrc = path.join(srcDir, 'other.jar')
    const jar = fabricJar()
    await fs.writeFile(dupSrc, 'new-bytes')
    await fs.writeFile(newSrc, jar)

    const result = DropinModUtil.addDropinMods([dupSrc, newSrc], ['example.jar', 'other.jar'], dir)

    assert.strictEqual(await fs.readFile(path.join(dir, 'example.jar'), 'utf8'), 'existing-bytes', 'existing file was not overwritten')
    assert.strictEqual(await fs.readFile(dupSrc, 'utf8'), 'new-bytes', 'skipped original still exists')
    assert.deepStrictEqual(await fs.readFile(path.join(dir, 'other.jar')), jar, 'later files in the batch were still added')
    assert.deepStrictEqual(await fs.readFile(newSrc), jar, 'added original still exists')
    assert.deepStrictEqual(result.added.map(a => a.name), ['other.jar'])
    assert.strictEqual(result.skipped.length, 1)
    assert.strictEqual(result.skipped[0].name, 'example.jar')
    assert.match(result.skipped[0].reason, /already exists/)
})

test('an unsupported extension and a missing source are skipped per-file without aborting the batch', async (t) => {
    const { srcDir, modsDir: dir } = await staging(t)
    const txtSrc = path.join(srcDir, 'notes.txt')
    await fs.writeFile(txtSrc, 'text')
    const missingSrc = path.join(srcDir, 'gone.jar')
    const okSrc = path.join(srcDir, 'ok.jar')
    const jar = fabricJar()
    await fs.writeFile(okSrc, jar)

    const result = DropinModUtil.addDropinMods(
        [txtSrc, missingSrc, okSrc],
        ['notes.txt', 'gone.jar', 'ok.jar'],
        dir
    )

    assert.deepStrictEqual(await fs.readFile(path.join(dir, 'ok.jar')), jar, 'valid file after the failures was still added')
    assert.deepStrictEqual(await fs.readFile(okSrc), jar, 'added original still exists')
    assert.ok(!await fs.pathExists(path.join(dir, 'notes.txt')), 'unsupported extension was not copied')
    assert.deepStrictEqual(result.added.map(a => a.name), ['ok.jar'])
    assert.deepStrictEqual(result.skipped.map(s => s.name), ['notes.txt', 'gone.jar'])
    assert.ok(result.skipped.every(s => typeof s.reason === 'string' && s.reason.length > 0), 'every skipped file carries a reason')
})

test('disabling when the .disabled sibling already exists is rejected and both files survive byte-identical', async (t) => {
    const dir = await modsDir(t)
    await fs.writeFile(path.join(dir, 'example.jar'), 'enabled-bytes')
    await fs.writeFile(path.join(dir, 'example.jar.disabled'), 'disabled-bytes')

    await assert.rejects(DropinModUtil.toggleDropinMod(dir, 'example.jar', false))

    assert.strictEqual(await fs.readFile(path.join(dir, 'example.jar'), 'utf8'), 'enabled-bytes', 'enabled sibling was not overwritten or moved')
    assert.strictEqual(await fs.readFile(path.join(dir, 'example.jar.disabled'), 'utf8'), 'disabled-bytes', 'disabled sibling was not overwritten')
})

test('enabling when the enabled sibling already exists is rejected and both files survive byte-identical', async (t) => {
    const dir = await modsDir(t)
    await fs.writeFile(path.join(dir, 'example.jar'), 'enabled-bytes')
    await fs.writeFile(path.join(dir, 'example.jar.disabled'), 'disabled-bytes')

    await assert.rejects(DropinModUtil.toggleDropinMod(dir, 'example.jar.disabled', true))

    assert.strictEqual(await fs.readFile(path.join(dir, 'example.jar'), 'utf8'), 'enabled-bytes', 'enabled sibling was not overwritten')
    assert.strictEqual(await fs.readFile(path.join(dir, 'example.jar.disabled'), 'utf8'), 'disabled-bytes', 'disabled sibling was not overwritten or moved')
})

test('a directory named fake.jar is skipped per-file, not copied as a mod, and does not abort the batch', async (t) => {
    const { srcDir, modsDir: dir } = await staging(t)
    const fakeJarDir = path.join(srcDir, 'fake.jar')
    await fs.ensureDir(fakeJarDir)
    await fs.writeFile(path.join(fakeJarDir, 'nested.txt'), 'nested')
    const okSrc = path.join(srcDir, 'ok.jar')
    const jar = fabricJar()
    await fs.writeFile(okSrc, jar)

    const result = DropinModUtil.addDropinMods([fakeJarDir, okSrc], ['fake.jar', 'ok.jar'], dir)

    assert.ok(!await fs.pathExists(path.join(dir, 'fake.jar')), 'directory was not copied into the mods folder')
    assert.deepStrictEqual(await fs.readFile(path.join(dir, 'ok.jar')), jar, 'later files in the batch were still added')
    assert.deepStrictEqual(result.added.map(a => a.name), ['ok.jar'])
    assert.strictEqual(result.skipped.length, 1)
    assert.strictEqual(result.skipped[0].name, 'fake.jar')
    assert.match(result.skipped[0].reason, /not a file|directory/i)
})

test('a directory named fake.zip is skipped per-file for shaderpacks and does not abort the batch', async (t) => {
    const { srcDir, instanceDir } = await staging(t)
    const fakeZipDir = path.join(srcDir, 'fake.zip')
    await fs.ensureDir(fakeZipDir)
    await fs.writeFile(path.join(fakeZipDir, 'nested.txt'), 'nested')
    const okSrc = path.join(srcDir, 'ok.zip')
    await fs.writeFile(okSrc, 'pack-bytes')

    const result = DropinModUtil.addShaderpacks([fakeZipDir, okSrc], ['fake.zip', 'ok.zip'], instanceDir)

    assert.ok(!await fs.pathExists(path.join(instanceDir, 'shaderpacks', 'fake.zip')), 'directory was not copied into the shaderpacks folder')
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'shaderpacks', 'ok.zip'), 'utf8'), 'pack-bytes', 'later files in the batch were still added')
    assert.deepStrictEqual(result.added.map(a => a.name), ['ok.zip'])
    assert.strictEqual(result.skipped.length, 1)
    assert.strictEqual(result.skipped[0].name, 'fake.zip')
    assert.match(result.skipped[0].reason, /not a file|directory/i)
})

test('toggling still works both ways', async (t) => {
    const dir = await modsDir(t)
    await fs.writeFile(path.join(dir, 'example.jar'), 'jar')

    await DropinModUtil.toggleDropinMod(dir, 'example.jar', false)
    assert.ok(await fs.pathExists(path.join(dir, 'example.jar.disabled')))

    await DropinModUtil.toggleDropinMod(dir, 'example.jar.disabled', true)
    assert.ok(await fs.pathExists(path.join(dir, 'example.jar')))
})

async function instanceDir(t){
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-instance-'))
    t.after(() => fs.remove(root))
    return root
}

test('choosing a shaderpack lands in the iris.properties Iris reads, preserving other keys', async (t) => {
    const dir = await instanceDir(t)
    await fs.ensureDir(path.join(dir, 'config'))
    await fs.writeFile(path.join(dir, 'config', 'iris.properties'), 'enableShaders=true\nshaderPack=old.zip\nmaxShadowPasses=2\n')

    DropinModUtil.setEnabledShaderpack(dir, 'mine.zip')

    const text = await fs.readFile(path.join(dir, 'config', 'iris.properties'), 'utf-8')
    assert.match(text, /^shaderPack=mine\.zip$/m)
    assert.match(text, /^enableShaders=true$/m)
    assert.match(text, /^maxShadowPasses=2$/m, 'unrelated iris.properties keys survive')
    assert.ok(!await fs.pathExists(path.join(dir, 'optionsshaders.txt')), 'OptiFine file must not be written')
    assert.strictEqual(DropinModUtil.getEnabledShaderpack(dir), 'mine.zip')
})

test('choosing a pack with no iris.properties yet creates it under config/', async (t) => {
    const dir = await instanceDir(t)

    DropinModUtil.setEnabledShaderpack(dir, 'fresh.zip')

    const text = await fs.readFile(path.join(dir, 'config', 'iris.properties'), 'utf-8')
    assert.match(text, /^shaderPack=fresh\.zip$/m)
    assert.match(text, /^enableShaders=true$/m)
    assert.strictEqual(DropinModUtil.getEnabledShaderpack(dir), 'fresh.zip')
})

test('OFF disables shaders in iris.properties without deleting player packs or the chosen pack name', async (t) => {
    const dir = await instanceDir(t)
    await fs.ensureDir(path.join(dir, 'shaderpacks'))
    await fs.writeFile(path.join(dir, 'shaderpacks', 'mine.zip'), 'pack')
    await fs.ensureDir(path.join(dir, 'config'))
    await fs.writeFile(path.join(dir, 'config', 'iris.properties'), 'enableShaders=true\nshaderPack=mine.zip\nmaxShadowPasses=4\n')

    DropinModUtil.setEnabledShaderpack(dir, 'OFF')

    const text = await fs.readFile(path.join(dir, 'config', 'iris.properties'), 'utf-8')
    assert.match(text, /^enableShaders=false$/m)
    assert.match(text, /^shaderPack=mine\.zip$/m, 'the chosen pack name is kept for re-enabling')
    assert.match(text, /^maxShadowPasses=4$/m)
    assert.strictEqual(DropinModUtil.getEnabledShaderpack(dir), 'OFF')
    assert.ok(await fs.pathExists(path.join(dir, 'shaderpacks', 'mine.zip')), 'player shaderpack files are never deleted')
})

test('a failed write leaves iris.properties byte-identical and no .tmp behind', async (t) => {
    const dir = await instanceDir(t)
    await fs.ensureDir(path.join(dir, 'config'))
    const cfg = path.join(dir, 'config', 'iris.properties')
    const original = 'enableShaders=true\nshaderPack=old.zip\nmaxShadowPasses=2\n'
    await fs.writeFile(cfg, original)
    const before = await fs.readFile(cfg)

    const realWrite = fs.writeFileSync
    fs.writeFileSync = function(file, data, ...rest){
        realWrite.call(fs, file, String(data).slice(0, Math.floor(String(data).length / 2)), ...rest)
        throw new Error('simulated write failure')
    }
    t.after(() => { fs.writeFileSync = realWrite })

    assert.throws(() => DropinModUtil.setEnabledShaderpack(dir, 'mine.zip'))
    fs.writeFileSync = realWrite

    const after = await fs.readFile(cfg)
    assert.strictEqual(after.toString(), before.toString(), 'iris.properties must not be truncated by a failed write')
    assert.ok(!await fs.pathExists(cfg + '.tmp'), 'no .tmp file is left behind')
})

test('getEnabledShaderpack defaults to OFF when no iris.properties exists', async (t) => {
    const dir = await instanceDir(t)
    assert.strictEqual(DropinModUtil.getEnabledShaderpack(dir), 'OFF')
})

function fakeModule(versionlessId, required, subModules = []){
    return {
        versionlessId,
        required,
        subModules
    }
}

test('shader loader active only when a loader mod is actually enabled', () => {
    const irisOffByDefault = [fakeModule('com.modrinth:iris', { value: false, def: false })]
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(irisOffByDefault, {}), false)
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(irisOffByDefault, { 'com.modrinth:iris': false }), false)
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(irisOffByDefault, { 'com.modrinth:iris': true }), true)
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(irisOffByDefault, { 'com.modrinth:iris': { value: true, mods: {} } }), true)
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(irisOffByDefault, { 'com.modrinth:iris': { value: false, mods: {} } }), false)
})

test('renderer and distro agree on the shader loader id, and OptiFine file is gone from the writer', async () => {
    const settingsJs = await fs.readFile(path.join(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf-8')
    for(const id of DropinModUtil.SHADER_LOADER_IDS){
        assert.ok(settingsJs.includes(`'${id}'`), `settings.js must reference the loader id ${id}`)
    }
    assert.ok(settingsJs.includes('settingsShadersContainer'), 'settings.js must show/hide the shaderpacks section')
    assert.ok(!settingsJs.includes('optionsshaders'), 'settings.js must not use the OptiFine config file')

    const utilSrc = await fs.readFile(path.join(__dirname, '..', 'app', 'assets', 'js', 'dropinmodutil.js'), 'utf-8')
    assert.ok(!utilSrc.includes('optionsshaders.txt'), 'dropinmodutil must not write optionsshaders.txt')
    assert.ok(utilSrc.includes('iris.properties'), 'dropinmodutil must write the file Iris reads')

    const distro = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'distribution', 'distribution.json'), 'utf-8'))
    const modIds = distro.servers[0].modules.map(m => m.id)
    for(const id of DropinModUtil.SHADER_LOADER_IDS){
        assert.ok(modIds.some(m => m.startsWith(`${id}:`)), `distro must ship the loader ${id}`)
    }
})

test('a required shader loader is active regardless of toggle state; nested loaders count', () => {
    const required = [fakeModule('com.modrinth:iris', { value: true, def: true })]
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(required, {}), true)

    const nested = [fakeModule('com.modrinth:sodium', { value: false, def: false }, [
        fakeModule('com.modrinth:iris', { value: false, def: false })
    ])]
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(nested, { 'com.modrinth:sodium': { value: true, mods: { 'com.modrinth:iris': true } } }), true)
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(nested, {}), false)
    assert.strictEqual(DropinModUtil.isShaderLoaderActive([], {}), false)
    assert.strictEqual(DropinModUtil.isShaderLoaderActive(null, null), false)
})
