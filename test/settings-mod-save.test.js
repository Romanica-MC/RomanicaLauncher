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

function switchInput(checked, formod){
    const input = new FakeElement('input')
    input.checked = checked
    if(formod != null){
        input.setAttribute('formod', formod)
    }
    if(checked){
        input.setAttribute('checked', '')
    }
    return input
}

function loadSettings({ modsToggle, dropinMods = [] } = {}){
    const byId = {}
    const calls = { overlay: [], handlers: [], toggles: [], modsToggle: [] }
    const document = {
        // Find by live id attribute first (a successful toggle renames the
        // row), then fall back to the load-time registry.
        getElementById: (id) => {
            for(const el of Object.values(byId)){
                if(el.getAttribute != null && el.getAttribute('id') === id){
                    return el
                }
            }
            return byId[id] ??= new FakeElement()
        },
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
    // Route [formod='…'] lookups on the mods container to our switches,
    // matched on the live formod attribute like the real DOM.
    const switches = {}
    byId.settingsModsContainer.querySelectorAll = (selector) => {
        const match = /\[(?:formod|remmod)='([^']+)'\]/.exec(selector)
        if(match == null){
            return []
        }
        const attr = selector.includes('remmod') ? 'remmod' : 'formod'
        return Object.values(switches).filter((input) => input.getAttribute(attr) === match[1])
    }
    return { ctx, byId, calls, switches }
}

test('a mod entry with no switch on screen is skipped and the save finishes (issue #207)', () => {
    const { ctx, switches } = loadSettings()
    switches['present-mod'] = switchInput(false, 'present-mod')
    switches['child-mod'] = switchInput(true, 'child-mod')

    const modConf = {
        'gone-mod': true,
        'present-mod': true,
        'bare-mod': { value: true },
        'parent-mod': { value: true, mods: { 'child-mod': false } }
    }

    const saved = ctx._saveModConfiguration(modConf)

    assert.strictEqual(saved['gone-mod'], true, 'the entry without a switch keeps its stored value')
    assert.strictEqual(saved['present-mod'], false, 'the entry with a switch takes the switch state')
    assert.strictEqual(saved['parent-mod'].value, true, 'the parent without a switch keeps its stored value')
    assert.strictEqual(saved['parent-mod'].mods['child-mod'], true, 'submods under a switchless parent are still saved')
    assert.deepStrictEqual(saved['bare-mod'], { value: true }, 'a switchless entry with no submods object is kept as stored')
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
        const row = new FakeElement()
        row.setAttribute('id', name)
        loaded.byId[name] = row
        loaded.switches[name] = switchInput(false, name)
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

test('retrying Done after a partial failure does not re-toggle the mod that worked (review)', async () => {
    let badShouldFail = true
    const { ctx, byId, switches, calls } = dropinScene(async (server, fullName) => {
        if(fullName.startsWith('bad') && badShouldFail){
            return { ok: false, error: { desc: 'Access denied.' } }
        }
        return { ok: true }
    })

    assert.strictEqual(await ctx.saveDropinModConfiguration(), false)
    assert.strictEqual(byId['good.jar'].getAttribute('id'), 'good.jar.disabled',
        'the successful toggle renames the row to the new file name')
    assert.strictEqual(switches['good.jar'].getAttribute('formod'), 'good.jar.disabled')

    badShouldFail = false
    // The player flips the reverted switch off again (the toggle handler
    // clears 'enabled' and unchecks the box), then retries Done.
    byId['bad.jar'].removeAttribute('enabled')
    switches['bad.jar'].checked = false
    calls.modsToggle.length = 0
    assert.strictEqual(await ctx.saveDropinModConfiguration(), true)
    assert.deepStrictEqual(calls.modsToggle, [['Romanica', 'bad.jar', false]],
        'only the previously failed mod is toggled on the retry')
    assert.strictEqual(switches['good.jar'].checked, false, 'the worked toggle keeps its on-disk state')
    assert.strictEqual(switches['bad.jar'].checked, false, 'the retried toggle now matches disk')

    calls.modsToggle.length = 0
    assert.strictEqual(await ctx.saveDropinModConfiguration(), true)
    assert.deepStrictEqual(calls.modsToggle, [], 'a third save is a no-op: every switch matches disk')
})
