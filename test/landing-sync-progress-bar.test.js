/**
 * Issue #234: the OS progress indicator must track the actual download and be
 * cleared on every failure path, not just the success path.
 *
 * landing.js has no module exports, so it runs in a vm context with a
 * minimal fake DOM (same style as test/landing-java-failure.test.js).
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
        setInterval: () => 0,
        clearInterval(){},
        LoggerUtil: { getLogger: () => ({ info(){}, warn(){}, error(){}, debug(){} }) },
        Lang: { queryJS: (k) => k },
        ConfigManager: { getSelectedAccount: () => null },
        newsErrorRetry: new FakeElement(),
        Imperium: {
            mojangStatus: () => new Promise(() => {}),
            onLaunchEvent: (fn) => { ctx.launchEvent = fn },
            setProgressBar: (value) => { (ctx.progressBars ??= []).push(value) }
        }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    ctx.setOverlayContent = (...args) => { ctx.overlayArgs = args }
    ctx.setOverlayHandler = (fn) => { ctx.overlayHandler = fn }
    ctx.setDismissHandler = (fn) => { ctx.dismissHandler = fn }
    ctx.toggleOverlay = () => {}
    return { ctx, byId }
}

test('downloadProgress drives the OS bar with the real fraction, not the launch-phase slice', () => {
    const { ctx } = loadLanding()
    ctx.launchEvent({ kind: 'downloadProgress', percent: 42, fraction: 0.25 })

    assert.deepStrictEqual(ctx.progressBars, [0.25],
        'the OS indicator shows the download fraction (25%), not the 42% phase slice')
    assert.strictEqual(ctx.document.getElementById('launch_progress_label').textContent, '42%',
        'the launcher UI still shows the launch-phase percentage')
})

test('downloadProgress without a fraction falls back to percent/100', () => {
    const { ctx } = loadLanding()
    ctx.launchEvent({ kind: 'downloadProgress', percent: 80 })

    assert.deepStrictEqual(ctx.progressBars, [0.8])
})

test('a launch failure clears the OS progress bar', () => {
    const { ctx } = loadLanding()
    ctx.launchEvent({ kind: 'downloadProgress', percent: 30, fraction: 0.3 })
    ctx.progressBars = []

    ctx.launchEvent({ kind: 'failure', title: 't', desc: 'd' })

    assert.deepStrictEqual(ctx.progressBars, [-1], 'the OS progress bar is cleared on failure')
})

test('a file download failure clears the OS progress bar', () => {
    const { ctx } = loadLanding()
    ctx.launchEvent({ kind: 'failure', title: 'first', desc: 'd' })
    ctx.progressBars = []

    ctx.launchEvent({ kind: 'downloadFailure', title: 't', desc: 'd' })

    assert.deepStrictEqual(ctx.progressBars, [-1], 'the OS progress bar is cleared on download failure')
})

test('cancelling a failed sync clears the OS progress bar', () => {
    const { ctx } = loadLanding()
    ctx.launchEvent({ kind: 'failure', title: 'first', desc: 'd' })
    ctx.launchEvent({ kind: 'downloadFailure', title: 't', desc: 'd' })
    ctx.progressBars = []

    assert.strictEqual(typeof ctx.dismissHandler, 'function', 'the sync failure overlay has a dismiss handler')
    ctx.dismissHandler()

    assert.deepStrictEqual(ctx.progressBars, [-1], 'the OS progress bar is cleared when the sync is cancelled')
})
