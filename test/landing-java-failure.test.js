/**
 * Rejected Java scan/download IPC calls in landing.js. Issue #174: the
 * overlay handlers fire the promises without handling a rejection, so the
 * overlay closes and the landing stays on "preparing" with no message.
 *
 * landing.js has no module exports, so it runs in a vm context with a
 * minimal fake DOM (same style as test/landing-launch-button.test.js).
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
            setProgressBar: (value) => { ctx.progressBar = value }
        }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    // Overlay helpers live in overlay.js, which is not loaded here.
    ctx.setOverlayContent = (...args) => { ctx.overlayArgs = args }
    ctx.setOverlayHandler = (fn) => { ctx.overlayHandler = fn }
    ctx.setDismissHandler = (fn) => { ctx.dismissHandler = fn }
    ctx.toggleOverlay = () => {}
    return { ctx, byId }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a rejected JDK download shows a failure overlay instead of rejecting', async () => {
    const { ctx } = loadLanding()
    ctx.Imperium.javaDownload = async () => { throw new Error('javaDownload rejected') }

    await assert.doesNotReject(
        () => ctx.downloadJava({ suggestedMajor: 25 }, true),
        'downloadJava handles the IPC rejection'
    )

    assert.ok(ctx.overlayArgs != null, 'the player sees a failure overlay')
    assert.ok(ctx.overlayArgs[0], 'the overlay has a title')
    assert.ok(ctx.overlayArgs[1], 'the overlay says what to do next')
    assert.strictEqual(ctx.progressBar, -1, 'the OS progress bar is cleared')
})

test('a rejected Java scan shows a failure overlay instead of rejecting', async () => {
    const { ctx } = loadLanding()
    ctx.Imperium.javaScan = async () => { throw new Error('javaScan rejected') }

    await assert.doesNotReject(
        () => ctx.asyncSystemScan({ suggestedMajor: 25 }, false),
        'asyncSystemScan handles the IPC rejection'
    )

    assert.ok(ctx.overlayArgs != null, 'the player sees a failure overlay')
    assert.ok(ctx.overlayArgs[0], 'the overlay has a title')
    assert.ok(ctx.overlayArgs[1], 'the overlay says what to do next')
})

test('downloadJava awaits the scan it starts', async () => {
    const { ctx } = loadLanding()
    ctx.Imperium.javaDownload = async () => ({ ok: true, javaExec: 'javaw' })
    let releaseScan
    ctx.Imperium.javaScan = () => new Promise((resolve) => { releaseScan = resolve })
    ctx.settingsJavaExecVal = { value: '' }
    ctx.populateJavaExecDetails = async () => {}

    let settled = false
    const download = ctx.downloadJava({ suggestedMajor: 25 }, false).then(() => { settled = true })

    await tick()
    assert.strictEqual(settled, false, 'the download flow waits for its scan')

    releaseScan({ found: true, javaExec: 'javaw' })
    await download
    assert.strictEqual(settled, true)
})
