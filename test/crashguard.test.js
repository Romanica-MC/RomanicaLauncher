const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const os     = require('os')
const path   = require('path')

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
    const t0 = 1700000000000
    crashguard.beginLaunch(cfg, t0)
    assert.strictEqual(cfg.getSkipAutoConnectOnce(), true, 'spawn persists the optimistic marker')
    assert.ok(cfg.saves >= 1, 'the marker is saved at spawn, before any exit can be observed')

    // No recordExit: the launcher was closed during the detached launch, so
    // the game's exit was never observed.
    assert.strictEqual(crashguard.consumeSkip(cfg, t0 + 60 * 1000), true)
    assert.strictEqual(crashguard.consumeSkip(cfg, t0 + 61 * 1000), false, 'exactly once')
})

test('a clean, late or signal observed exit clears the pending marker', () => {
    const t0 = 1700000000000
    for(const [code, runtimeMs] of [[0, 15 * 1000], [1, crashguard.EARLY_CRASH_WINDOW_MS + 1], [null, 15 * 1000]]){
        const cfg = fakeConfig()
        crashguard.beginLaunch(cfg, t0)
        assert.strictEqual(crashguard.recordExit(cfg, code, runtimeMs, t0 + runtimeMs), false)
        assert.strictEqual(cfg.getSkipAutoConnectOnce(), false, `exit code ${code} after ${runtimeMs}ms clears the marker`)
        assert.strictEqual(crashguard.consumeSkip(cfg, t0 + runtimeMs + 1000), false)
    }
})

test('an observed early crash confirms the marker for the next launch', () => {
    const cfg = fakeConfig()
    const t0 = 1700000000000
    crashguard.beginLaunch(cfg, t0)
    assert.strictEqual(crashguard.recordExit(cfg, 1, 15 * 1000, t0 + 15 * 1000), true)
    assert.strictEqual(crashguard.consumeSkip(cfg, t0 + 16 * 1000), true)
    assert.strictEqual(crashguard.consumeSkip(cfg, t0 + 17 * 1000), false)
})

test('a stale pending marker expires after the early-crash window', () => {
    const cfg = fakeConfig()
    const t0 = 1700000000000
    crashguard.beginLaunch(cfg, t0)
    // Still inside the window: suspends as usual.
    assert.strictEqual(crashguard.consumeSkip(cfg, t0 + crashguard.EARLY_CRASH_WINDOW_MS - 1), true)

    crashguard.beginLaunch(cfg, t0)
    // At/past the window with no observed exit: expired, no suspension.
    assert.strictEqual(crashguard.consumeSkip(cfg, t0 + crashguard.EARLY_CRASH_WINDOW_MS), false)
    assert.strictEqual(cfg.getSkipAutoConnectOnce(), false, 'the expired marker is cleared')
})

test('a confirmed early crash does not expire with the pending window', () => {
    const cfg = fakeConfig()
    const t0 = 1700000000000
    crashguard.beginLaunch(cfg, t0)
    assert.strictEqual(crashguard.recordExit(cfg, 1, 15 * 1000, t0 + 15 * 1000), true)
    // Observed crashes keep the pre-existing behaviour: the next launch
    // skips auto-connect whenever it happens.
    assert.strictEqual(crashguard.consumeSkip(cfg, t0 + crashguard.EARLY_CRASH_WINDOW_MS + 60 * 1000), true)
})

function freshCrashguard(){
    const resolved = require.resolve('../app/main/crashguard')
    delete require.cache[resolved]
    return require(resolved)
}

test('a leftover pending marker expires across a launcher restart once it is stale', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'romanica-crashguard-'))
    try {
        const cfg = fakeConfig()
        cfg.getLauncherDirectory = () => dir
        const t0 = 1700000000000

        freshCrashguard().beginLaunch(cfg, t0)
        assert.strictEqual(cfg.getSkipAutoConnectOnce(), true)
        // Simulated restart: fresh module state, only the persisted flag and
        // the pending-state file remain. Inside the window it still suspends.
        assert.strictEqual(freshCrashguard().consumeSkip(cfg, t0 + 60 * 1000), true)
        assert.strictEqual(cfg.getSkipAutoConnectOnce(), false)

        freshCrashguard().beginLaunch(cfg, t0)
        // Same restart, but the spawn is now past the early-crash window.
        assert.strictEqual(freshCrashguard().consumeSkip(cfg, t0 + crashguard.EARLY_CRASH_WINDOW_MS + 1), false)
        assert.strictEqual(cfg.getSkipAutoConnectOnce(), false)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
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
    assert.deepStrictEqual(crashguard.applySafeMode(cfg), ['highDetailTextures', 'autoConnect'])
    assert.strictEqual(cfg.highDetail, false)
    assert.strictEqual(cfg.autoConnect, false)
    assert.strictEqual(cfg.saves, 1)
})

test('applying safe mode skips missing setters instead of throwing', () => {
    const cfg = { saves: 0, save(){ this.saves++ } }
    assert.deepStrictEqual(crashguard.applySafeMode(cfg), [])
    assert.strictEqual(cfg.saves, 0, 'nothing applied means nothing to persist')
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
