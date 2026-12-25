/**
 * Mod saving in settings.js, run in a vm context with a minimal fake DOM
 * (issue #207): a stored mod entry with no switch on screen must not
 * crash the save, and a failed drop-in toggle must put that mod's switch
 * back to the state on disk while successful toggles keep theirs.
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
        this.style = {}
        this.textContent = ''
        this.onclick = null
        this.classList = {
            add(){}, remove(){}, toggle(){}, contains: () => false
        }
    }
    setAttribute(name, value){ this.attrs[name] = String(value) }
    getAttribute(name){ return name in this.attrs ? this.attrs[name] : null }
    hasAttribute(name){ return name in this.attrs }
    removeAttribute(name){ delete this.attrs[name] }
    addEventListener(){}
    appendChild(child){ this.children.push(child); return child }
    replaceChildren(...nodes){ this.children = nodes; this.childNodes = this.children }
    getElementsByClassName(){ return [] }
    querySelectorAll(){ return [] }
}

function switchInput(checked){
    const input = new FakeElement('input')
    input.checked = checked
    if(checked){
        input.setAttribute('checked', '')
    }
    return input
}

function loadSettings({ modsToggle, dropinMods = [] } = {}){
    const byId = {}
    const calls = { overlay: [], handlers: [], toggles: [], modsToggle: [] }
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        querySelector: () => null,
        addEventListener(){}
    }
    const logger = { info(){}, warn(){}, debug(){}, error(){} }
    const VIEWS = { landing: '#landingContainer', settings: '#settingsContainer', waiting: '#waitingContainer', loginOptions: '#loginOptionsContainer' }
    const ctx = {
        document,
        console,
        Imperium: {
            env: { mem: { total: 8 * 1024 ** 3 }, platform: 'win32' },
            onMsftReplyLogin(){},
            onMsftReplyLogout(){},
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
            save(){}
        },
        VIEWS,
        getCurrentView: () => VIEWS.settings,
        switchView(){},
        isOverlayVisible: () => false,
        setOverlayContent: (...args) => calls.overlay.push(args),
        setOverlayHandler: (h) => calls.handlers.push(h),
        toggleOverlay: (...args) => calls.toggles.push(args)
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    ctx.__dropinMods = dropinMods
    vm.runInContext('CACHE_DROPIN_MODS = __dropinMods', ctx)
    // Route [formod='…'] lookups on the mods container to our switches.
    const switches = {}
    byId.settingsModsContainer.querySelectorAll = (selector) => {
        const match = /\[formod='([^']+)'\]/.exec(selector)
        const input = match != null ? switches[match[1]] : undefined
        return input != null ? [input] : []
    }
    return { ctx, byId, calls, switches }
}

test('a mod entry with no switch on screen is skipped and the save finishes (issue #207)', () => {
    const { ctx, switches } = loadSettings()
    switches['present-mod'] = switchInput(false)
    switches['child-mod'] = switchInput(true)

    const modConf = {
        'gone-mod': true,
        'present-mod': true,
        'parent-mod': { value: true, mods: { 'child-mod': false } }
    }

    const saved = ctx._saveModConfiguration(modConf)

    assert.strictEqual(saved['gone-mod'], true, 'the entry without a switch keeps its stored value')
    assert.strictEqual(saved['present-mod'], false, 'the entry with a switch takes the switch state')
    assert.strictEqual(saved['parent-mod'].value, true, 'the parent without a switch keeps its stored value')
    assert.strictEqual(saved['parent-mod'].mods['child-mod'], true, 'submods under a switchless parent are still saved')
})

function dropinScene(modsToggle){
    const loaded = loadSettings({
        modsToggle,
        dropinMods: [
            { fullName: 'good.jar', disabled: false },
            { fullName: 'bad.jar', disabled: false }
        ]
    })
    // The player turned both mods off: no enabled attribute, unchecked boxes.
    for(const name of ['good.jar', 'bad.jar']){
        loaded.byId[name] = new FakeElement()
        loaded.switches[name] = switchInput(false)
    }
    return loaded
}

test('a failed drop-in toggle restores that switch to the on-disk state (issue #207)', async () => {
    const { ctx, byId, switches } = dropinScene(async (server, fullName) => {
        return fullName === 'good.jar'
            ? { ok: true }
            : { ok: false, error: { desc: 'Access denied.' } }
    })

    const saved = await ctx.saveDropinModConfiguration()

    assert.strictEqual(saved, false)
    assert.strictEqual(byId['bad.jar'].hasAttribute('enabled'), true,
        'the failed mod goes back to enabled, as on disk')
    assert.strictEqual(switches['bad.jar'].checked, true, 'its checkbox follows')
    assert.strictEqual(byId['good.jar'].hasAttribute('enabled'), false,
        'the toggle that worked keeps its new state')
    assert.strictEqual(switches['good.jar'].checked, false)
})

test('a rejected drop-in toggle also restores that switch (issue #207)', async () => {
    const { ctx, byId, switches } = dropinScene(async (server, fullName) => {
        if(fullName === 'bad.jar'){
            throw new Error('EACCES: permission denied')
        }
        return { ok: true }
    })

    const saved = await ctx.saveDropinModConfiguration()

    assert.strictEqual(saved, false)
    assert.strictEqual(byId['bad.jar'].hasAttribute('enabled'), true)
    assert.strictEqual(switches['bad.jar'].checked, true)
    assert.strictEqual(byId['good.jar'].hasAttribute('enabled'), false)
    assert.strictEqual(switches['good.jar'].checked, false)
})
