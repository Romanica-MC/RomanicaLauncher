/**
 * The shaderpack save in settings.js, run in a vm context with a minimal
 * fake DOM (the renderer script has no module exports), in the style of
 * test/landing-launch-button.test.js.
 *
 * Both failure modes of Imperium.shaderSet must reach the player:
 * a resolved { ok: false } and a rejected invoke (iris.properties
 * unreadable or unwritable).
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

function loadSettings({ shaderSet, overlayVisible = false }){
    const byId = {}
    const calls = { overlay: [], handlers: [], toggles: [], errors: [], shaderSet: [] }
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        addEventListener(){}
    }
    const logger = {
        info(){}, warn(){}, debug(){},
        error: (...args) => calls.errors.push(args)
    }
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
            }
        },
        LoggerUtil: { getLogger: () => logger },
        Lang: { queryJS: (key) => key },
        ConfigManager: { getSelectedServer: () => 'Romanica' },
        isOverlayVisible: () => overlayVisible,
        setOverlayContent: (...args) => calls.overlay.push(args),
        setOverlayHandler: (handler) => calls.handlers.push(handler),
        toggleOverlay: (...args) => calls.toggles.push(args)
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId, calls }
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
