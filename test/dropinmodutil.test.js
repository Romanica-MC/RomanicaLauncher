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
    await fs.writeFile(src, 'jar-bytes')

    const result = DropinModUtil.addDropinMods([src], ['example.jar'], dir)

    assert.strictEqual(await fs.readFile(src, 'utf8'), 'jar-bytes', 'original file still exists with its content')
    assert.strictEqual(await fs.readFile(path.join(dir, 'example.jar'), 'utf8'), 'jar-bytes', 'copy landed in the mods folder')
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
    await fs.writeFile(dupSrc, 'new-bytes')
    await fs.writeFile(newSrc, 'other-bytes')

    const result = DropinModUtil.addDropinMods([dupSrc, newSrc], ['example.jar', 'other.jar'], dir)

    assert.strictEqual(await fs.readFile(path.join(dir, 'example.jar'), 'utf8'), 'existing-bytes', 'existing file was not overwritten')
    assert.strictEqual(await fs.readFile(dupSrc, 'utf8'), 'new-bytes', 'skipped original still exists')
    assert.strictEqual(await fs.readFile(path.join(dir, 'other.jar'), 'utf8'), 'other-bytes', 'later files in the batch were still added')
    assert.strictEqual(await fs.readFile(newSrc, 'utf8'), 'other-bytes', 'added original still exists')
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
    await fs.writeFile(okSrc, 'jar-bytes')

    const result = DropinModUtil.addDropinMods(
        [txtSrc, missingSrc, okSrc],
        ['notes.txt', 'gone.jar', 'ok.jar'],
        dir
    )

    assert.strictEqual(await fs.readFile(path.join(dir, 'ok.jar'), 'utf8'), 'jar-bytes', 'valid file after the failures was still added')
    assert.strictEqual(await fs.readFile(okSrc, 'utf8'), 'jar-bytes', 'added original still exists')
    assert.ok(!await fs.pathExists(path.join(dir, 'notes.txt')), 'unsupported extension was not copied')
    assert.deepStrictEqual(result.added.map(a => a.name), ['ok.jar'])
    assert.deepStrictEqual(result.skipped.map(s => s.name), ['notes.txt', 'gone.jar'])
    assert.ok(result.skipped.every(s => typeof s.reason === 'string' && s.reason.length > 0), 'every skipped file carries a reason')
})

test('toggling still works both ways', async (t) => {
    const dir = await modsDir(t)
    await fs.writeFile(path.join(dir, 'example.jar'), 'jar')

    await DropinModUtil.toggleDropinMod(dir, 'example.jar', false)
    assert.ok(await fs.pathExists(path.join(dir, 'example.jar.disabled')))

    await DropinModUtil.toggleDropinMod(dir, 'example.jar.disabled', true)
    assert.ok(await fs.pathExists(path.join(dir, 'example.jar')))
})
