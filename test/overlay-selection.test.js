/**
 * The account and server pickers in overlay.js, run in a vm context with
 * a minimal fake DOM (the renderer script has no module exports).
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'overlay.js'), 'utf8')

class FakeElement {
    constructor(tag = 'div', attrs = {}){
        this.tag = tag
        this.attrs = Object.assign({}, attrs)
        this.children = []
        this.listeners = {}
        this.style = {}
    }
    setAttribute(k, v){ this.attrs[k] = String(v) }
    getAttribute(k){ return k in this.attrs ? this.attrs[k] : null }
    hasAttribute(k){ return k in this.attrs }
    removeAttribute(k){ delete this.attrs[k] }
    appendChild(c){ this.children.push(c); return c }
    replaceChildren(...nodes){
        this.children = nodes.flatMap(n => n instanceof FakeFragment ? n.children : [n])
    }
    addEventListener(type, fn){ this.listeners[type] = fn }
    getElementsByClassName(cls){
        const matches = []
        for(const child of this.children){
            if(child.attrs.class === cls){
                matches.push(child)
            }
            matches.push(...child.getElementsByClassName(cls))
        }
        return matches
    }
    click(){
        if(typeof this.onclick === 'function'){
            this.onclick()
        }
        if(typeof this.listeners.click === 'function'){
            this.listeners.click()
        }
    }
}

class FakeFragment extends FakeElement {}

function loadOverlay({ accounts, selectedAccount, servers = [], selectedServer = null }){
    const byId = {}
    const docListeners = {}
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement('div', { id })),
        getElementsByClassName: (cls) => Object.values(byId)
            .flatMap(el => el.children)
            .filter(el => el.attrs.class === cls),
        createDocumentFragment: () => new FakeFragment(),
        addEventListener(type, fn){ (docListeners[type] ??= []).push(fn) },
        removeEventListener(type, fn){ docListeners[type] = (docListeners[type] ?? []).filter(f => f !== fn) },
        activeElement: { blur(){} },
        dispatchKeydown(key){
            for(const fn of [...(docListeners.keydown ?? [])]){
                fn({ key })
            }
        }
    }
    const calls = { updateSelectedServer: [], setSelectedAccount: [], refreshServerStatus: [] }
    const ctx = {
        document,
        RenderUtil: {
            el: (tag, attrs, text) => Object.assign(new FakeElement(tag, attrs), { text }),
            buildServerListingChildren: () => []
        },
        ConfigManager: {
            getAuthAccounts: () => accounts,
            getSelectedAccount: () => accounts[selectedAccount],
            getSelectedServer: () => selectedServer,
            setSelectedAccount: (uuid) => { calls.setSelectedAccount.push(uuid); return accounts[uuid] },
            save(){}
        },
        DistroAPI: {
            getDistribution: async () => ({
                servers,
                getServerById: (id) => servers.find(s => s.rawServer.id === id)
            })
        },
        Lang: { queryJS: (k) => k },
        updateSelectedServer: (s) => calls.updateSelectedServer.push(s),
        refreshServerStatus: (...args) => calls.refreshServerStatus.push(args),
        $: () => ({
            fadeOut(duration, callback){
                if(typeof duration === 'function'){
                    callback = duration
                }
                if(callback){
                    callback()
                }
                return this
            },
            fadeIn(duration, callback){
                if(typeof duration === 'function'){
                    callback = duration
                }
                if(callback){
                    callback()
                }
                return this
            },
            show(){ return this },
            hide(){ return this },
            attr(){ return this },
            removeAttr(){ return this },
            parent(){ return this },
            children(){ return this }
        }),
        console
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, document, calls, byId }
}

const ACCOUNTS = {
    aaaa: { uuid: 'aaaa', displayName: 'Marcus' },
    bbbb: { uuid: 'bbbb', displayName: 'Livia' },
    cccc: { uuid: 'cccc', displayName: 'Titus' }
}

test('the account picker preselects the selected account, not the first one', () => {
    const { ctx, byId } = loadOverlay({ accounts: ACCOUNTS, selectedAccount: 'bbbb' })
    ctx.prepareAccountSelectionList()
    const listings = byId.accountSelectListScrollable.children
    const preselected = listings.filter(l => l.hasAttribute('selected')).map(l => l.getAttribute('uuid'))
    assert.deepStrictEqual(preselected, ['bbbb'])
})

test('the account picker falls back to the first account when none is selected', () => {
    const { ctx, byId } = loadOverlay({ accounts: ACCOUNTS, selectedAccount: null })
    ctx.prepareAccountSelectionList()
    const preselected = byId.accountSelectListScrollable.children.filter(l => l.hasAttribute('selected'))
    assert.strictEqual(preselected.length, 1)
    assert.strictEqual(preselected[0].getAttribute('uuid'), 'aaaa')
})

test('server confirm with nothing selected falls back to the first listing', async () => {
    const servers = [{ rawServer: { id: 'Romanica' } }, { rawServer: { id: 'Other' } }]
    const { ctx, byId, calls } = loadOverlay({ accounts: ACCOUNTS, selectedAccount: 'aaaa', servers, selectedServer: null })
    ctx.toggleOverlay = () => {}
    await ctx.prepareServerSelectionList()
    assert.strictEqual(byId.serverSelectListScrollable.children.filter(l => l.hasAttribute('selected')).length, 0)

    await byId.serverSelectConfirm.listeners.click()
    assert.strictEqual(calls.updateSelectedServer.length, 1)
    assert.strictEqual(calls.updateSelectedServer[0].rawServer.id, 'Romanica')
    assert.deepStrictEqual(calls.refreshServerStatus, [[true]],
        'the fallback selection refreshes the status like a listed selection')
})

test('cancelling the account picker rebinds Enter and Escape to the overlay content', () => {
    const { ctx, byId, document } = loadOverlay({ accounts: ACCOUNTS, selectedAccount: 'aaaa' })

    // Mirror overlay.ejs: each content div owns its keybind buttons.
    const overlayContent = document.getElementById('overlayContent')
    const accountSelectContent = document.getElementById('accountSelectContent')
    const overlayEnter = overlayContent.appendChild(new FakeElement('button', { class: 'overlayKeybindEnter' }))
    const overlayEsc = overlayContent.appendChild(new FakeElement('button', { class: 'overlayKeybindEsc' }))
    byId.accountSelectConfirm.setAttribute('class', 'overlayKeybindEnter')
    byId.accountSelectCancel.setAttribute('class', 'overlayKeybindEsc')
    accountSelectContent.appendChild(byId.accountSelectConfirm)
    accountSelectContent.appendChild(byId.accountSelectCancel)

    let overlayEnterClicks = 0
    let overlayEscClicks = 0
    let accountConfirmClicks = 0
    overlayEnter.onclick = () => overlayEnterClicks++
    overlayEsc.onclick = () => overlayEscClicks++
    byId.accountSelectConfirm.listeners.click = () => accountConfirmClicks++

    // The validation overlay opens dismissable, then its dismiss button swaps
    // in the account picker and rebinds the keys to it (uibinder.js).
    ctx.toggleOverlay(true, true)
    ctx.bindOverlayKeys(true, 'accountSelectContent', true)

    byId.accountSelectCancel.listeners.click()
    document.dispatchKeydown('Enter')
    document.dispatchKeydown('Escape')

    assert.strictEqual(accountConfirmClicks, 0, 'Enter must not confirm the hidden account picker')
    assert.strictEqual(overlayEnterClicks, 1, 'Enter must act on the overlay content')
    assert.strictEqual(overlayEscClicks, 1, 'Escape must act on the overlay content')
})
