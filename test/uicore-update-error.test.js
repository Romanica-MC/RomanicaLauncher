/**
 * The auto-update notification handler in uicore.js, run in a vm context
 * with a minimal fake DOM (the renderer script has no module exports), in
 * the style of test/landing-launch-button.test.js.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'uicore.js'), 'utf8')

class FakeElement {
    constructor(){
        this.disabled = false
        this.innerHTML = ''
        this.textContent = ''
        this.style = {}
        this.onclick = null
    }
    setAttribute(name, value){ this[name] = value }
}

function loadUICore(){
    const elements = {
        image_seal_container: new FakeElement(),
        launch_details: new FakeElement(),
        launch_progress: new FakeElement(),
        launch_details_right: new FakeElement(),
        launch_progress_label: new FakeElement(),
        settingsUpdateTitle: new FakeElement(),
        settingsUpdateCurrentText: new FakeElement()
    }
    // Stands in for settingsUpdateActionButton, which settings.js owns.
    const button = new FakeElement()
    const actions = []
    const intervals = new Map()
    let nextIntervalId = 1
    let notification = null

    const ctx = {
        console,
        isDev: false,
        setInterval: (fn, ms) => {
            const id = nextIntervalId++
            intervals.set(id, { fn, ms })
            return id
        },
        clearInterval: (id) => { intervals.delete(id) },
        Lang: { queryJS: (key) => key },
        LoggerUtil: { getLogger: () => ({ info(){}, warn(){}, error(){}, debug(){} }) },
        Imperium: {
            env: { platform: 'win32', arch: 'x64' },
            onDevtoolsOpened(){},
            onAutoUpdateNotification: (callback) => { notification = callback },
            autoUpdateAction: (arg) => { actions.push(arg) },
            openExternal: () => Promise.resolve()
        },
        document: {
            getElementById: (id) => elements[id] ?? null,
            getElementsByClassName: () => [],
            addEventListener(){}
        },
        $: () => ({ on(){} }),
        // The real one in settings.js updates settingsUpdateActionButton.
        settingsUpdateButtonStatus: (text, disabled = false, handler = null) => {
            button.innerHTML = text
            button.disabled = disabled
            if(handler != null){
                button.onclick = handler
            }
        }
    }
    ctx.window = ctx

    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)

    return { button, actions, elements, intervals, notify: (arg, info) => notification(arg, info) }
}

test('a failed update check re-enables the update button', () => {
    const { button, elements, notify } = loadUICore()

    notify('checking-for-update')
    assert.strictEqual(button.disabled, true, 'the button is disabled while checking')
    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkingForUpdateButton')

    notify('realerror', { code: 'ERR_UPDATER_INVALID_RELEASE_FEED' })

    assert.strictEqual(button.disabled, false, 'the button is enabled again after the error')
    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkForUpdatesButton')
    assert.strictEqual(elements.settingsUpdateTitle.textContent, 'uicore.autoUpdate.checkFailedTitle',
        'the update tab shows the error state')
    assert.strictEqual(elements.settingsUpdateCurrentText.textContent, 'uicore.autoUpdate.checkFailedLine')
})

// Every error shape must restore the button, including no error object at all.
for(const [name, info] of [
    ['no error object', undefined],
    ['a null error', null],
    ['a malformed release feed', { code: 'ERR_XML_MISSED_ELEMENT' }],
    ['a network error', { code: 'ENOTFOUND' }]
]){
    test(`a failed update check (${name}) re-enables the update button`, () => {
        const { button, notify } = loadUICore()

        notify('checking-for-update')
        assert.strictEqual(button.disabled, true)

        notify('realerror', info)

        assert.strictEqual(button.disabled, false)
        assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkForUpdatesButton')
    })
}

test('the restored button retries the update check', () => {
    const { button, actions, notify } = loadUICore()

    notify('checking-for-update')
    notify('realerror', { code: 'ENOTFOUND' })
    button.onclick()

    assert.deepStrictEqual(actions, ['checkForUpdate'], 'clicking the button asks for a new check')
    assert.strictEqual(button.disabled, true, 'the retry disables the button while checking')
    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkingForUpdateButton')
})

test('a repeated ready notification keeps a single periodic update check', () => {
    const { notify, intervals } = loadUICore()

    notify('ready')
    notify('ready')

    assert.strictEqual(intervals.size, 1, 'only the newest timer stays active')
})
