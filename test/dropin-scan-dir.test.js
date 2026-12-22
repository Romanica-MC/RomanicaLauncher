const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { stubModule } = require('../test-helpers/stubs')
stubModule('electron', { shell: {} })

const DropinModUtil = require('../app/assets/js/dropinmodutil')

test('scanForDropinMods omits a directory named fake.jar', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-scan-'))
    t.after(() => fs.remove(root))
    const modsDir = path.join(root, 'mods')
    await fs.ensureDir(modsDir)
    await fs.ensureDir(path.join(modsDir, 'fake.jar'))
    await fs.writeFile(path.join(modsDir, 'real.jar'), 'x')

    const mods = DropinModUtil.scanForDropinMods(modsDir, '1.20.1')
    const names = mods.map(m => m.fullName)
    assert.ok(!names.includes('fake.jar'), 'directory should be omitted')
    assert.ok(names.includes('real.jar'), 'regular file should be reported')
})

test('scanForDropinMods omits a directory named fake.zip', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-scan-'))
    t.after(() => fs.remove(root))
    const modsDir = path.join(root, 'mods')
    await fs.ensureDir(modsDir)
    await fs.ensureDir(path.join(modsDir, 'fake.zip'))
    await fs.writeFile(path.join(modsDir, 'real.zip'), 'x')

    const mods = DropinModUtil.scanForDropinMods(modsDir, '1.20.1')
    const names = mods.map(m => m.fullName)
    assert.ok(!names.includes('fake.zip'), 'directory should be omitted')
    assert.ok(names.includes('real.zip'), 'regular file should be reported')
})

test('scanForDropinMods handles version subdirectory entries', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-scan-'))
    t.after(() => fs.remove(root))
    const modsDir = path.join(root, 'mods')
    const versionDir = path.join(modsDir, '1.20.1')
    await fs.ensureDir(versionDir)
    await fs.ensureDir(path.join(versionDir, 'fake.jar'))
    await fs.writeFile(path.join(versionDir, 'real.jar'), 'x')

    const mods = DropinModUtil.scanForDropinMods(modsDir, '1.20.1')
    const names = mods.map(m => m.fullName)
    assert.ok(!names.includes(path.join('1.20.1', 'fake.jar')), 'directory should be omitted')
    assert.ok(names.includes(path.join('1.20.1', 'real.jar')), 'regular file should be reported')
})

test('scanForShaderpacks omits a directory named fake.zip', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-scan-'))
    t.after(() => fs.remove(root))
    const instanceDir = root
    const shaderDir = path.join(instanceDir, 'shaderpacks')
    await fs.ensureDir(shaderDir)
    await fs.ensureDir(path.join(shaderDir, 'fake.zip'))
    await fs.writeFile(path.join(shaderDir, 'real.zip'), 'x')

    const packs = DropinModUtil.scanForShaderpacks(instanceDir)
    const names = packs.map(p => p.fullName)
    assert.ok(!names.includes('fake.zip'), 'directory should be omitted')
    assert.ok(names.includes('real.zip'), 'regular file should be reported')
})
