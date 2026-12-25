/**
 * Safe Mode's initial state in settings.js and the hand-off from the crash
 * overlay (issue #194), run in one vm context with a minimal fake DOM: every
 * renderer script shares the window, so this loads both files in page order.
 *
 * When Safe Mode is already active (from an earlier overlay apply or a
 * previous session) the button must offer the restore action and the status
 * must say Safe Mode is on. It used to show the apply label and an empty
 * status until the first click, while that click actually restored the
 * player's graphics options.
 */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SETTINGS_SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')
const CRASHUI_SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'crashui.js'), 'utf8')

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

function loadLauncherUi({
    safeModeActive = false,
    applySafeModeResult = { ok: true, applied: ['highDetailTextures'] }
} = {}){
    const byId = {}
    const calls = { views: [], safeMode: [], toggles: [], configSets: [] }
    const configState = { HighDetailTextures: true, AutoConnect: true }
    const boxes = {
        HighDetailTextures: new FakeElement('input'),
        AutoConnect: new FakeElement('input')
    }
    boxes.HighDetailTextures.checked = true
    boxes.AutoConnect.checked = true
    for(const [cVal, box] of Object.entries(boxes)){
        box.setAttribute('cValue', cVal)
    }
    const settingsContainer = new FakeElement()
    settingsContainer.querySelectorAll = () => Object.values(boxes)
    byId.settingsContainer = settingsContainer
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        querySelector: (sel) => {
            const match = /\[cValue="(\w+)"\]/.exec(sel)
            return match != null ? boxes[match[1]] ?? null : null
        },
        addEventListener(){}
    }
    const logger = { info(){}, warn(){}, debug(){}, error(){} }
    const VIEWS = { landing: '#landingContainer', settings: '#settingsContainer' }
    const ctx = {
        document,
        console,
        setTimeout: () => 0,
        Imperium: {
            env: { mem: { total: 8 * 1024 ** 3 }, platform: 'win32', safeModeActive },
            onMsftReplyLogin(){},
            onMsftReplyLogout(){},
            onCrashReport(){},
            applySafeMode: () => {
                calls.safeMode.push(true)
                return Promise.resolve(applySafeModeResult)
            },
            clipboardWriteText: async () => ({ ok: true }),
            openPath: async () => ({ ok: true }),
            crashReportUpload: async () => ({ ok: true })
        },
        LoggerUtil: { getLogger: () => logger },
        Lang: { queryJS: (key) => key },
        ConfigManager: {
            getSelectedServer: () => 'Romanica',
            getModConfiguration: () => ({ mods: {} }),
            setModConfiguration(){},
            save: () => Promise.resolve(),
            getHighDetailTextures: () => configState.HighDetailTextures,
            getAutoConnect: () => configState.AutoConnect,
            setHighDetailTextures: (v) => { calls.configSets.push(['HighDetailTextures', v]); configState.HighDetailTextures = v },
            setAutoConnect: (v) => { calls.configSets.push(['AutoConnect', v]); configState.AutoConnect = v }
        },
        VIEWS,
        getCurrentView: () => VIEWS.settings,
        switchView: (...args) => calls.views.push(args),
        isOverlayVisible: () => false,
        setOverlayContent(){},
        setOverlayHandler(){},
        toggleOverlay: (...args) => calls.toggles.push(args),
        toggleLaunchArea(){}
    }
    vm.createContext(ctx)
    vm.runInContext(SETTINGS_SRC, ctx)
    vm.runInContext(CRASHUI_SRC, ctx)
    return { ctx, byId, calls, boxes, configState }
}

test('Safe Mode active on load: the button offers restore and the status says so (issue #194)', () => {
    const { ctx, byId } = loadLauncherUi({ safeModeActive: true })
    ctx.setupSafeModeButton()

    assert.strictEqual(byId.settingsSafeModeButton.textContent, 'settings.safeModeRestoreButton',
        'an active Safe Mode must not show the apply label')
    assert.strictEqual(byId.settingsSafeModeStatus.textContent, 'safeModeApplied',
        'the status line must describe the active state, not stay empty')
})

test('Safe Mode inactive on load: the button offers apply and the status is empty (issue #194)', () => {
    const { ctx, byId } = loadLauncherUi({ safeModeActive: false })
    ctx.setupSafeModeButton()

    assert.strictEqual(byId.settingsSafeModeButton.textContent, 'settings.safeModeButton')
    assert.strictEqual(byId.settingsSafeModeStatus.textContent, '')
})

test('restoring from settings puts the apply label back (issue #194)', async () => {
    const { ctx, byId } = loadLauncherUi({
        safeModeActive: true,
        applySafeModeResult: { ok: true, applied: ['restoreOptions'] }
    })
    ctx.setupSafeModeButton()
    assert.strictEqual(byId.settingsSafeModeButton.textContent, 'settings.safeModeRestoreButton')

    await byId.settingsSafeModeButton.onclick()

    assert.strictEqual(byId.settingsSafeModeButton.textContent, 'settings.safeModeButton')
    assert.strictEqual(byId.settingsSafeModeStatus.textContent, 'safeModeRestored')
})

test('applying Safe Mode from the crash overlay updates the settings button (issue #194)', async () => {
    const { ctx, byId } = loadLauncherUi({ safeModeActive: false })
    ctx.setupSafeModeButton()
    ctx.showCrashOverlay({
        summary: 'boom',
        modLine: null,
        reportText: 'report',
        dialogLogTail: 'log line',
        crashReportsDir: '/game/crash-reports',
        crashReportPath: null,
        gameDir: '/game',
        logsDir: '/game/logs',
        upload: {},
        offerSafeMode: true,
        safeModeActive: false
    })

    await byId.crashSafeMode.onclick()

    assert.strictEqual(byId.settingsSafeModeButton.textContent, 'settings.safeModeRestoreButton',
        'settings must reflect Safe Mode applied from the overlay')
    assert.strictEqual(byId.settingsSafeModeStatus.textContent, 'safeModeApplied')
})

test('Safe Mode from the crash overlay reaches the Settings values, so Done keeps them (issue #207)', async () => {
    const { ctx, byId, calls, boxes, configState } = loadLauncherUi({
        safeModeActive: false,
        applySafeModeResult: { ok: true, applied: ['highDetailTextures', 'autoConnect', 'graphicsPreset'], partial: false }
    })
    ctx.setupSafeModeButton()
    for(const box of Object.values(boxes)){
        box.tagName = 'INPUT'
        box.type = 'checkbox'
    }
    ctx.showCrashOverlay({
        summary: 'boom',
        modLine: null,
        reportText: 'report',
        dialogLogTail: 'log line',
        crashReportsDir: '/game/crash-reports',
        crashReportPath: null,
        gameDir: '/game',
        logsDir: '/game/logs',
        upload: {},
        offerSafeMode: true,
        safeModeActive: false
    })

    await byId.crashSafeMode.onclick()

    assert.strictEqual(boxes.HighDetailTextures.checked, false, 'the Settings checkbox shows the Safe Mode value')
    assert.strictEqual(boxes.AutoConnect.checked, false)
    assert.strictEqual(configState.HighDetailTextures, false, 'the renderer config mirror took the Safe Mode value')
    assert.strictEqual(configState.AutoConnect, false)

    // Done writes every checkbox back through the setters; with the boxes
    // synced, that write keeps the Safe Mode values instead of undoing them.
    calls.configSets.length = 0
    ctx.saveSettingsValues()
    assert.deepStrictEqual(calls.configSets, [['HighDetailTextures', false], ['AutoConnect', false]])
    assert.strictEqual(byId.settingsSafeModeButton.textContent, 'settings.safeModeRestoreButton')
})

test('the bootstrap payload reports Safe Mode for the selected server instance (issue #194)', () => {
    const { sandboxElectron } = require('../test-helpers/stubs')
    sandboxElectron()
    const ConfigManager = require('../app/assets/js/configmanager')
    ConfigManager.load()

    const launchercore = require('../app/main/launchercore')
    assert.strictEqual(launchercore.bootstrap().safeModeActive, false,
        'no server selected and no marker: inactive')

    ConfigManager.setSelectedServer('Romanica')
    const instanceDir = path.join(ConfigManager.getInstanceDirectory(), 'Romanica')
    fs.mkdirSync(path.join(instanceDir, '.romanica-safe-mode'), { recursive: true })
    fs.writeFileSync(path.join(instanceDir, '.romanica-safe-mode', 'state.json'),
        JSON.stringify({ version: 1 }))

    assert.strictEqual(launchercore.bootstrap().safeModeActive, true,
        'the selected instance has a Safe Mode marker')

    ConfigManager.setSelectedServer('OtherServer')
    assert.strictEqual(launchercore.bootstrap().safeModeActive, false,
        'another server instance must not leak its Safe Mode state')
})
