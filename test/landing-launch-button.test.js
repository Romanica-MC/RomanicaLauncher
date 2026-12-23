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
            onLaunchEvent: (fn) => { ctx.launchEvent = fn }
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
