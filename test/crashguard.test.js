const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const { stubModule } = require('../test-helpers/stubs')
// Safe Mode writes shaders through dropinmodutil, which loads electron.
stubModule('electron', { shell: {} })

const crashguard = require('../app/main/crashguard')

/**
 * Field report 2026-10-25: with auto-connect on, a game that crashes ~15 s
 * after joining relaunches into the same server and crashes again. After an
 * early crash the next launch must not auto-connect, once.
 */

function fakeConfig(){
    return {
        skip: false,
        saves: 0,
        getSkipAutoConnectOnce(){ return this.skip },
        setSkipAutoConnectOnce(v){ this.skip = v },
        save(){ this.saves++ }
    }
}

test('a crash shortly after launch suspends auto-connect for the next launch only', () => {
    const cfg = fakeConfig()
    assert.strictEqual(crashguard.recordExit(cfg, 1, 15 * 1000), true)
    assert.strictEqual(crashguard.consumeSkip(cfg), true)
    assert.strictEqual(crashguard.consumeSkip(cfg), false)
    assert.ok(cfg.saves >= 2, 'the flag is persisted across launcher restarts')
})

test('a normal quit or a long session leaves auto-connect alone', () => {
    const cfg = fakeConfig()
    assert.strictEqual(crashguard.recordExit(cfg, 0, 15 * 1000), false)
    assert.strictEqual(crashguard.recordExit(cfg, 1, crashguard.EARLY_CRASH_WINDOW_MS + 1), false)
    assert.strictEqual(crashguard.recordExit(cfg, null, 15 * 1000), false)
    assert.strictEqual(crashguard.consumeSkip(cfg), false)
})

test('a pending launch left by a closed launcher skips auto-connect once on the next launch', () => {
    const cfg = fakeConfig()
    crashguard.beginLaunch(cfg)
    assert.strictEqual(cfg.getSkipAutoConnectOnce(), true, 'spawn persists the optimistic marker')
    assert.ok(cfg.saves >= 1, 'the marker is saved at spawn, before any exit can be observed')

    // No recordExit: the launcher was closed during the detached launch, so
    // the game's exit was never observed.
    assert.strictEqual(crashguard.consumeSkip(cfg), true)
    assert.strictEqual(crashguard.consumeSkip(cfg), false, 'exactly once')
})

test('a clean, late or signal observed exit clears the pending marker', () => {
    for(const [code, runtimeMs] of [[0, 15 * 1000], [1, crashguard.EARLY_CRASH_WINDOW_MS + 1], [null, 15 * 1000]]){
        const cfg = fakeConfig()
        crashguard.beginLaunch(cfg)
        assert.strictEqual(crashguard.recordExit(cfg, code, runtimeMs), false)
        assert.strictEqual(cfg.getSkipAutoConnectOnce(), false, `exit code ${code} after ${runtimeMs}ms clears the marker`)
        assert.strictEqual(crashguard.consumeSkip(cfg), false)
    }
})

test('an observed early crash keeps the suspension for the next launch', () => {
    const cfg = fakeConfig()
    crashguard.beginLaunch(cfg)
    assert.strictEqual(crashguard.recordExit(cfg, 1, 15 * 1000), true)
    assert.strictEqual(crashguard.consumeSkip(cfg), true)
    assert.strictEqual(crashguard.consumeSkip(cfg), false)
})

test('a pending marker is not expired at the early-crash window boundary', (t) => {
    const cfg = fakeConfig()
    const t0 = 1700000000000
    t.mock.timers.enable({ apis: ['Date'], now: t0 })
    crashguard.beginLaunch(cfg)
    // At the window with no observed exit: still suspends. The marker only knows
    // when the game started, never how long it ran (issue #84).
    t.mock.timers.setTime(t0 + crashguard.EARLY_CRASH_WINDOW_MS)
    assert.strictEqual(crashguard.consumeSkip(cfg), true)
    assert.strictEqual(cfg.getSkipAutoConnectOnce(), false, 'the marker is consumed, not left behind')
})

test('a pending launch reopened after the early-crash window still suspends auto-connect once', (t) => {
    const cfg = fakeConfig()
    const t0 = 1700000000000
    t.mock.timers.enable({ apis: ['Date'], now: t0 })
    crashguard.beginLaunch(cfg)
    // No recordExit: the launcher was closed during the detached launch, so
    // an early crash was never observed. It is reopened well past the
    // early-crash window - the marker's age is the game's spawn age, not its
    // runtime, so this must not be mistaken for a long healthy session.
    t.mock.timers.setTime(t0 + 11 * 60 * 1000)
    assert.strictEqual(crashguard.consumeSkip(cfg), true)
    assert.strictEqual(crashguard.consumeSkip(cfg), false, 'exactly once')
})

test('a confirmed early crash does not expire with the pending window', (t) => {
    const cfg = fakeConfig()
    const t0 = 1700000000000
    t.mock.timers.enable({ apis: ['Date'], now: t0 })
    crashguard.beginLaunch(cfg)
    assert.strictEqual(crashguard.recordExit(cfg, 1, 15 * 1000), true)
    // Observed crashes keep the pre-existing behaviour: the next launch
    // skips auto-connect whenever it happens.
    t.mock.timers.setTime(t0 + crashguard.EARLY_CRASH_WINDOW_MS + 60 * 1000)
    assert.strictEqual(crashguard.consumeSkip(cfg), true)
})

function freshCrashguard(){
    const resolved = require.resolve('../app/main/crashguard')
    delete require.cache[resolved]
    return require(resolved)
}

test('a leftover pending marker suspends once across a launcher restart', () => {
    const cfg = fakeConfig()

    freshCrashguard().beginLaunch(cfg)
    assert.strictEqual(cfg.getSkipAutoConnectOnce(), true)
    // Simulated restart: fresh module state, only the persisted flag remains.
    assert.strictEqual(freshCrashguard().consumeSkip(cfg), true)
    assert.strictEqual(cfg.getSkipAutoConnectOnce(), false)

    freshCrashguard().beginLaunch(cfg)
    // Reopened long after the window (issue #84): the flag is still consumed once.
    assert.strictEqual(freshCrashguard().consumeSkip(cfg), true)
    assert.strictEqual(cfg.getSkipAutoConnectOnce(), false)
})

test('the config has a persisted default for the flag', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'js', 'configmanager.js'), 'utf8')
    assert.match(src, /skipAutoConnectOnce:\s*false/)
    assert.match(src, /exports\.getSkipAutoConnectOnce\s*=/)
    assert.match(src, /exports\.setSkipAutoConnectOnce\s*=/)
})

function fakeSafeModeConfig({ highDetail = true, autoConnect = true } = {}){
    return {
        highDetail,
        autoConnect,
        saves: 0,
        getHighDetailTextures(){ return this.highDetail },
        setHighDetailTextures(v){ this.highDetail = v },
        getAutoConnect(){ return this.autoConnect },
        setAutoConnect(v){ this.autoConnect = v },
        save(){ this.saves++ }
    }
}

test('safe mode is offered after an early crash when it would change a setting', () => {
    assert.strictEqual(crashguard.shouldOfferSafeMode(fakeSafeModeConfig(), 1, 15 * 1000), true)
    assert.strictEqual(crashguard.shouldOfferSafeMode(fakeSafeModeConfig({ highDetail: false }), 1, 15 * 1000), true, 'auto-connect on still qualifies')
    assert.strictEqual(crashguard.shouldOfferSafeMode(fakeSafeModeConfig({ autoConnect: false }), 1, 15 * 1000), true, 'high-detail on still qualifies')
})

test('safe mode is not offered when both preset settings are already off', () => {
    const cfg = fakeSafeModeConfig({ highDetail: false, autoConnect: false })
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, 1, 15 * 1000), false)
})

test('shader evidence offers safe mode even when both preset settings are already off', () => {
    const cfg = fakeSafeModeConfig({ highDetail: false, autoConnect: false })
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, 1, 15 * 1000,
        { cause: 'org.lwjgl.opengl.GLException: Shader compilation failed', mod: null }), true)
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, 1, 15 * 1000,
        { cause: 'java.lang.RuntimeException: boom', mod: 'iris' }), true)
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, 1, 15 * 1000,
        { cause: 'java.lang.NullPointerException', mod: null }), false, 'a non-shader crash keeps the old rule')
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, 1, 15 * 1000,
        { cause: 'java.lang.NullPointerException', mod: null, shadersEnabled: true }), true)
    assert.strictEqual(crashguard.isShaderLikelyCause(null), false)
})

test('safe mode is not offered for a normal quit or a late crash', () => {
    const cfg = fakeSafeModeConfig()
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, 0, 15 * 1000), false)
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, 1, crashguard.EARLY_CRASH_WINDOW_MS + 1), false)
    assert.strictEqual(crashguard.shouldOfferSafeMode(cfg, null, 15 * 1000), false)
})

test('with no config getters the offer falls back to the crash-only rule', () => {
    assert.strictEqual(crashguard.shouldOfferSafeMode(null, 1, 15 * 1000), true)
    assert.strictEqual(crashguard.shouldOfferSafeMode({}, 1, 15 * 1000), true)
    assert.strictEqual(crashguard.shouldOfferSafeMode(null, 0, 15 * 1000), false)
})

test('applying safe mode turns both preset settings off and persists', () => {
    const cfg = fakeSafeModeConfig()
    assert.deepStrictEqual(crashguard.applySafeMode(cfg),
        { applied: ['highDetailTextures', 'autoConnect'], partial: false })
    assert.strictEqual(cfg.highDetail, false)
    assert.strictEqual(cfg.autoConnect, false)
    assert.strictEqual(cfg.saves, 1)
})

test('applying safe mode skips missing setters instead of throwing', () => {
    const cfg = { saves: 0, save(){ this.saves++ } }
    assert.deepStrictEqual(crashguard.applySafeMode(cfg), { applied: [], partial: false })
    assert.strictEqual(cfg.saves, 0, 'nothing applied means nothing to persist')
})

test('safe mode backs up the instance options and a second call restores them', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-crashguard-'))
    t.after(() => fs.remove(root))
    const instanceDir = path.join(root, 'instances', 'Romanica')
    await fs.ensureDir(path.join(instanceDir, 'config'))
    const originalOptions = 'graphicsPreset:"fancy"\r\nrenderDistance:12\r\nmouseSensitivity:0.5\r\n'
    const originalIris = 'enableShaders=true\nshaderPack=mine.zip\nmaxShadowPasses=2\n'
    await fs.writeFile(path.join(instanceDir, 'options.txt'), originalOptions)
    await fs.writeFile(path.join(instanceDir, 'config', 'iris.properties'), originalIris)

    const cfg = fakeSafeModeConfig()
    cfg.getInstanceDirectory = () => path.join(root, 'instances')
    cfg.getSelectedServer = () => 'Romanica'

    const result = crashguard.applySafeMode(cfg)
    assert.ok(result.applied.includes('graphicsPreset'), 'the graphics preset is applied with the settings')
    assert.strictEqual(result.partial, false)
    const options = await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8')
    assert.match(options, /^graphicsPreset:"custom"$/m)
    assert.match(options, /^renderDistance:6$/m)
    assert.match(options, /^mouseSensitivity:0\.5$/m, 'unrelated options survive')
    const iris = await fs.readFile(path.join(instanceDir, 'config', 'iris.properties'), 'utf-8')
    assert.match(iris, /^enableShaders=false$/m)
    assert.match(iris, /^shaderPack=mine\.zip$/m, 'the chosen pack name is kept')
    assert.match(iris, /^maxShadowPasses=2$/m)

    assert.deepStrictEqual(crashguard.applySafeMode(cfg), { applied: ['restoreOptions'], partial: false })
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'), originalOptions,
        'leaving safe mode restores the original options byte-for-byte')
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'config', 'iris.properties'), 'utf-8'), originalIris)
    assert.deepStrictEqual(crashguard.applySafeMode(cfg).applied.includes('graphicsPreset'), true,
        'a later apply starts a new backup')
})

test('a shader write failure is reported as a partial apply, not success', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-crashguard-partial-'))
    t.after(() => fs.remove(root))
    const instanceDir = path.join(root, 'instances', 'Romanica')
    await fs.ensureDir(path.join(instanceDir, 'config'))
    const originalOptions = 'graphicsPreset:"fancy"\nrenderDistance:12\n'
    await fs.writeFile(path.join(instanceDir, 'options.txt'), originalOptions)
    await fs.writeFile(path.join(instanceDir, 'config', 'iris.properties'), 'enableShaders=true\n')

    const cfg = fakeSafeModeConfig()
    cfg.getInstanceDirectory = () => path.join(root, 'instances')
    cfg.getSelectedServer = () => 'Romanica'

    const DropinModUtil = require('../app/assets/js/dropinmodutil')
    const realSetShaderpack = DropinModUtil.setEnabledShaderpack
    DropinModUtil.setEnabledShaderpack = () => { throw new Error('EBUSY: iris.properties is locked') }
    let result
    try {
        result = crashguard.applySafeMode(cfg)
    } finally {
        DropinModUtil.setEnabledShaderpack = realSetShaderpack
    }

    assert.strictEqual(result.partial, true, 'the caller must be able to tell this was not a full apply')
    assert.strictEqual(result.applied.includes('graphicsPreset'), false)
    assert.strictEqual(await fs.readFile(path.join(instanceDir, 'options.txt'), 'utf-8'), originalOptions,
        'the options merge must not stay on disk when the shader write fails')
})

test('the crash overlay and settings page wire the safe-mode offer in', () => {
    const cs = fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'js', 'crashscreen.js'), 'utf8')
    assert.match(cs, /offerSafeMode/, 'crashscreen payload carries the offer decision')
    const overlay = fs.readFileSync(path.join(__dirname, '..', 'app', 'overlay.ejs'), 'utf8')
    assert.match(overlay, /id="crashSafeMode"/)
    const cui = fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'crashui.js'), 'utf8')
    assert.match(cui, /applySafeMode\(\)/)
    const settings = fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')
    assert.match(settings, /setupSafeModeButton\(\)/)
    const ipc = fs.readFileSync(path.join(__dirname, '..', 'app', 'main', 'ipc.js'), 'utf8')
    assert.match(ipc, /SAFE_MODE_APPLY/, 'the bridge channel exists main-side')
})

test('the launch path wires the guard in', () => {
    const pb = fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'js', 'processbuilder.js'), 'utf8')
    assert.match(pb, /consumeSkip\(ConfigManager\)/, 'processbuilder checks the suspension before adding auto-connect args')
    const ls = fs.readFileSync(path.join(__dirname, '..', 'app', 'main', 'launchservice.js'), 'utf8')
    assert.match(ls, /recordExit\(/, 'launchservice records how the game exited')
    assert.match(ls, /beginLaunch\(/, 'launchservice records the optimistic marker at spawn, before any exit is observed')
})
