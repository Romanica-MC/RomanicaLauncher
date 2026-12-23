/**
 * The settings save flow in settings.js, run in a vm context with a minimal
 * fake DOM (the renderer script has no module exports), in the style of
 * test/landing-launch-button.test.js.
 *
 * Both failure modes of Imperium.shaderSet must reach the player:
 * a resolved { ok: false } and a rejected invoke (iris.properties
 * unreadable or unwritable). The Done handler must also wait for the
 * async saves and keep the settings view open when one fails.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')

class FakeElement {
    constructor(tag = 'div'){
        this.tag = tag
        this.attrs = {}
        this.children = []
        this.childNodes = this.children
        this.listeners = {}
        this.style = {}
        this.textContent = ''
        this.onclick = null
        this.onchange = null
        this.classList = {
            add(){}, remove(){}, toggle(){}, contains: () => false
        }
    }
    setAttribute(name, value){ this.attrs[name] = String(value) }
    getAttribute(name){ return name in this.attrs ? this.attrs[name] : null }
    hasAttribute(name){ return name in this.attrs }
    removeAttribute(name){ delete this.attrs[name] }
    toggleAttribute(name){
        if(name in this.attrs){
            delete this.attrs[name]
            return false
        }
        this.attrs[name] = ''
        return true
    }
    addEventListener(type, fn){ this.listeners[type] = fn }
    appendChild(child){ this.children.push(child); return child }
    replaceChildren(...nodes){
        this.children = nodes
        this.childNodes = this.children
    }
    getElementsByClassName(){ return [] }
    querySelectorAll(){ return [] }
}

function loadSettings({
    shaderSet,
    overlayVisible = false,
    modsToggle = () => Promise.resolve({ ok: true }),
    configSave = () => {},
    dropinMods = []
} = {}){
    const byId = {}
    const calls = {
        overlay: [], handlers: [], toggles: [], errors: [],
        shaderSet: [], modsToggle: [], views: [], configSaves: 0
    }
    // The overlay is modal in the launcher: once shown it stays visible until
    // dismissed, so later failures must not queue another one.
    let overlayUp = overlayVisible
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        addEventListener(){}
    }
    const logger = {
        info(){}, warn(){}, debug(){},
        error: (...args) => calls.errors.push(args)
    }
    const VIEWS = { landing: '#landingContainer', settings: '#settingsContainer' }
    const ctx = {
        document,
        console,
        Imperium: {
            env: { mem: { total: 8 * 1024 ** 3 }, platform: 'win32' },
            onMsftReplyLogin(){},
            onMsftReplyLogout(){},
            shaderSet: (...args) => {
                calls.shaderSet.push(args)
                return shaderSet(...args)
            },
            modsToggle: (...args) => {
                calls.modsToggle.push(args)
                return modsToggle(...args)
            }
        },
        LoggerUtil: { getLogger: () => logger },
        Lang: { queryJS: (key) => key },
        ConfigManager: {
            getSelectedServer: () => 'Romanica',
            getModConfiguration: () => ({ mods: {} }),
            setModConfiguration(){},
            save: () => {
                calls.configSaves++
                return configSave()
            }
        },
        VIEWS,
        getCurrentView: () => VIEWS.settings,
        switchView: (...args) => calls.views.push(args),
        isOverlayVisible: () => overlayUp,
        setOverlayContent: (...args) => calls.overlay.push(args),
        setOverlayHandler: (handler) => calls.handlers.push(handler),
        toggleOverlay: (v) => {
            calls.toggles.push([v])
            overlayUp = v !== false
        }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    ctx.__dropinMods = dropinMods
    vm.runInContext('CACHE_DROPIN_MODS = __dropinMods', ctx)
    return { ctx, byId, calls }
}

function deferred(){
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

function selectShaderpack(byId, fullName){
    const option = new FakeElement()
    option.setAttribute('value', fullName)
    option.setAttribute('selected', '')
    byId.settingsShadersOptions = new FakeElement()
    byId.settingsShadersOptions.childNodes = [option]
}

test('a resolved { ok: false } shaderpack save shows the overlay and logs the detail', async () => {
    const { ctx, byId, calls } = loadSettings({
        shaderSet: () => Promise.resolve({
            ok: false,
            error: { title: 'Invalid request', desc: 'Unknown shaderpack.' }
        })
    })
    ctx.updateShaderpacksVisibility(true)
    selectShaderpack(byId, 'Broken.zip')

    await ctx.saveShaderpackSettings()

    assert.deepStrictEqual(calls.shaderSet, [['Romanica', 'Broken.zip']])
    assert.strictEqual(calls.overlay.length, 1, 'the failure overlay is shown once')
    assert.strictEqual(calls.overlay[0][0], 'settings.shaderpacks.saveFailedTitle')
    assert.strictEqual(calls.overlay[0][1], 'settings.shaderpacks.saveFailedMessage')
    assert.deepStrictEqual(calls.toggles, [[true]])
    assert.strictEqual(calls.errors.length, 1, 'the failure detail is logged')
    assert.match(String(calls.errors[0][1]?.desc), /Unknown shaderpack/)
})

test('a rejected shaderpack save shows the overlay and logs the error', async () => {
    const rejected = Promise.reject(new Error('EACCES: permission denied, open iris.properties'))
    // The old code drops the promise; keep that discarded rejection from
    // failing the whole run so the missing overlay is the reported bug.
    rejected.catch(() => {})
    const { ctx, byId, calls } = loadSettings({ shaderSet: () => rejected })
    ctx.updateShaderpacksVisibility(true)
    selectShaderpack(byId, 'Complementary.zip')

    await ctx.saveShaderpackSettings()

    assert.strictEqual(calls.overlay.length, 1, 'the failure overlay is shown once')
    assert.strictEqual(calls.overlay[0][0], 'settings.shaderpacks.saveFailedTitle')
    assert.strictEqual(calls.overlay[0][1], 'settings.shaderpacks.saveFailedMessage')
    assert.deepStrictEqual(calls.toggles, [[true]])
    assert.strictEqual(calls.errors.length, 1, 'the rejection is logged')
    assert.match(String(calls.errors[0][1]?.message), /EACCES/)
})

test('Done waits for the shaderpack save before leaving settings', async () => {
    const pending = deferred()
    const { ctx, byId, calls } = loadSettings({ shaderSet: () => pending.promise })
    ctx.updateShaderpacksVisibility(true)
    selectShaderpack(byId, 'Complementary.zip')

    const done = byId.settingsNavDone.onclick()
    assert.strictEqual(byId.settingsNavDone.disabled, true, 'Done is disabled while saving')
    assert.deepStrictEqual(calls.views, [], 'settings stays open until the save settles')

    pending.resolve({ ok: true })
    await done

    assert.strictEqual(calls.views.length, 1, 'settings closes after a successful save')
    assert.strictEqual(calls.views[0][1], '#landingContainer')
    assert.strictEqual(byId.settingsNavDone.disabled, false, 'Done is re-enabled')
})

test('a failed shaderpack save keeps settings open and shows the overlay there', async () => {
    const { ctx, byId, calls } = loadSettings({
        shaderSet: () => Promise.resolve({ ok: false, error: { desc: 'Unknown shaderpack.' } })
    })
    ctx.updateShaderpacksVisibility(true)
    selectShaderpack(byId, 'Broken.zip')

    await byId.settingsNavDone.onclick()

    assert.deepStrictEqual(calls.views, [], 'settings does not close on a failed save')
    assert.strictEqual(calls.overlay.length, 1, 'the failure overlay is shown once')
    assert.strictEqual(calls.overlay[0][0], 'settings.shaderpacks.saveFailedTitle')
    assert.strictEqual(byId.settingsNavDone.disabled, false, 'Done is re-enabled after the failure')
})

test('a failed drop-in mod toggle keeps settings open', async () => {
    const pending = deferred()
    const { byId, calls } = loadSettings({
        shaderSet: () => Promise.resolve({ ok: true }),
        modsToggle: () => pending.promise,
        dropinMods: [{ fullName: 'example.jar', disabled: false }]
    })
    // The UI shows the mod disabled while the file on disk is enabled.
    byId['example.jar'] = new FakeElement()

    const done = byId.settingsNavDone.onclick()
    assert.strictEqual(byId.settingsNavDone.disabled, true, 'Done is disabled while saving')
    assert.deepStrictEqual(calls.views, [], 'settings stays open while the toggle is in flight')

    pending.resolve({ ok: false, error: { desc: 'Access denied.' } })
    await done

    assert.deepStrictEqual(calls.modsToggle, [['Romanica', 'example.jar', false]])
    assert.deepStrictEqual(calls.views, [], 'settings does not close when a toggle failed')
    assert.strictEqual(calls.overlay.length, 1, 'the toggle failure is shown')
    assert.strictEqual(calls.overlay[0][0], 'settings.dropinMods.failedToggleTitle')
    assert.strictEqual(byId.settingsNavDone.disabled, false, 'Done is re-enabled after the failure')
})

test('a config save error keeps settings open and reports it', async () => {
    const { byId, calls } = loadSettings({
        shaderSet: () => Promise.resolve({ ok: true }),
        configSave: () => { throw new Error('ENOSPC: no space left on device') }
    })

    await byId.settingsNavDone.onclick()

    assert.deepStrictEqual(calls.views, [], 'settings does not close when the config could not be saved')
    assert.strictEqual(calls.overlay.length, 1, 'the config failure is shown')
    assert.strictEqual(calls.overlay[0][0], 'settings.save.failedTitle')
    assert.strictEqual(byId.settingsNavDone.disabled, false, 'Done is re-enabled after the failure')
    assert.strictEqual(calls.errors.length, 1, 'the config error is logged')
})

test('a successful shaderpack save stays silent', async () => {
    const { ctx, byId, calls } = loadSettings({
        shaderSet: () => Promise.resolve({ ok: true })
    })
    ctx.updateShaderpacksVisibility(true)
    selectShaderpack(byId, 'Complementary.zip')

    await ctx.saveShaderpackSettings()

    assert.deepStrictEqual(calls.shaderSet, [['Romanica', 'Complementary.zip']])
    assert.deepStrictEqual(calls.overlay, [])
    assert.deepStrictEqual(calls.toggles, [])
    assert.deepStrictEqual(calls.errors, [])
})
