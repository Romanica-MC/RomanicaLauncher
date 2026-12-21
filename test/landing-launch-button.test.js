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
