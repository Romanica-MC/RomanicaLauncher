/**
 * Issue #111: startup hung on the loading spinner when the selected account
 * had been removed (its sign-in tokens were sealed on another PC) while other
 * accounts remained. openSealedTokens() leaves selectedAccount null, and
 * populateAuthAccounts() in settings.js threw on the missing account.
 *
 * settings.js is a bare renderer script with no exports, so it runs in a vm
 * with a fake DOM, in the style of test/crashui.test.js.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')

class FakeElement {
    constructor(){
        this.classList = { contains: () => false, add(){}, remove(){}, toggle(){} }
        this.style = {}
        this.children = []
        this.onclick = null
        this.onchange = null
        this.onscroll = null
    }
    addEventListener(){}
    setAttribute(){}
    getAttribute(){ return null }
    hasAttribute(){ return false }
    removeAttribute(){}
    toggleAttribute(){}
    appendChild(child){ this.children.push(child) }
    replaceChildren(...children){ this.children = children }
    getElementsByClassName(){ return [new FakeElement()] }
    querySelectorAll(){ return [] }
    querySelector(){ return new FakeElement() }
    closest(){ return new FakeElement() }
    remove(){}
}

function loadSettings({ accounts, selected }){
    const byId = {}
    const calls = { selected: [], saved: 0 }
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        createDocumentFragment: () => new FakeElement(),
        addEventListener(){}
    }
    const ctx = {
        document,
        console,
        setTimeout,
        clearTimeout,
        updateSelectedAccount(){},
        Imperium: {
            env: { mem: { total: 8 * 1024 ** 3 } },
            onMsftReplyLogin(){},
            onMsftReplyLogout(){}
        },
        LoggerUtil: { getLogger: () => ({ info(){}, warn(){}, error(){}, debug(){} }) },
        Lang: { queryJS: (key) => key },
        RenderUtil: { el: () => new FakeElement() },
        ConfigManager: {
            getAuthAccounts: () => accounts,
            getSelectedAccount: () => accounts[selected],
            setSelectedAccount: (uuid) => {
                calls.selected.push(uuid)
                selected = uuid
                return accounts[uuid]
            },
            save: () => { calls.saved++ }
        }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, calls, selected: () => selected }
}

const FIRST  = '11111111111111111111111111111111'
const SECOND = '22222222222222222222222222222222'

test('a removed selected account falls back to the first remaining account (#111)', () => {
    const accounts = {
        [FIRST]:  { uuid: FIRST,  displayName: 'First',  type: 'microsoft' },
        [SECOND]: { uuid: SECOND, displayName: 'Second', type: 'microsoft' }
    }
    const { ctx, calls, selected } = loadSettings({ accounts, selected: null })

    assert.doesNotThrow(() => ctx.populateAuthAccounts(),
        'startup must not throw when the selected account was removed')

    assert.strictEqual(selected(), FIRST, 'the first remaining account becomes selected')
    assert.deepStrictEqual(calls.selected, [FIRST])
    assert.strictEqual(calls.saved, 1, 'the fallback selection is persisted')
})
