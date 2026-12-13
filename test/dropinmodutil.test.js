const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { stubModule } = require('./helpers/stubs')
stubModule('electron', { shell: {} })

const DropinModUtil = require('../app/assets/js/dropinmodutil')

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
