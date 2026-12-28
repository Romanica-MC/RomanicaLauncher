/**
 * Mojang logout in settings.js, run in a vm context with a minimal fake
 * DOM (issue #207). The account row must only be removed after
 * AuthManager.removeMojangAccount resolves; on failure the row stays and
 * the player is told the logout failed.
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
        this.removed = false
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
    remove(){ this.removed = true }
}

function deferred(){
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

function loadSettings({ removeMojangAccount, removeMicrosoftAccount }){
    const byId = {}
    const calls = { overlay: [], handlers: [], toggles: [], fadeOuts: [], errors: [], views: [] }
    let msftLogoutReply = () => {}
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        querySelector: () => null,
        addEventListener(){}
    }
    const logger = {
        info(){}, warn(){}, debug(){},
        error: (...args) => calls.errors.push(args)
    }
    const VIEWS = { landing: '#landingContainer', settings: '#settingsContainer', loginOptions: '#loginOptionsContainer', waiting: '#waitingContainer' }
    const parent = new FakeElement()
    parent.setAttribute('uuid', 'mojang-uuid')
    const button = new FakeElement('button')
    button.closest = () => parent
    const ctx = {
        document,
        console,
        $: () => ({
            fadeOut: (ms, cb) => { calls.fadeOuts.push(ms); if(cb != null){ cb() } }
        }),
        Imperium: {
            env: { mem: { total: 8 * 1024 ** 3 }, platform: 'win32' },
            onMsftReplyLogin(){},
            onMsftReplyLogout(fn){ msftLogoutReply = fn }
        },
        MSFT_REPLY_TYPE: { SUCCESS: 'MSFT_AUTH_REPLY_SUCCESS', ERROR: 'MSFT_AUTH_REPLY_ERROR' },
        MSFT_ERROR: { NOT_FINISHED: 'MSFT_AUTH_ERR_NOT_FINISHED' },
        LoggerUtil: { getLogger: () => logger },
        Lang: { queryJS: (key) => key },
        ConfigManager: {
            getAuthAccounts: () => ({
                'mojang-uuid': { uuid: 'mojang-uuid', type: 'mojang' },
                'other-uuid': { uuid: 'other-uuid', type: 'mojang' }
            }),
            getAuthAccount: (uuid) => ({ uuid, type: 'mojang' }),
            getSelectedAccount: () => ({ uuid: 'other-uuid' }),
            getSelectedServer: () => 'Romanica',
            getModConfiguration: () => ({ mods: {} }),
            setModConfiguration(){},
            save(){}
        },
        AuthManager: {
            removeMojangAccount: (uuid) => removeMojangAccount(uuid),
            removeMicrosoftAccount: (uuid) => removeMicrosoftAccount != null ? removeMicrosoftAccount(uuid) : Promise.resolve()
        },
        VIEWS,
        getCurrentView: () => VIEWS.settings,
        switchView: (...args) => calls.views.push(args),
        loginOptionsCancelEnabled(){},
        validateSelectedAccount(){},
        updateSelectedAccount(){},
        isOverlayVisible: () => false,
        setOverlayContent: (...args) => calls.overlay.push(args),
        setOverlayHandler: (h) => calls.handlers.push(h),
        toggleOverlay: (...args) => calls.toggles.push(args)
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId, calls, parent, button, replyMsftLogout: (...args) => msftLogoutReply(...args) }
}

test('the Mojang account row stays put until the removal resolves (issue #207)', async () => {
    const pending = deferred()
    const { ctx, calls, parent, button } = loadSettings({ removeMojangAccount: () => pending.promise })

    const done = ctx.processLogOut(button, false)
    assert.strictEqual(parent.removed, false, 'the row must not vanish while logout is still pending')
    assert.deepStrictEqual(calls.fadeOuts, [], 'no fade-out before the removal resolves')

    pending.resolve()
    await done

    assert.strictEqual(parent.removed, true, 'the row goes away after a successful removal')
    assert.deepStrictEqual(calls.overlay, [], 'no failure message on success')
})

test('a failed Mojang logout keeps the row and says the logout failed (issue #207)', async () => {
    const { ctx, calls, parent, button } = loadSettings({
        removeMojangAccount: async () => { throw { title: 'Nope', desc: 'storage locked' } }
    })

    await ctx.processLogOut(button, false)

    assert.strictEqual(parent.removed, false, 'the row stays when the removal fails')
    assert.deepStrictEqual(calls.fadeOuts, [])
    assert.strictEqual(calls.overlay.length, 1, 'the player is told the logout failed')
    assert.strictEqual(calls.overlay[0][0], 'settings.authAccountLogout.errorTitle')
    assert.strictEqual(calls.overlay[0][1], 'settings.authAccountLogout.errorMessage')
    assert.deepStrictEqual(calls.toggles, [[true]])
})

for(const isLastAccount of [false, true]){
    test(`a failed Microsoft logout returns to settings and reports the failure (last=${isLastAccount})`, async () => {
        const { calls, replyMsftLogout } = loadSettings({
            removeMicrosoftAccount: async () => { throw { title: 'Nope', desc: 'storage locked' } }
        })

        replyMsftLogout('MSFT_AUTH_REPLY_SUCCESS', 'ms-uuid', isLastAccount)
        await new Promise(setImmediate)

        assert.strictEqual(calls.overlay.length, 1, 'the player is told the logout failed')
        assert.strictEqual(calls.overlay[0][0], 'settings.authAccountLogout.errorTitle')
        assert.strictEqual(calls.overlay[0][1], 'settings.authAccountLogout.errorMessage')
        assert.ok(calls.views.some(v => v[1] === '#settingsContainer'), 'the waiting view is left for settings')
        assert.ok(calls.toggles.some(t => t[0] === true), 'the failure overlay opens')
    })
}
