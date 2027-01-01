const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { stubModule } = require('../test-helpers/stubs')
stubModule('electron', { shell: {} })

const ModJar      = require('../app/assets/js/modjar')
const DropinModUtil = require('../app/assets/js/dropinmodutil')
const { fabricJar, forgeJar, emptyJar } = require('../test-helpers/jars')

async function tempJar(t, name, buffer){
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-modjar-'))
    t.after(() => fs.remove(dir))
    const file = path.join(dir, name)
    await fs.writeFile(file, buffer)
    return { dir, file }
}

test('readJarMetadata reads name, version and game range from fabric.mod.json', async (t) => {
    const { file } = await tempJar(t, 'example.jar', fabricJar({
        id: 'sodium', name: 'Sodium', version: '0.9.4+mc26.3', minecraft: '>=26.3'
    }))

    const meta = ModJar.readJarMetadata(file)

    assert.strictEqual(meta.ok, true)
    assert.strictEqual(meta.loader, 'fabric')
    assert.strictEqual(meta.id, 'sodium')
    assert.strictEqual(meta.name, 'Sodium')
    assert.strictEqual(meta.version, '0.9.4+mc26.3')
    assert.strictEqual(meta.minecraft, '>=26.3')
})

test('a compatible Fabric jar is accepted for a Fabric 26.3 profile', async (t) => {
    const { file } = await tempJar(t, 'good.jar', fabricJar({ minecraft: '>=26.3' }))

    const verdict = ModJar.checkJarCompatibility(file, { loader: 'fabric', minecraftVersion: '26.3' })

    assert.strictEqual(verdict.ok, true)
    assert.strictEqual(verdict.meta.name, 'Example Mod')
})

test('a Fabric jar for another Minecraft version is refused with a reason naming both versions', async (t) => {
    const { file } = await tempJar(t, 'old.jar', fabricJar({ minecraft: '>=1.20.1 <1.21' }))

    const verdict = ModJar.checkJarCompatibility(file, { loader: 'fabric', minecraftVersion: '26.3' })

    assert.strictEqual(verdict.ok, false)
    assert.match(verdict.reason, />=1\.20\.1 <1\.21/)
    assert.match(verdict.reason, /26\.3/)
})

test('a Fabric jar without a minecraft dependency is accepted', async (t) => {
    const { file } = await tempJar(t, 'any.jar', fabricJar({ minecraft: null }))

    const verdict = ModJar.checkJarCompatibility(file, { loader: 'fabric', minecraftVersion: '26.3' })

    assert.strictEqual(verdict.ok, true)
})

test('a Forge or NeoForge jar is refused because the profile uses Fabric', async (t) => {
    const forge = await tempJar(t, 'forge.jar', forgeJar({ loader: 'forge' }))
    const neo = await tempJar(t, 'neo.jar', forgeJar({ loader: 'neoforge' }))

    const forgeVerdict = ModJar.checkJarCompatibility(forge.file, { loader: 'fabric', minecraftVersion: '26.3' })
    const neoVerdict = ModJar.checkJarCompatibility(neo.file, { loader: 'fabric', minecraftVersion: '26.3' })

    assert.strictEqual(forgeVerdict.ok, false)
    assert.match(forgeVerdict.reason, /Forge/)
    assert.match(forgeVerdict.reason, /Fabric/)
    assert.strictEqual(neoVerdict.ok, false)
    assert.match(neoVerdict.reason, /NeoForge/)
})

test('a jar without mod metadata or not a zip at all is refused with a readable reason', async (t) => {
    const empty = await tempJar(t, 'empty.jar', emptyJar())
    const notZip = await tempJar(t, 'broken.jar', Buffer.from('jar-bytes'))

    const emptyVerdict = ModJar.checkJarCompatibility(empty.file, { loader: 'fabric', minecraftVersion: '26.3' })
    const brokenVerdict = ModJar.checkJarCompatibility(notZip.file, { loader: 'fabric', minecraftVersion: '26.3' })

    assert.strictEqual(emptyVerdict.ok, false)
    assert.match(emptyVerdict.reason, /metadata/)
    assert.strictEqual(brokenVerdict.ok, false)
    assert.match(brokenVerdict.reason, /not a readable jar/)
})

test('satisfiesVersion handles ranges, arrays and wildcards', () => {
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '>=26.3'), true)
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '>=1.20.1 <1.21'), false)
    assert.strictEqual(ModJar.satisfiesVersion('26.3', ['>=1.20', '>=26.3']), true)
    assert.strictEqual(ModJar.satisfiesVersion('26.3.1', '26.3.x'), true)
    assert.strictEqual(ModJar.satisfiesVersion('1.20.1', '~1.20'), true)
    assert.strictEqual(ModJar.satisfiesVersion('1.21', '~1.20'), false)
})

test('addDropinMods refuses an incompatible jar and copies only the compatible one', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-modjar-add-'))
    t.after(() => fs.remove(root))
    const srcDir = path.join(root, 'uploads')
    const modsDir = path.join(root, 'mods')
    await fs.ensureDir(srcDir)

    const goodBuf = fabricJar({ id: 'good', version: '2.0.0', minecraft: '>=26.3' })
    const badBuf = fabricJar({ id: 'old', version: '1.0.0', minecraft: '>=1.20.1 <1.21' })
    const goodSrc = path.join(srcDir, 'good.jar')
    const badSrc = path.join(srcDir, 'old.jar')
    await fs.writeFile(goodSrc, goodBuf)
    await fs.writeFile(badSrc, badBuf)

    const result = DropinModUtil.addDropinMods(
        [badSrc, goodSrc],
        ['old.jar', 'good.jar'],
        modsDir,
        { loader: 'fabric', minecraftVersion: '26.3' }
    )

    assert.deepStrictEqual(result.added.map(a => a.name), ['good.jar'])
    assert.strictEqual(result.skipped.length, 1)
    assert.strictEqual(result.skipped[0].name, 'old.jar')
    assert.match(result.skipped[0].reason, /Incompatible mod/)
    assert.match(result.skipped[0].reason, /Minecraft/)
    assert.ok(await fs.pathExists(path.join(modsDir, 'good.jar')))
    assert.ok(!await fs.pathExists(path.join(modsDir, 'old.jar')), 'incompatible jar is never copied')
    assert.ok(await fs.pathExists(badSrc), 'player original is untouched')
})

test('scanForDropinMods reports mod name, version and file size', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-modjar-scan-'))
    t.after(() => fs.remove(root))
    const modsDir = path.join(root, 'mods')
    await fs.ensureDir(modsDir)
    const buf = fabricJar({ id: 'sodium', name: 'Sodium', version: '0.9.4+mc26.3' })
    await fs.writeFile(path.join(modsDir, 'sodium.jar'), buf)

    const mods = DropinModUtil.scanForDropinMods(modsDir, '26.3')
    const sodium = mods.find(m => m.fullName === 'sodium.jar')

    assert.ok(sodium, 'mod is listed')
    assert.strictEqual(sodium.modName, 'Sodium')
    assert.strictEqual(sodium.version, '0.9.4+mc26.3')
    assert.strictEqual(sodium.fileSize, buf.length)
})

test('satisfiesVersion understands Forge and NeoForge Maven-style game ranges', () => {
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '[26.3]'), true)
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '[1.20.1]'), false)
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '[26.3,27)'), true)
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '(,26.3)'), false)
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '[1.20,1.21),[26.3,27)'), true)
    assert.strictEqual(ModJar.satisfiesVersion('26.3', '[26.4,)'), false)
})

test('a Forge or NeoForge jar for another Minecraft version is refused with a reason naming both versions', async (t) => {
    const forge = await tempJar(t, 'forge-old.jar', forgeJar({ loader: 'forge', minecraftRange: '[1.20.1]' }))
    const neo = await tempJar(t, 'neo-old.jar', forgeJar({ loader: 'neoforge', minecraftRange: '[1.20.1,1.21)' }))
    const forgeGood = await tempJar(t, 'forge-good.jar', forgeJar({ loader: 'forge', minecraftRange: '[26.3,27)' }))

    const forgeVerdict = ModJar.checkJarCompatibility(forge.file, { loader: 'forge', minecraftVersion: '26.3' })
    const neoVerdict = ModJar.checkJarCompatibility(neo.file, { loader: 'neoforge', minecraftVersion: '26.3' })
    const goodVerdict = ModJar.checkJarCompatibility(forgeGood.file, { loader: 'forge', minecraftVersion: '26.3' })

    assert.strictEqual(forgeVerdict.ok, false)
    assert.match(forgeVerdict.reason, /\[1\.20\.1\]/)
    assert.match(forgeVerdict.reason, /26\.3/)
    assert.strictEqual(neoVerdict.ok, false)
    assert.match(neoVerdict.reason, /\[1\.20\.1,1\.21\)/)
    assert.strictEqual(goodVerdict.ok, true)
})
