/**
 * The RAM sliders as accessible sliders.
 *
 * settings.ejs renders #settingsMaxRAMRange / #settingsMinRAMRange as plain
 * divs and settings.js binds them by hand. They must be focusable sliders with
 * an ARIA value and a name, and Arrow/Home/End must move them through
 * updateRangedSlider so the change handlers (labels, warning, clamping) run
 * exactly as they do for a mouse drag.
 *
 * The renderer script has no module exports, so it runs in a vm context with a
 * minimal fake DOM, in the style of test/settings-ram-guidance.test.js.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const ROOT = path.resolve(__dirname, '..')
const SRC  = fs.readFileSync(path.join(ROOT, 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')
const EJS  = fs.readFileSync(path.join(ROOT, 'app', 'settings.ejs'), 'utf8')

const SERVER = {
    rawServer: { javaOptions: { ram: { minimum: 2048, recommended: 4096 } } }
}

class FakeElement {
    constructor(tag = 'div'){
        this.tag = tag
        this.attrs = {}
        this.childrenByClass = {}
        this.listeners = {}
        this.style = {}
        this.textContent = ''
        this.onclick = null
        this.onchange = null
        this.onkeydown = null
        this.cancelNextDispatch = false
        this.classList = {
            add(){}, remove(){}, toggle(){}, contains: () => false
        }
    }
    setAttribute(name, value){ this.attrs[name] = String(value) }
    getAttribute(name){ return name in this.attrs ? this.attrs[name] : null }
    hasAttribute(name){ return name in this.attrs }
    removeAttribute(name){ delete this.attrs[name] }
    addEventListener(type, fn){ (this.listeners[type] ??= []).push(fn) }
    getElementsByClassName(name){ return this.childrenByClass[name] ?? [] }
    querySelectorAll(){ return [] }
    dispatchEvent(event){
        event.target = this
        if(typeof this.onchange === 'function'){
            this.onchange(event)
        }
        if(this.cancelNextDispatch){
            this.cancelNextDispatch = false
            return false
        }
        return true
    }
}

/** A MouseEvent stand-in: updateRangedSlider constructs one for `change`. */
class FakeMouseEvent {
    constructor(type, init = {}){
        this.type = type
        Object.assign(this, init)
    }
}

function makeSlider(){
    const slider = new FakeElement()
    // Same step as the divs rendered in settings.ejs.
    slider.setAttribute('step', '0.5')
    slider.childrenByClass.rangeSliderBar = [new FakeElement()]
    slider.childrenByClass.rangeSliderTrack = [new FakeElement()]
    return slider
}

function loadSettings(){
    const byId = {}
    const calls = { warnings: [], descriptions: [], keydownPrevented: [] }
    const maxSlider = makeSlider()
    const minSlider = makeSlider()
    byId.settingsMaxRAMRange = maxSlider
    byId.settingsMinRAMRange = minSlider

    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: (name) => (name === 'rangeSlider' ? [maxSlider, minSlider] : []),
        addEventListener(){}
    }
    const logger = { info(){}, warn(){}, debug(){}, error(){} }
    const ctx = {
        document,
        console,
        MouseEvent: FakeMouseEvent,
        Imperium: {
            env: { mem: { total: 8 * 1073741824 }, platform: 'win32' },
            onMsftReplyLogin(){},
            onMsftReplyLogout(){}
        },
        LoggerUtil: { getLogger: () => logger },
        Lang: {
            query(key, placeholders){
                calls.descriptions.push([key, placeholders])
                return key
            },
            queryJS(key, placeholders){
                calls.warnings.push([key, placeholders])
                return key
            }
        },
        ConfigManager: {
            getSelectedServer: () => 'Romanica',
            getAbsoluteMinRAM: () => 2,
            getAbsoluteMaxRAM: () => 6
        },
        isOverlayVisible: () => false,
        setOverlayContent(){},
        setOverlayHandler(){},
        toggleOverlay(){}
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId, calls, maxSlider, minSlider }
}

function press(slider, key){
    let prevented = false
    const event = {
        key,
        preventDefault(){ prevented = true }
    }
    assert.strictEqual(typeof slider.onkeydown, 'function', `no keydown handler on ${slider.attrs['aria-label']}`)
    slider.onkeydown(event)
    return prevented
}

function bindSliders(){
    const loaded = loadSettings()
    // Below the 4G recommendation, so a keyboard change has a warning to update.
    loaded.maxSlider.setAttribute('value', 3)
    loaded.minSlider.setAttribute('value', 2)
    loaded.ctx.bindMinMaxRam(SERVER)
    loaded.ctx.bindRangeSlider()
    return loaded
}

test('both RAM sliders expose slider semantics, a name and a tab stop', () => {
    const expected = [
        ['settingsMaxRAMRange', 'settings.maxRAM'],
        ['settingsMinRAMRange', 'settings.minRAM']
    ]
    for(const [id, langKey] of expected){
        const tag = EJS.split('\n').find((line) => line.includes(`id="${id}"`))
        assert.ok(tag, `${id} is not rendered in settings.ejs`)
        assert.match(tag, /role="slider"/, `${id} has no slider role`)
        assert.match(tag, /tabindex="0"/, `${id} cannot be focused`)
        assert.ok(
            tag.includes(`aria-label="<%- lang('${langKey}') %>"`),
            `${id} has no aria-label from ${langKey}: ${tag}`
        )
    }
})

test('Arrow keys move a slider one step and keep ARIA, the label and the warning in sync', () => {
    const { byId, calls, maxSlider } = bindSliders()

    assert.strictEqual(maxSlider.getAttribute('aria-valuemin'), '2')
    assert.strictEqual(maxSlider.getAttribute('aria-valuemax'), '6')
    assert.strictEqual(maxSlider.getAttribute('aria-valuenow'), '3')

    assert.strictEqual(press(maxSlider, 'ArrowRight'), true, 'the arrow key must not scroll the page')
    assert.strictEqual(maxSlider.getAttribute('value'), '3.5')
    assert.strictEqual(maxSlider.getAttribute('aria-valuenow'), '3.5')
    assert.strictEqual(byId.settingsMaxRAMLabel.textContent, '3.5G')
    assert.strictEqual(calls.warnings.at(-1)[0], 'settings.java.ramBelowRecommended',
        'the max slider still runs the RAM warning')

    press(maxSlider, 'ArrowUp')
    assert.strictEqual(maxSlider.getAttribute('value'), '4')

    press(maxSlider, 'ArrowLeft')
    assert.strictEqual(maxSlider.getAttribute('value'), '3.5')

    press(maxSlider, 'ArrowDown')
    assert.strictEqual(maxSlider.getAttribute('value'), '3')
    assert.strictEqual(maxSlider.getAttribute('aria-valuenow'), '3')
})

test('Home and End jump to the bounds and arrows clamp there', () => {
    const { maxSlider, minSlider } = bindSliders()

    press(maxSlider, 'End')
    assert.strictEqual(maxSlider.getAttribute('value'), '6')
    assert.strictEqual(maxSlider.getAttribute('aria-valuenow'), '6')
    press(maxSlider, 'ArrowRight')
    assert.strictEqual(maxSlider.getAttribute('value'), '6', 'the slider must not overshoot its max')

    press(maxSlider, 'Home')
    assert.strictEqual(maxSlider.getAttribute('value'), '2')
    assert.strictEqual(maxSlider.getAttribute('aria-valuenow'), '2')
    press(maxSlider, 'ArrowLeft')
    assert.strictEqual(maxSlider.getAttribute('value'), '2', 'the slider must not undershoot its min')

    press(minSlider, 'End')
    assert.strictEqual(minSlider.getAttribute('value'), '6')
    press(minSlider, 'Home')
    assert.strictEqual(minSlider.getAttribute('value'), '0.5')
})

test('unhandled keys are left alone', () => {
    const { maxSlider } = bindSliders()
    for(const key of ['Tab', 'a', 'Enter', ' ']){
        assert.strictEqual(press(maxSlider, key), false, `${key} must keep its normal behaviour`)
        assert.strictEqual(maxSlider.getAttribute('value'), '3')
    }
})

test('a cancelled change restores the value and aria-valuenow', () => {
    const { ctx, maxSlider } = bindSliders()

    maxSlider.cancelNextDispatch = true
    ctx.updateRangedSlider(maxSlider, 5, ((5-2)/0.5)*20)

    assert.strictEqual(maxSlider.getAttribute('value'), '3')
    assert.strictEqual(maxSlider.getAttribute('aria-valuenow'), '3')
})
