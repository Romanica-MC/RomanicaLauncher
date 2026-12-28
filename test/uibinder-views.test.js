/**
 * Startup view selection in uibinder.js, run in a vm context with a minimal
 * fake DOM (the renderer script has no module exports), in the style of
 * test/overlay-selection.test.js.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'uibinder.js'), 'utf8')

class FakeElement {
    constructor(attrs = {}){
        this.attrs = Object.assign({}, attrs)
        this.style = {}
    }
    getAttribute(k){ return k in this.attrs ? this.attrs[k] : null }
    setAttribute(k, v){ this.attrs[k] = String(v) }
}

function makeJQuery(){
    const calls = []
    const jq = (target) => {
        const entry = { target: String(target), fades: [], shown: 0, removedClasses: [] }
        calls.push(entry)
        const api = {
            fadeIn(ms, callback){
                entry.fades.push(['in', ms])
                if(typeof callback === 'function'){ callback() }
                return api
            },
            fadeOut(ms, callback){
                entry.fades.push(['out', ms])
                if(typeof callback === 'function'){ callback() }
                return api
            },
            show(){ entry.shown++; return api },
            removeClass(name){ entry.removedClasses.push(name); return api },
            attr(){ return api }
        }
        return api
    }
    jq.calls = calls
    return jq
}

function loadUiBinder({ firstLaunch = false, accounts = {}, isDev = true, selectedServer = 'Romanica' } = {}){
    const byId = {}
    const listeners = {}
    const document = {
        readyState: 'complete',
        body: new FakeElement({ bkid: 'test' }),
        getElementById: (id) => (byId[id] ??= new FakeElement({ id })),
        addEventListener(type, fn){ listeners[type] = fn }
    }
    const jq = makeJQuery()
    const overlay = { content: null, handler: null, toggles: [] }
    const calls = { cancelEnabled: [], windowClose: 0, autoUpdate: [], selectedServers: [], statusRefresh: [] }
    let distroReady = null
    const ctx = {
        document,
        console,
        $: jq,
        // Run timers at once: the view choice sits behind a 750 ms delay.
        setTimeout: (fn) => { fn(); return 0 },
        clearTimeout(){},
        isDev,
        loggerAutoUpdater: { info(){} },
        prepareSettings: async () => {},
        updateSelectedServer: (serv) => calls.selectedServers.push(serv),
        refreshServerStatus: (...args) => calls.statusRefresh.push(args),
        initNews: async () => {},
        loginOptionsCancelEnabled: (enabled) => calls.cancelEnabled.push(enabled),
        setOverlayContent: (...args) => { overlay.content = args },
        setOverlayHandler: (fn) => { overlay.handler = fn },
        toggleOverlay: (...args) => overlay.toggles.push(args),
        Lang: { queryJS: (key) => key },
        ConfigManager: {
            getAllowPrerelease: () => false,
            getSelectedServer: () => selectedServer,
            getAuthAccounts: () => accounts,
            isFirstLaunch: () => firstLaunch,
            _refresh: async () => ({ snapshot: {} })
        },
        DistroAPI: {
            getDistribution: async () => ({ getServerById: (id) => ({ id }) }),
            _adoptSummary: async (summary) => summary
        },
        Imperium: {
            onDistroReady(fn){ distroReady = fn },
            configRefresh: async () => ({ snapshot: {} }),
            autoUpdateAction: (...args) => calls.autoUpdate.push(args),
            windowClose: () => { calls.windowClose++ }
        }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return {
        ctx,
        jq,
        overlay,
        calls,
        listeners,
        // Fire the distribution-ready event the main process sends.
        distroReady: (ok) => distroReady(ok)
    }
}

function fadeIns(jq){
    return jq.calls
        .filter((entry) => entry.fades.some(([direction]) => direction === 'in'))
        .map((entry) => entry.target)
}

test('a first launch opens the welcome view', async () => {
    const app = loadUiBinder({ firstLaunch: true })

    await app.distroReady(true)

    assert.deepStrictEqual(fadeIns(app.jq), ['#welcomeContainer'])
    assert.strictEqual(app.ctx.getCurrentView(), '#welcomeContainer')
})

test('an existing account opens the landing view', async () => {
    const app = loadUiBinder({ accounts: { aaaa: { uuid: 'aaaa', displayName: 'Marcus' } } })

    await app.distroReady(true)

    assert.deepStrictEqual(fadeIns(app.jq), ['#landingContainer'])
    assert.strictEqual(app.ctx.getCurrentView(), '#landingContainer')
})

test('no account opens the login options', async () => {
    const app = loadUiBinder()

    await app.distroReady(true)

    assert.deepStrictEqual(fadeIns(app.jq), ['#loginOptionsContainer'])
    assert.deepStrictEqual(app.calls.cancelEnabled, [false], 'cancelling is disabled with no account to fall back to')
    assert.strictEqual(app.ctx.getCurrentView(), '#loginOptionsContainer')
})

test('a failed distribution shows the fatal overlay and Close quits', async () => {
    const app = loadUiBinder()

    await app.distroReady(false)

    assert.strictEqual(app.overlay.content[0], 'uibinder.startup.fatalErrorTitle')
    assert.strictEqual(app.overlay.content[2], 'uibinder.startup.closeButton')
    assert.deepStrictEqual(app.overlay.toggles, [[true]], 'the fatal overlay is shown')
    assert.deepStrictEqual(fadeIns(app.jq), [], 'the main UI is not shown')

    app.overlay.handler()
    assert.strictEqual(app.calls.windowClose, 1, 'Close quits the launcher')
})

test('a refreshed index missing the selected server falls back to the main server', async () => {
    const app = loadUiBinder({ selectedServer: 'RemovedServer' })
    const mainServer = { rawServer: { id: 'Romanica' } }

    await app.ctx.onDistroRefresh({
        getServerById: (id) => id === 'Romanica' ? mainServer : null,
        getMainServer: () => mainServer
    })

    assert.deepStrictEqual(app.calls.selectedServers, [mainServer], 'the renderer keeps the main server selected')
    assert.deepStrictEqual(app.calls.statusRefresh, [[]], 'the status is refreshed for the new selection')
})
