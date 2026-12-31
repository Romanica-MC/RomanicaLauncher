/**
 * The Play button lock in landing.js, run in a vm context with a minimal
 * fake DOM (the renderer script has no module exports), in the style of
 * test/crashui.test.js.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'landing.js'), 'utf8')

class FakeElement {
    constructor(){
        this.disabled = false
        this.textContent = ''
        this.style = {}
        this.onclick = null
        this.onscroll = null
        this.listeners = {}
        this.children = []
    }
    addEventListener(type, fn){ this.listeners[type] = fn }
    replaceChildren(...nodes){ this.children = nodes }
    setAttribute(name, value){ this[name] = value }
}

function loadLanding(){
    const byId = {}
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        addEventListener(){},
        createDocumentFragment: () => new FakeElement()
    }
    const ctx = {
        document,
        console,
        setTimeout,
        clearTimeout,
        // The hourly status refresh is irrelevant here and its timers would
        // keep the test process alive.
        setInterval: () => 0,
        clearInterval(){},
        LoggerUtil: { getLogger: () => ({ info(){}, warn(){}, error(){}, debug(){} }) },
        Lang: { queryJS: (k) => k },
        ConfigManager: { getSelectedAccount: () => null },
        // Landing.ejs ids that the script reads as browser globals.
        newsErrorRetry: new FakeElement(),
        Imperium: {
            // Never resolves: the top-level status refresh stops at its first await.
            mojangStatus: () => new Promise(() => {}),
            onLaunchEvent: (fn) => { ctx.launchEvent = fn },
            setProgressBar: () => {}
        }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId }
}

test('Play stays disabled from spawn until the game exits', () => {
    const { ctx, byId } = loadLanding()
    const button = byId.launch_button
    assert.strictEqual(button.disabled, false, 'Play starts enabled')

    ctx.handleLaunchEvent({ kind: 'gameStarted' })
    assert.strictEqual(button.disabled, true, 'Play is locked as soon as the process spawns')

    // The launch area comes back when the game is ready, but Play must not.
    ctx.handleLaunchEvent({ kind: 'gameLaunched' })
    assert.strictEqual(button.disabled, true, 'Play is still locked while the game runs')

    ctx.handleLaunchEvent({ kind: 'gameExited' })
    assert.strictEqual(button.disabled, false, 'the exit event re-enables Play')
})

test('a busy launch result leaves Play re-enabled and the loading area hidden', async () => {
    const { ctx, byId } = loadLanding()
    const button = byId.launch_button
    // Drive the ready path, then report that a launch is already in flight.
    ctx.Imperium.launchPrepare = async () => ({ status: 'ready' })
    ctx.Imperium.launch = async () => ({ ok: false, busy: true })

    // Start with the loading area visible to prove it gets reset.
    ctx.toggleLaunchArea(true)
    // toggleLaunchArea is a real function from the script; ensure present.
    assert.strictEqual(byId.launch_details.style.display, 'flex')

    await byId.launch_button.listeners.click()

    assert.strictEqual(byId.launch_details.style.display, 'none',
        'the loading area is hidden after a busy result')
    assert.strictEqual(byId.launch_content.style.display, 'inline-flex',
        'the launch content is shown again after a busy result')
    assert.strictEqual(button.disabled, false, 'Play stays re-enabled when the launch was busy')
})

test('the download-failure retry resets the loading area on a busy launch', async () => {
    const { ctx, byId } = loadLanding()
    // Overlay helpers live in overlay.js, which is not loaded here.
    ctx.setOverlayContent = (...args) => { ctx.overlayArgs = args }
    ctx.setOverlayHandler = (fn) => { ctx.overlayHandler = fn }
    ctx.setDismissHandler = (fn) => { ctx.dismissHandler = fn }
    ctx.toggleOverlay = () => {}

    let displayDuringLaunch = null
    let launchCalls = 0
    ctx.Imperium.launch = async () => {
        launchCalls++
        displayDuringLaunch = byId.launch_details.style.display
        return { ok: false, busy: true }
    }

    ctx.showDownloadFailure('title', 'desc')
    assert.strictEqual(typeof ctx.overlayHandler, 'function', 'Retry All has a handler')

    await ctx.overlayHandler()

    assert.strictEqual(launchCalls, 1, 'Retry All requests a launch')
    assert.strictEqual(displayDuringLaunch, 'flex',
        'the retry shows the loading area while the launch is requested')
    assert.strictEqual(byId.launch_details.style.display, 'none',
        'the loading area is hidden after a busy result')
    assert.strictEqual(byId.launch_content.style.display, 'inline-flex',
        'the launch content is shown again after a busy result')
})

test('the download-failure retry reports a rejected launch instead of leaving a spinner', async () => {
    const { ctx, byId } = loadLanding()
    // Overlay helpers live in overlay.js, which is not loaded here.
    ctx.setOverlayContent = (...args) => { ctx.overlayArgs = args }
    ctx.setOverlayHandler = (fn) => { ctx.overlayHandler = fn }
    ctx.setDismissHandler = (fn) => { ctx.dismissHandler = fn }
    ctx.toggleOverlay = () => {}

    ctx.Imperium.launch = async () => { throw new Error('launch rejected') }

    ctx.showDownloadFailure('title', 'desc')
    await assert.doesNotReject(
        () => ctx.overlayHandler(),
        'Retry All handles the launch rejection'
    )

    assert.strictEqual(ctx.overlayArgs[0], 'landing.launch.failureTitle',
        'the player sees the launch failure title')
    assert.strictEqual(ctx.overlayArgs[1], 'landing.launch.failureText',
        'the player sees the launch failure text')
    assert.strictEqual(byId.launch_details.style.display, 'none',
        'the loading area is hidden after the failure')
    assert.strictEqual(byId.launch_content.style.display, 'inline-flex',
        'the launch content is shown again after the failure')
})

test('the post-scan auto-launch resets the loading area on a busy launch', async () => {
    const { ctx, byId } = loadLanding()
    // Settings helpers live in settings.js, which is not loaded here.
    ctx.settingsJavaExecVal = { value: '' }
    ctx.populateJavaExecDetails = async () => {}
    ctx.Imperium.javaScan = async () => ({ found: true, javaExec: 'java' })
    ctx.Imperium.launch = async () => ({ ok: false, busy: true })

    await ctx.asyncSystemScan({ suggestedMajor: 17 }, true)

    assert.strictEqual(byId.launch_details.style.display, 'none',
        'the loading area is hidden after a busy result')
    assert.strictEqual(byId.launch_content.style.display, 'inline-flex',
        'the launch content is shown again after a busy result')
})

function deferred(){
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

test('two quick Play clicks start one launch and its progress stays visible (issue #207)', async () => {
    const { ctx, byId } = loadLanding()
    const button = byId.launch_button
    const prep = deferred()
    let launchPrepareCalls = 0
    let launchCalls = 0
    const launchPending = deferred()
    ctx.Imperium.launchPrepare = () => { launchPrepareCalls++; return prep.promise }
    ctx.Imperium.launch = () => { launchCalls++; return launchPending.promise }

    const first = byId.launch_button.listeners.click()
    const second = byId.launch_button.listeners.click()

    assert.strictEqual(button.disabled, true, 'Play is disabled while the first launch prepares')
    assert.strictEqual(launchPrepareCalls, 1, 'the second click does not prepare another launch')

    prep.resolve({ status: 'ready' })
    // Let the first handler run up to its launch() await.
    await new Promise((resolve) => setImmediate(resolve))
    assert.strictEqual(launchCalls, 1)
    assert.strictEqual(byId.launch_details.style.display, 'flex', 'the launch progress is visible')

    await byId.launch_button.listeners.click()
    assert.strictEqual(launchCalls, 1, 'a click during the launch request is ignored too')

    launchPending.resolve({ ok: true })
    await Promise.all([first, second])

    assert.strictEqual(launchCalls, 1, 'exactly one launch was started')
    assert.strictEqual(byId.launch_details.style.display, 'flex',
        'the running launch keeps its progress visible')
    assert.strictEqual(button.disabled, true, 'Play stays disabled while the game starts')
})

test('every Play failure path gives Play back (issue #207)', async () => {
    const scenarios = [
        {
            name: 'prepare refused',
            setup: (ctx) => { ctx.Imperium.launchPrepare = async () => ({ status: 'failed', error: { title: 't', desc: 'd' } }) }
        },
        {
            name: 'prepare throws',
            setup: (ctx) => { ctx.Imperium.launchPrepare = async () => { throw new Error('boom') } }
        },
        {
            name: 'launch busy',
            setup: (ctx) => {
                ctx.Imperium.launchPrepare = async () => ({ status: 'ready' })
                ctx.Imperium.launch = async () => ({ ok: false, busy: true })
            }
        },
        {
            name: 'launch reports failure',
            setup: (ctx) => {
                ctx.Imperium.launchPrepare = async () => ({ status: 'ready' })
                ctx.Imperium.launch = async () => ({ ok: false })
            }
        },
        {
            name: 'launch throws',
            setup: (ctx) => {
                ctx.Imperium.launchPrepare = async () => ({ status: 'ready' })
                ctx.Imperium.launch = async () => { throw new Error('boom') }
            }
        }
    ]
    for(const scenario of scenarios){
        const { ctx, byId } = loadLanding()
        ctx.setOverlayContent = () => {}
        ctx.setOverlayHandler = () => {}
        ctx.toggleOverlay = () => {}
        scenario.setup(ctx)

        await byId.launch_button.listeners.click()

        assert.strictEqual(byId.launch_button.disabled, false, `${scenario.name}: Play is enabled again`)
        assert.strictEqual(byId.launch_details.style.display, 'none', `${scenario.name}: loading area hidden`)
    }
})

test('an accepted launch via the Java scan path keeps Play disabled until exit (review)', async () => {
    const { ctx, byId } = loadLanding()
    const button = byId.launch_button
    ctx.settingsJavaExecVal = { value: '' }
    ctx.populateJavaExecDetails = async () => {}
    ctx.Imperium.launchPrepare = async () => ({ status: 'scan', effectiveJavaOptions: { suggestedMajor: 25 } })
    ctx.Imperium.javaScan = async () => ({ found: true, javaExec: 'java' })
    // The launch is accepted but no gameStarted event has been rendered yet
    // when the click handler finishes; Play must not flash back on.
    ctx.Imperium.launch = async () => ({ ok: true })

    await byId.launch_button.listeners.click()

    assert.strictEqual(button.disabled, true, 'Play stays disabled after an accepted scan launch')
    ctx.handleLaunchEvent({ kind: 'gameExited' })
    assert.strictEqual(button.disabled, false, 'the exit event gives Play back')
})
