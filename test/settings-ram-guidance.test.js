/**
 * The Java tab's RAM guidance in settings.js, run in a vm context with a
 * minimal fake DOM (the renderer script has no module exports), in the style
 * of test/settings-shaderpack-save.test.js.
 *
 * The slider bounds, the warning and the description must come from one
 * source: the distribution's ram config and this PC's spare-memory ceiling.
 * On a 4 GB PC the ceiling is 3G, so the 4G recommendation is unreachable and
 * the warning has to say the PC is too small, never ask for 4G.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const os     = require('os')
const path   = require('path')
const vm     = require('vm')

const { sandboxElectron } = require('../test-helpers/stubs')
sandboxElectron()
const ConfigManager = require('../app/assets/js/configmanager')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')
const GB  = 1073741824

const SERVER = {
    rawServer: { javaOptions: { ram: { minimum: 2048, recommended: 4096 } } }
}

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

function loadSettings(){
    const byId = {}
    const calls = { warnings: [], descriptions: [] }
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        addEventListener(){}
    }
    const logger = { info(){}, warn(){}, debug(){}, error(){} }
    const ctx = {
        document,
        console,
        Imperium: {
            env: { mem: { total: 8 * GB }, platform: 'win32' },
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
            getAbsoluteMinRAM: (ram) => ConfigManager.getAbsoluteMinRAM(ram),
            getAbsoluteMaxRAM: (ram) => ConfigManager.getAbsoluteMaxRAM(ram)
        },
        isOverlayVisible: () => false,
        setOverlayContent(){},
        setOverlayHandler(){},
        toggleOverlay(){}
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId, calls }
}

function withTotalMem(bytes, fn){
    const realTotal = os.totalmem
    os.totalmem = () => bytes
    try { return fn() } finally { os.totalmem = realTotal }
}

test('a 4 GB PC is told it is too small instead of being asked for an unreachable value', () => {
    const { ctx, byId, calls } = loadSettings()
    // A stored default from the distribution's 4G recommendation.
    byId.settingsMaxRAMRange.setAttribute('value', 4)
    byId.settingsMinRAMRange.setAttribute('value', 2)

    withTotalMem(4 * GB, () => ctx.bindMinMaxRam(SERVER))

    assert.strictEqual(Number(byId.settingsMaxRAMRange.getAttribute('min')), 2)
    assert.strictEqual(Number(byId.settingsMaxRAMRange.getAttribute('max')), 3)
    assert.strictEqual(Number(byId.settingsMaxRAMRange.getAttribute('value')), 3)

    ctx.updateRAMWarning(Number(byId.settingsMaxRAMRange.getAttribute('value')))

    const [warningKey, warningPh] = calls.warnings.at(-1)
    assert.strictEqual(warningKey, 'settings.java.ramTooSmall')
    assert.strictEqual(warningPh.recommended, '4')
    assert.strictEqual(warningPh.max, '3')
    assert.ok(!calls.warnings.some(([key]) => key === 'settings.java.ramBelowRecommended'),
        'the 4 GB PC must not be asked to raise the slider to an unreachable 4G')
    assert.strictEqual(byId.settingsRAMWarning.style.display, 'block')

    const [descKey, descPh] = calls.descriptions.at(-1)
    assert.strictEqual(descKey, 'ejs.settings.memoryDesc')
    assert.strictEqual(descPh.minimum, '2')
    assert.strictEqual(descPh.recommended, warningPh.recommended,
        'the description and the warning quote the same recommendation')
})

for(const [gb, expectedMax] of [[4, 3], [8, 6], [16, 12]]){
    test(`the slider default stays inside [min, max] on a ${gb} GB PC`, () => {
        const { ctx, byId } = loadSettings()
        // A value saved on a bigger PC, or from before the ceiling existed.
        byId.settingsMaxRAMRange.setAttribute('value', 8)
        byId.settingsMinRAMRange.setAttribute('value', 8)

        withTotalMem(gb * GB, () => ctx.bindMinMaxRam(SERVER))

        for(const id of ['settingsMaxRAMRange', 'settingsMinRAMRange']){
            const el = byId[id]
            const min = Number(el.getAttribute('min'))
            const max = Number(el.getAttribute('max'))
            const value = Number(el.getAttribute('value'))
            assert.strictEqual(max, expectedMax)
            assert.ok(min <= value && value <= max, `${id}: ${value} is not in [${min}, ${max}]`)
        }
    })
}

test('8 GB and 16 GB PCs can still reach the recommendation', () => {
    const eight = loadSettings()
    withTotalMem(8 * GB, () => {
        eight.ctx.bindMinMaxRam(SERVER)
        eight.ctx.updateRAMWarning(3)
    })
    const [eightKey, eightPh] = eight.calls.warnings.at(-1)
    assert.strictEqual(eightKey, 'settings.java.ramBelowRecommended')
    assert.strictEqual(eightPh.recommended, '4')
    assert.strictEqual(eight.byId.settingsRAMWarning.style.display, 'block')

    const sixteen = loadSettings()
    withTotalMem(16 * GB, () => {
        sixteen.ctx.bindMinMaxRam(SERVER)
        sixteen.ctx.updateRAMWarning(4)
    })
    assert.strictEqual(sixteen.byId.settingsRAMWarning.style.display, 'none')
    assert.deepStrictEqual(sixteen.calls.warnings, [],
        'a reachable recommendation at the recommended value warns about nothing')
})

test('a 2 GB PC keeps a valid slider range instead of min above max', () => {
    const { ctx, byId } = loadSettings()

    withTotalMem(2 * GB, () => ctx.bindMinMaxRam(SERVER))

    const min = Number(byId.settingsMaxRAMRange.getAttribute('min'))
    const max = Number(byId.settingsMaxRAMRange.getAttribute('max'))
    assert.ok(min <= max, `slider range is inverted: min ${min} > max ${max}`)
    assert.strictEqual(Number(byId.settingsMaxRAMRange.getAttribute('value')), min)
})
