/**
 * Issue #216: the shaderpack picker is keyboard-operable and exposes proper
 * combobox/listbox/option roles and state, while mouse behaviour and the
 * value saved by saveShaderpackSettings() stay unchanged.
 *
 * settings.js has no module exports, so it runs in a vm context with a
 * minimal fake DOM (same style as test/settings-shaderpack-save.test.js).
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')
const ejs    = require('ejs')
const toml   = require('toml')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')
const TEMPLATE = path.resolve(__dirname, '..', 'app', 'settings.ejs')
const CSS = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'css', 'launcher.css'), 'utf8')

class ClassList {
    constructor(){ this.set = new Set() }
    add(name){ this.set.add(name) }
    remove(name){ this.set.delete(name) }
    toggle(name){
        if(this.set.has(name)){
            this.set.delete(name)
            return false
        }
        this.set.add(name)
        return true
    }
    contains(name){ return this.set.has(name) }
}

class FakeElement {
    constructor(tag = 'div', id = ''){
        this.tagName = tag.toUpperCase()
        this.id = id
        this.attrs = {}
        this.children = []
        this.childNodes = this.children
        this.parentNode = null
        this.listeners = {}
        this.style = {}
        this.textContent = ''
        this.disabled = false
        this.onclick = null
        this.onchange = null
        this.classList = new ClassList()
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
    addEventListener(type, fn){ (this.listeners[type] ??= []).push(fn) }
    appendChild(child){
        child.parentNode = this
        this.children.push(child)
        return child
    }
    replaceChildren(...nodes){
        this.children = nodes
        this.childNodes = this.children
        for(const node of nodes){
            node.parentNode = this
        }
    }
    get previousElementSibling(){
        const parent = this.parentNode
        if(parent == null){
            return null
        }
        const idx = parent.children.indexOf(this)
        return idx > 0 ? parent.children[idx - 1] : null
    }
    getElementsByClassName(name){
        const out = []
        const walk = (node) => {
            for(const child of node.children){
                if(child.classList.contains(name)){
                    out.push(child)
                }
                walk(child)
            }
        }
        walk(this)
        return out
    }
    focus(){ this.ownerDocument.activeElement = this }
    querySelectorAll(){ return [] }
}

function loadSettings(){
    const calls = { shaderSet: [], errors: [] }
    const document = {
        activeElement: null,
        getElementById: (id) => (byId[id] ??= new FakeElement('div', id)),
        getElementsByClassName: (name) => name === 'settingsSelectContainer' ? containers : [],
        addEventListener(){},
        createElement: (tag) => {
            const el = new FakeElement(tag)
            el.ownerDocument = document
            return el
        }
    }

    const container = new FakeElement('div')
    container.classList.add('settingsSelectContainer')
    const selectedDiv = new FakeElement('div', 'settingsShadersSelected')
    selectedDiv.classList.add('settingsSelectSelected')
    selectedDiv.setAttribute('role', 'combobox')
    selectedDiv.setAttribute('tabindex', '0')
    selectedDiv.setAttribute('aria-haspopup', 'listbox')
    selectedDiv.setAttribute('aria-expanded', 'false')
    selectedDiv.setAttribute('aria-controls', 'settingsShadersOptions')
    selectedDiv.setAttribute('aria-label', 'Shaderpacks')
    selectedDiv.textContent = 'Select Shaderpack'
    const optionsDiv = new FakeElement('div', 'settingsShadersOptions')
    optionsDiv.classList.add('settingsSelectOptions')
    optionsDiv.setAttribute('role', 'listbox')
    optionsDiv.setAttribute('aria-label', 'Shaderpacks')
    optionsDiv.setAttribute('hidden', '')
    container.appendChild(selectedDiv)
    container.appendChild(optionsDiv)
    container.ownerDocument = document
    selectedDiv.ownerDocument = document
    optionsDiv.ownerDocument = document
    const containers = [container]
    const byId = {
        settingsShadersSelected: selectedDiv,
        settingsShadersOptions: optionsDiv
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
                return Promise.resolve({ ok: true })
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
        setOverlayContent(){},
        setOverlayHandler(){},
        toggleOverlay(){}
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, document, container, selectedDiv, optionsDiv, byId, calls }
}

function press(el, key){
    const event = {
        key,
        defaultPrevented: false,
        stopped: false,
        preventDefault(){ this.defaultPrevented = true },
        stopPropagation(){ this.stopped = true }
    }
    for(const fn of el.listeners.keydown ?? []){
        fn.call(el, event)
    }
    return event
}

function click(el){
    el.onclick?.call(el, { stopPropagation(){}, target: el })
    for(const fn of el.listeners.click ?? []){
        fn.call(el, { stopPropagation(){}, target: el })
    }
    const event = { stopPropagation(){}, target: el }
    for(const fn of el.listeners.click ?? []){
        fn.call(el, event)
    }
}

const PACKS = [
    { fullName: 'OFF', name: 'Off (Default)' },
    { fullName: 'Complementary.zip', name: 'Complementary' },
    { fullName: 'BSL.zip', name: 'BSL' }
]

test('options expose listbox option roles, aria-selected and are focusable (issue #216)', () => {
    const { ctx, optionsDiv } = loadSettings()
    ctx.setShadersOptions(PACKS, 'OFF')

    const options = optionsDiv.children
    assert.strictEqual(options.length, 3)
    for(const opt of options){
        assert.strictEqual(opt.getAttribute('role'), 'option')
        assert.strictEqual(opt.getAttribute('tabindex'), '-1', 'option can take programmatic focus')
        assert.ok(opt.getAttribute('aria-selected') === 'true' || opt.getAttribute('aria-selected') === 'false')
    }
    assert.strictEqual(options[0].getAttribute('aria-selected'), 'true')
    assert.strictEqual(options[1].getAttribute('aria-selected'), 'false')
    assert.strictEqual(options[2].getAttribute('aria-selected'), 'false')
})

test('Enter opens the list, arrows move focus, Escape closes without changing (issue #216)', () => {
    const { ctx, document, selectedDiv, optionsDiv } = loadSettings()
    ctx.setShadersOptions(PACKS, 'OFF')

    press(selectedDiv, 'Enter')
    assert.strictEqual(optionsDiv.hasAttribute('hidden'), false, 'the list opens')
    assert.strictEqual(selectedDiv.getAttribute('aria-expanded'), 'true')
    assert.strictEqual(document.activeElement, optionsDiv.children[0], 'focus moves to the selected option')

    press(document.activeElement, 'ArrowDown')
    assert.strictEqual(document.activeElement, optionsDiv.children[1])
    press(document.activeElement, 'ArrowDown')
    assert.strictEqual(document.activeElement, optionsDiv.children[2])
    press(document.activeElement, 'ArrowDown')
    assert.strictEqual(document.activeElement, optionsDiv.children[0], 'ArrowDown wraps')
    press(document.activeElement, 'ArrowUp')
    assert.strictEqual(document.activeElement, optionsDiv.children[2], 'ArrowUp wraps')

    press(document.activeElement, 'Escape')
    assert.strictEqual(optionsDiv.hasAttribute('hidden'), true, 'Escape closes the list')
    assert.strictEqual(selectedDiv.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(document.activeElement, selectedDiv, 'focus returns to the combobox')
    assert.strictEqual(selectedDiv.textContent, 'Off (Default)', 'Escape does not change the choice')
    assert.strictEqual(optionsDiv.children[0].getAttribute('selected'), '', 'the original option is still selected')
})

test('Space opens and Enter chooses the focused pack; the choice is persisted (issue #216)', async () => {
    const { ctx, document, selectedDiv, optionsDiv, calls } = loadSettings()
    ctx.setShadersOptions(PACKS, 'OFF')
    ctx.updateShaderpacksVisibility(true)

    press(selectedDiv, ' ')
    assert.strictEqual(optionsDiv.hasAttribute('hidden'), false, 'Space opens the list')
    press(document.activeElement, 'ArrowDown')
    assert.strictEqual(document.activeElement, optionsDiv.children[1], 'focus is on Complementary')
    press(document.activeElement, 'Enter')

    assert.strictEqual(optionsDiv.hasAttribute('hidden'), true, 'choosing closes the list')
    assert.strictEqual(selectedDiv.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(document.activeElement, selectedDiv, 'focus returns to the combobox')
    assert.strictEqual(selectedDiv.textContent, 'Complementary', 'the combobox shows the chosen pack')
    assert.strictEqual(optionsDiv.children[1].getAttribute('aria-selected'), 'true')
    assert.strictEqual(optionsDiv.children[1].getAttribute('selected'), '')
    assert.strictEqual(optionsDiv.children[0].getAttribute('aria-selected'), 'false')
    assert.strictEqual(optionsDiv.children[0].hasAttribute('selected'), false)

    ctx.saveShaderpackSettings()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepStrictEqual(calls.shaderSet, [['Romanica', 'Complementary.zip']])
})

test('a keyboard choice of OFF persists OFF (issue #216)', async () => {
    const { ctx, document, selectedDiv, optionsDiv, calls } = loadSettings()
    ctx.setShadersOptions(PACKS, 'Complementary.zip')
    ctx.updateShaderpacksVisibility(true)

    press(selectedDiv, 'Enter')
    press(document.activeElement, 'ArrowUp')
    assert.strictEqual(document.activeElement, optionsDiv.children[0], 'focus moved to OFF')
    press(document.activeElement, ' ')

    assert.strictEqual(selectedDiv.textContent, 'Off (Default)')
    ctx.saveShaderpackSettings()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepStrictEqual(calls.shaderSet, [['Romanica', 'OFF']])
})

test('mouse click still opens and chooses (issue #216)', async () => {
    const { ctx, selectedDiv, optionsDiv, calls } = loadSettings()
    ctx.setShadersOptions(PACKS, 'OFF')
    ctx.updateShaderpacksVisibility(true)

    selectedDiv.onclick({ stopPropagation(){}, target: selectedDiv })
    assert.strictEqual(optionsDiv.hasAttribute('hidden'), false, 'click opens the list')
    assert.strictEqual(selectedDiv.getAttribute('aria-expanded'), 'true')

    click(optionsDiv.children[2])
    assert.strictEqual(optionsDiv.hasAttribute('hidden'), true, 'clicking an option closes the list')
    assert.strictEqual(selectedDiv.textContent, 'BSL')
    assert.strictEqual(optionsDiv.children[2].getAttribute('aria-selected'), 'true')
    ctx.saveShaderpackSettings()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepStrictEqual(calls.shaderSet, [['Romanica', 'BSL.zip']])
})

test('settings.ejs renders the shaderpack picker with combobox/listbox semantics (issue #216)', () => {
    const custom = toml.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'lang', '_custom.toml'), 'utf8'))
    const lang = (key) => {
        const [section, name] = key.split('.')
        return custom.ejs?.[section]?.[name] ?? key
    }
    const html = ejs.render(fs.readFileSync(TEMPLATE, 'utf8'), { lang }, { filename: TEMPLATE })

    const selectedTag = html.match(/<div[^>]*id="settingsShadersSelected"[^>]*>/)[0]
    assert.match(selectedTag, /role="combobox"/)
    assert.match(selectedTag, /tabindex="0"/)
    assert.match(selectedTag, /aria-haspopup="listbox"/)
    assert.match(selectedTag, /aria-expanded="false"/)
    assert.match(selectedTag, /aria-controls="settingsShadersOptions"/)
    assert.match(selectedTag, /aria-label="[^"]+"/)

    const optionsTag = html.match(/<div[^>]*id="settingsShadersOptions"[^>]*>/)[0]
    assert.match(optionsTag, /role="listbox"/)
    assert.match(optionsTag, /aria-label="[^"]+"/)
})

test('the shaderpack picker has visible focus styles (issue #216)', () => {
    assert.match(CSS, /\.settingsSelectSelected:focus[^{]*\{[^}]*outline\s*:/s,
        'the closed combobox has a focus outline')
    assert.match(CSS, /\.settingsSelectOptions div:focus[^{]*\{[^}]*outline\s*:/s,
        'a focused option has a focus outline')
})
