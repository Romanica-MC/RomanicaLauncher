const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { stubModule } = require('../test-helpers/stubs')
// Shader writes go through dropinmodutil, which loads electron.
stubModule('electron', { shell: {} })

const OptionsPreset = require('../app/assets/js/optionspreset')

const PRESET_LINES = [
    'graphicsMode:0',
    'renderDistance:6',
    'simulationDistance:5',
    'particles:2',
    'entityShadows:false',
    'ao:false'
]

async function tempInstance(t){
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-preset-'))
    t.after(() => fs.remove(root))
    const instanceDir = path.join(root, 'instances', 'Romanica')
    await fs.ensureDir(instanceDir)
    return instanceDir
}

test('weak hardware takes bytes and is the inverse of the plan 6c strong bar', () => {
    const GiB = 1024 ** 3
    assert.strictEqual(OptionsPreset.isWeakHardware(8 * GiB, 4), true, '8 GB / 4 cores')
    assert.strictEqual(OptionsPreset.isWeakHardware(16 * GiB, 4), true, 'RAM alone is not enough')
    assert.strictEqual(OptionsPreset.isWeakHardware(8 * GiB, 8), true, 'RAM alone is not enough on 8 threads')
    assert.strictEqual(OptionsPreset.isWeakHardware(4 * GiB, 8), true, '4 GB / 8 threads')
    assert.strictEqual(OptionsPreset.isWeakHardware(16 * GiB, 6), false, 'the strong boundary')
    assert.strictEqual(OptionsPreset.isWeakHardware(32 * GiB, 12), false)
    assert.strictEqual(OptionsPreset.isWeakHardware(undefined, undefined), true, 'unknown counts as weak')
})

test('the merge rewrites only preset keys and keeps the file shape', () => {
    const original = 'graphicsMode:1\r\nrenderDistance:12\r\ncustomKey:keep\r\n'
    const merged = OptionsPreset.mergeOptions(original, OptionsPreset.LOW_END_OPTIONS)
    assert.strictEqual(merged,
        'graphicsMode:0\r\nrenderDistance:6\r\ncustomKey:keep\r\nsimulationDistance:5\r\nparticles:2\r\nentityShadows:false\r\nao:false\r\n',
        'existing keys keep their position, missing keys are appended, CRLF survives')

    const noTrailing = 'renderDistance:12\r\ncustomKey:keep'
    const mergedNoTrailing = OptionsPreset.mergeOptions(noTrailing, { renderDistance: '6', ao: 'false' })
    assert.strictEqual(mergedNoTrailing, 'renderDistance:6\r\ncustomKey:keep\r\nao:false',
        'a file without a trailing newline stays that way')

    const empty = OptionsPreset.mergeOptions('', { graphicsMode: '0' })
    assert.strictEqual(empty, 'graphicsMode:0\n', 'a new file ends with one newline')
    assert.strictEqual(OptionsPreset.mergeOptions(original, {}), original, 'no entries means no change')
})

test('a duplicated options key cannot keep its old last value', () => {
    // The game reads the last occurrence of a key, so a merge that only
    // rewrites the first duplicate silently leaves the old value in effect.
    const original = 'renderDistance:12\ncustomKey:keep\nrenderDistance:32\ncustomKey:also-keep\n'
    const merged = OptionsPreset.mergeOptions(original, { renderDistance: '6' })
    const lines = merged.split(/\r?\n/).filter(Boolean)
    const values = lines.filter(line => line.startsWith('renderDistance:'))
    assert.strictEqual(values[values.length - 1], 'renderDistance:6',
        'the last occurrence is what the game reads and must be the preset value')
    assert.deepStrictEqual(values.filter(line => line !== 'renderDistance:6'), [],
        'no stale duplicate of a managed key survives')
    assert.deepStrictEqual(lines.filter(line => line.startsWith('customKey:')),
        ['customKey:keep', 'customKey:also-keep'], 'unmanaged keys, duplicates included, are untouched')
})

test('first launch on a weak PC writes the preset once and disables shaders', async (t) => {
    const instanceDir = await tempInstance(t)
    const result = OptionsPreset.applyFirstLaunch(instanceDir, { weak: true })
    assert.deepStrictEqual(result, { wroteOptions: true, wroteShaders: true })

    const options = await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8')
    for(const line of PRESET_LINES){
        assert.match(options, new RegExp(`^${line}$`, 'm'), `missing ${line}`)
    }
    const iris = await fs.readFile(path.join(instanceDir, 'config', 'iris.properties'), 'utf-8')
    assert.match(iris, /^enableShaders=false$/m)

    const second = OptionsPreset.applyFirstLaunch(instanceDir, { weak: true })
    assert.deepStrictEqual(second, { wroteOptions: false, wroteShaders: false }, 'never rewritten')
})

test('shadersEnabled reads the Iris config the game reads', async (t) => {
    const instanceDir = await tempInstance(t)
    assert.strictEqual(OptionsPreset.shadersEnabled(instanceDir), false, 'no config means off')
    await fs.ensureDir(path.join(instanceDir, 'config'))
    const iris = path.join(instanceDir, 'config', 'iris.properties')
    await fs.writeFile(iris, 'enableShaders=true\nshaderPack=mine.zip\n')
    assert.strictEqual(OptionsPreset.shadersEnabled(instanceDir), true)
    await fs.writeFile(iris, 'enableShaders=false\nshaderPack=mine.zip\n')
    assert.strictEqual(OptionsPreset.shadersEnabled(instanceDir), false)
})

test('an unreadable Iris config counts as shaders off instead of throwing', async (t) => {
    const instanceDir = await tempInstance(t)
    await fs.ensureDir(path.join(instanceDir, 'config'))
    const iris = path.join(instanceDir, 'config', 'iris.properties')
    await fs.writeFile(iris, 'enableShaders=true\n')

    const realRead = fs.readFileSync
    fs.readFileSync = (target, ...args) => {
        if(String(target) === iris){
            throw new Error('EBUSY: resource busy or locked')
        }
        return realRead.call(fs, target, ...args)
    }
    try {
        assert.strictEqual(OptionsPreset.shadersEnabled(instanceDir), false,
            'the crash path degrades to off instead of throwing')
    } finally {
        fs.readFileSync = realRead
    }
})

test('first launch on strong hardware writes nothing', async (t) => {
    const instanceDir = await tempInstance(t)
    assert.deepStrictEqual(OptionsPreset.applyFirstLaunch(instanceDir, { weak: false }),
        { wroteOptions: false, wroteShaders: false })
    assert.strictEqual(await fs.pathExists(path.join(instanceDir, 'options.txt')), false)
    assert.strictEqual(await fs.pathExists(path.join(instanceDir, 'config', 'iris.properties')), false)
})

test('an existing options.txt and iris config are byte-identical after first launch', async (t) => {
    const instanceDir = await tempInstance(t)
    const original = 'graphicsMode:1\r\nrenderDistance:12\r\ncustomKey:keep'
    await fs.writeFile(path.join(instanceDir, 'options.txt'), original)
    await fs.ensureDir(path.join(instanceDir, 'config'))
    const originalIris = 'enableShaders=true\nshaderPack=mine.zip\n'
    await fs.writeFile(path.join(instanceDir, 'config', 'iris.properties'), originalIris)

    assert.deepStrictEqual(OptionsPreset.applyFirstLaunch(instanceDir, { weak: true }),
        { wroteOptions: false, wroteShaders: false })
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'), original)
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'config', 'iris.properties'), 'utf-8'), originalIris)
})

test('safe mode backs up once, merges the preset and restores the originals', async (t) => {
    const instanceDir = await tempInstance(t)
    const originalOptions = 'graphicsMode:1\nrenderDistance:12\ncustomKey:keep\n'
    const originalIris = 'enableShaders=true\nshaderPack=mine.zip\n'
    await fs.writeFile(path.join(instanceDir, 'options.txt'), originalOptions)
    await fs.ensureDir(path.join(instanceDir, 'config'))
    await fs.writeFile(path.join(instanceDir, 'config', 'iris.properties'), originalIris)

    assert.deepStrictEqual(OptionsPreset.applySafeModePreset(instanceDir), { applied: true, alreadyActive: false })
    assert.strictEqual(OptionsPreset.isSafeModeActive(instanceDir), true)

    // A second apply must not replace the first backup with the preset.
    const afterFirst = await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8')
    assert.deepStrictEqual(OptionsPreset.applySafeModePreset(instanceDir), { applied: true, alreadyActive: true })
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'),
        OptionsPreset.mergeOptions(afterFirst, OptionsPreset.LOW_END_OPTIONS))

    assert.deepStrictEqual(OptionsPreset.restoreSafeMode(instanceDir), { restored: true })
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'), originalOptions)
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'config', 'iris.properties'), 'utf-8'), originalIris)
    assert.strictEqual(OptionsPreset.isSafeModeActive(instanceDir), false)
    assert.deepStrictEqual(OptionsPreset.restoreSafeMode(instanceDir), { restored: false }, 'a second restore is a no-op')
})

test('restore removes files safe mode created only while they are unchanged', async (t) => {
    const instanceDir = await tempInstance(t)
    OptionsPreset.applySafeModePreset(instanceDir)
    OptionsPreset.restoreSafeMode(instanceDir)
    assert.strictEqual(await fs.pathExists(path.join(instanceDir, 'options.txt')), false)
    assert.strictEqual(await fs.pathExists(path.join(instanceDir, 'config', 'iris.properties')), false)

    // The game rewrote options during the safe-mode session: that file is the player's.
    OptionsPreset.applySafeModePreset(instanceDir)
    await fs.writeFile(path.join(instanceDir, 'options.txt'), 'graphicsMode:2\nrenderDistance:20\n')
    await fs.writeFile(path.join(instanceDir, 'config', 'iris.properties'), 'enableShaders=false\nshaderPack=new.zip\n')
    OptionsPreset.restoreSafeMode(instanceDir)
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'),
        'graphicsMode:2\nrenderDistance:20\n', 'a rewritten options file is never deleted')
    assert.match(await fs.readFile(path.join(instanceDir, 'config', 'iris.properties'), 'utf-8'), /shaderPack=new\.zip/)
})

test('a failed write leaves the existing options.txt untouched', async (t) => {
    const instanceDir = await tempInstance(t)
    const original = 'graphicsMode:1\nrenderDistance:12\n'
    await fs.writeFile(path.join(instanceDir, 'options.txt'), original)

    const realRename = fs.renameSync
    fs.renameSync = () => { throw new Error('EACCES: locked by antivirus') }
    try {
        assert.throws(() => OptionsPreset.applySafeModePreset(instanceDir), /EACCES/)
    } finally {
        fs.renameSync = realRename
    }
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'), original)
    assert.strictEqual(await fs.pathExists(path.join(instanceDir, 'options.txt.romanica-tmp')), false,
        'no temp file is left behind')
})

test('a corrupt safe-mode state never replaces the original backups', async (t) => {
    const instanceDir = await tempInstance(t)
    const originalOptions = 'graphicsMode:1\nrenderDistance:12\ncustomKey:keep\n'
    const originalIris = 'enableShaders=true\nshaderPack=mine.zip\n'
    await fs.writeFile(path.join(instanceDir, 'options.txt'), originalOptions)
    await fs.ensureDir(path.join(instanceDir, 'config'))
    await fs.writeFile(path.join(instanceDir, 'config', 'iris.properties'), originalIris)

    OptionsPreset.applySafeModePreset(instanceDir)

    // A crash or power loss during the plain writeFileSync leaves half a JSON document.
    const backupDir = path.join(instanceDir, '.romanica-safe-mode')
    await fs.writeFile(path.join(backupDir, 'state.json'), '{"version":1,"appliedAt":')
    assert.strictEqual(OptionsPreset.isSafeModeActive(instanceDir), true,
        'a corrupt marker still means Safe Mode may be applied')

    const second = OptionsPreset.applySafeModePreset(instanceDir)
    assert.strictEqual(second.alreadyActive, true)
    assert.strictEqual(second.repairedState, true, 'the corrupt state is reported, not silently ignored')

    assert.strictEqual(await fs.readFile(path.join(backupDir, 'options.txt'), 'utf-8'), originalOptions,
        'the byte-exact options backup must survive a corrupt state file')
    assert.strictEqual(await fs.readFile(path.join(backupDir, 'iris.properties'), 'utf-8'), originalIris,
        'the iris backup must survive a corrupt state file')

    // The repaired state still restores the player's originals.
    assert.deepStrictEqual(OptionsPreset.restoreSafeMode(instanceDir), { restored: true })
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'), originalOptions)
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'config', 'iris.properties'), 'utf-8'), originalIris)
})

test('a shader write failure leaves options.txt unmerged and reports the preset as not applied', async (t) => {
    const instanceDir = await tempInstance(t)
    const original = 'graphicsMode:1\nrenderDistance:12\ncustomKey:keep\n'
    await fs.writeFile(path.join(instanceDir, 'options.txt'), original)

    // The Iris config is the second half of the apply; make its write fail
    // the way a Windows lock or a permissions error does.
    const DropinModUtil = require('../app/assets/js/dropinmodutil')
    const realSetShaderpack = DropinModUtil.setEnabledShaderpack
    DropinModUtil.setEnabledShaderpack = () => { throw new Error('EBUSY: iris.properties is locked') }
    let result
    try {
        result = OptionsPreset.applySafeModePreset(instanceDir)
    } finally {
        DropinModUtil.setEnabledShaderpack = realSetShaderpack
    }

    assert.strictEqual(result.applied, false, 'the caller must not be told the preset was applied')
    assert.strictEqual(result.shaderFailed, true, 'the shader failure is reported, not swallowed')
    assert.match(String(result.error), /EBUSY/)
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'), original,
        'a shader write failure must not leave the options merge on disk')
})

test('a corrupt safe-mode state with no backups is repaired, never recorded as the original', async (t) => {
    const instanceDir = await tempInstance(t)
    const backupDir = path.join(instanceDir, '.romanica-safe-mode')
    await fs.ensureDir(backupDir)
    await fs.writeFile(path.join(backupDir, 'state.json'), 'not json')

    const result = OptionsPreset.applySafeModePreset(instanceDir)
    assert.strictEqual(result.repairedState, true)
    assert.strictEqual(await fs.pathExists(path.join(backupDir, 'options.txt')), false,
        'the preset must never be stored as the player original')
    assert.strictEqual(JSON.parse(await fs.readFile(path.join(backupDir, 'state.json'), 'utf-8')).version, 1,
        'the marker is valid JSON again')
})
