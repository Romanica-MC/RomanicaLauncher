/**
 * The Java tab's RAM sliders and the launched JVM must agree.
 *
 * bindMinMaxRam() clamps the stored selection into
 * [distribution minimum, this PC's ceiling] for display only, while
 * processbuilder passed the stored value straight to -Xmx/-Xms, and Done
 * wrote the displayed clamp back over the stored setting. These tests run
 * both sides against the same stored config and compare them.
 *
 * The renderer script has no module exports, so it runs in a vm context with
 * a minimal fake DOM, in the style of test/settings-ram-guidance.test.js.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const { stubModule } = require('../test-helpers/stubs')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')

const SERVER = {
    rawServer: {
        id: 'Romanica',
        minecraftVersion: '26.3',
        javaOptions: { ram: { minimum: 2048, recommended: 4096 } }
    }
}

// Stored config and the slider range both sides resolve. Reset per test.
let stored
let absoluteMax
const absoluteMin = 2

stubModule(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'configmanager.js'), {
    getSelectedServer: () => 'Romanica',
    getAbsoluteMinRAM: (ram) => ram?.minimum != null ? ram.minimum / 1024 : absoluteMin,
    getAbsoluteMaxRAM: () => absoluteMax,
    getMaxRAM: () => stored.maxRAM,
    getMinRAM: () => stored.minRAM,
    setMaxRAM: (_id, value) => { stored.maxRAM = value },
    setMinRAM: (_id, value) => { stored.minRAM = value },
    getJVMOptions: () => [],
    getFullscreen: () => false,
    getAutoConnect: () => true,
    getSkipAutoConnectOnce: () => false,
    setSkipAutoConnectOnce: () => {},
    save: () => {}
})

const ProcessBuilder = require('../app/assets/js/processbuilder')

class FakeElement {
    constructor(tag = 'div'){
        this.tag = tag
        this.tagName = tag.toUpperCase()
        this.attrs = {}
        this.childrenByClass = {}
        this.listeners = {}
        this.style = {}
        this.textContent = ''
        this.onclick = null
        this.onchange = null
        this.onkeydown = null
        this.classList = {
            add(){}, remove(){}, toggle(){},
            contains: (name) => name === 'rangeSlider' && this.attrs.class === 'rangeSlider'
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

function makeSlider(cValue){
    const slider = new FakeElement()
    slider.setAttribute('class', 'rangeSlider')
    slider.setAttribute('cValue', cValue)
    slider.setAttribute('serverDependent', '')
    // Same step as the divs rendered in settings.ejs.
    slider.setAttribute('step', '0.5')
    slider.childrenByClass.rangeSliderBar = [new FakeElement()]
    slider.childrenByClass.rangeSliderTrack = [new FakeElement()]
    return slider
}

function loadSettings(){
    const byId = {}
    const maxSlider = makeSlider('MaxRAM')
    const minSlider = makeSlider('MinRAM')
    byId.settingsMaxRAMRange = maxSlider
    byId.settingsMinRAMRange = minSlider
    const container = new FakeElement()
    container.querySelectorAll = () => [maxSlider, minSlider]
    byId.settingsContainer = container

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
            env: { mem: { total: 4 * 1073741824 }, platform: 'win32' },
            onMsftReplyLogin(){},
            onMsftReplyLogout(){}
        },
        LoggerUtil: { getLogger: () => logger },
        Lang: {
            query: (key) => key,
            queryJS: (key) => key
        },
        ConfigManager: {
            getSelectedServer: () => 'Romanica',
            getAbsoluteMinRAM: (ram) => ram?.minimum != null ? ram.minimum / 1024 : absoluteMin,
            getAbsoluteMaxRAM: () => absoluteMax,
            getMaxRAM: () => stored.maxRAM,
            getMinRAM: () => stored.minRAM,
            setMaxRAM: (_id, value) => { stored.maxRAM = value },
            setMinRAM: (_id, value) => { stored.minRAM = value }
        },
        isOverlayVisible: () => false,
        setOverlayContent(){},
        setOverlayHandler(){},
        toggleOverlay(){}
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId, maxSlider, minSlider }
}

/** Convert a stored RAM value to the sliders' GB units. */
function storedGB(value){
    return value.endsWith('M') ? Number(value.slice(0, -1)) / 1024 : Number.parseFloat(value)
}

/** Load the Java tab for the stored config and return the displayed values. */
function bindSettings(){
    const loaded = loadSettings()
    loaded.maxSlider.setAttribute('value', storedGB(stored.maxRAM))
    loaded.minSlider.setAttribute('value', storedGB(stored.minRAM))
    loaded.ctx.bindMinMaxRam(SERVER)
    loaded.ctx.bindRangeSlider()
    return loaded
}

/** The JVM heap arguments processbuilder produces for the stored config. */
function jvmArgs(){
    const fakeThis = Object.assign(Object.create(ProcessBuilder.prototype), {
        vanillaManifest: { arguments: { jvm: [], game: [] } },
        modManifest: {
            arguments: { jvm: null, game: [] },
            mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient'
        },
        server: SERVER,
        quickConnect: false,
        _processAutoConnectArg: () => {}
    })
    return ProcessBuilder.prototype._constructJVMArguments113.call(fakeThis, [], 'natives')
}

function heapArgs(args){
    return args.filter((arg) => arg.startsWith('-Xmx') || arg.startsWith('-Xms'))
}

test('the Java tab and the launched JVM use the same heap', () => {
    stored = { minRAM: '1G', maxRAM: '8G' }
    absoluteMax = 3

    const { byId } = bindSettings()
    const shownMax = Number(byId.settingsMaxRAMRange.getAttribute('value'))
    const shownMin = Number(byId.settingsMinRAMRange.getAttribute('value'))
    assert.deepStrictEqual([shownMin, shownMax], [1, 3], 'the sliders show the clamped range')

    assert.deepStrictEqual(heapArgs(jvmArgs()), [`-Xmx${shownMax}G`, `-Xms${shownMin}G`],
        'the launch must use the heap the Java tab shows, not the out-of-range stored one')
})

test('Done does not write back a clamp the player never chose', () => {
    stored = { minRAM: '1G', maxRAM: '8G' }
    absoluteMax = 3

    const { ctx } = bindSettings()
    ctx.saveSettingsValues()

    assert.deepStrictEqual(stored, { minRAM: '1G', maxRAM: '8G' },
        'an untouched slider that was only clamped for display must not overwrite the stored setting')
})

test('a slider the player moves is still saved', () => {
    stored = { minRAM: '2G', maxRAM: '6G' }
    absoluteMax = 6

    const { ctx, maxSlider } = bindSettings()
    maxSlider.onkeydown({ key: 'ArrowLeft', preventDefault(){} })
    assert.strictEqual(maxSlider.getAttribute('value'), '5.5')

    // The vm's saveSettingsValues runs through the same ConfigManager stub.
    ctx.saveSettingsValues()
    assert.strictEqual(stored.maxRAM, '5632M', 'a moved slider is saved (fractional GB is stored as MB)')
})

test('the launch never passes -Xms above -Xmx', () => {
    stored = { minRAM: '8G', maxRAM: '4G' }
    absoluteMax = 6

    bindSettings()
    assert.deepStrictEqual(heapArgs(jvmArgs()), ['-Xmx4G', '-Xms4G'])
})

test('the 512M initial heap is not raised to the server minimum on a 4 GB PC', () => {
    stored = { minRAM: '512M', maxRAM: '4G' }
    absoluteMax = 3

    const { byId } = bindSettings()
    assert.strictEqual(Number(byId.settingsMinRAMRange.getAttribute('value')), 0.5)
    assert.deepStrictEqual(heapArgs(jvmArgs()), ['-Xmx3G', '-Xms512M'])
})

test('a custom initial heap below the server minimum is preserved', () => {
    stored = { minRAM: '1G', maxRAM: '4G' }
    absoluteMax = 6

    assert.deepStrictEqual(heapArgs(jvmArgs()), ['-Xmx4G', '-Xms1G'])
})
