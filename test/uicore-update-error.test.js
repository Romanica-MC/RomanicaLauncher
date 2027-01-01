/**
 * The auto-update notification handler in uicore.js together with the real
 * update-tab writer in settings.js, run in a vm context with a minimal fake
 * DOM (the renderer scripts have no module exports), in the style of
 * test/landing-launch-button.test.js.
 *
 * Issue #235: the update tab is written by two different code paths, so a
 * failed or up-to-date check left the previous "update available" version
 * block and release notes on screen. Every state transition must rewrite
 * the whole tab.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const UI_SRC      = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'uicore.js'), 'utf8')
const SETTINGS_SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')

class FakeElement {
    constructor(tag = 'div'){
        this.tag = tag
        this.attrs = {}
        this.children = []
        this.childNodes = this.children
        this.listeners = {}
        this.style = {}
        this.textContent = ''
        this.innerHTML = ''
        this.disabled = false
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

function loadUICore(){
    const byId = {}
    const classLists = new Map()
    const actions = []
    let notification = null

    const settingsTabUpdate = new FakeElement()
    settingsTabUpdate.getElementsByClassName = (name) => {
        if(!classLists.has(name)){
            classLists.set(name, [new FakeElement()])
        }
        return classLists.get(name)
    }
    byId.settingsTabUpdate = settingsTabUpdate

    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        getElementsByClassName: () => [],
        addEventListener(){}
    }

    const ctx = {
        document,
        console,
        isDev: false,
        Lang: { queryJS: (key) => key },
        isPrereleaseVersion: (v) => typeof v === 'string' && v.includes('-'),
        LoggerUtil: { getLogger: () => ({ info(){}, warn(){}, error(){}, debug(){} }) },
        NewsSanitize: { setSanitizedHtml: (el, html) => { el.textContent = html } },
        Imperium: {
            env: { platform: 'win32', arch: 'x64', mem: { total: 8 * 1024 ** 3 } },
            appVersion: () => '0.2.9',
            onDevtoolsOpened(){},
            onAutoUpdateNotification: (callback) => { notification = callback },
            autoUpdateAction: (arg) => { actions.push(arg) },
            openExternal: () => Promise.resolve(),
            onMsftReplyLogin(){},
            onMsftReplyLogout(){}
        },
        ConfigManager: {
            getSelectedServer: () => 'Romanica',
            getModConfiguration: () => ({ mods: {} }),
            setModConfiguration(){},
            save(){}
        },
        $: () => ({ on(){} })
    }
    ctx.window = ctx

    vm.createContext(ctx)
    vm.runInContext(SETTINGS_SRC, ctx)
    vm.runInContext(UI_SRC, ctx)

    const button = byId.settingsUpdateActionButton
    return {
        ctx, button, actions, byId, classLists,
        notify: (arg, info) => notification(arg, info)
    }
}

test('a failed update check re-enables the update button', () => {
    const { button, byId, notify } = loadUICore()

    notify('checking-for-update')
    assert.strictEqual(button.disabled, true, 'the button is disabled while checking')
    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkingForUpdateButton')

    notify('realerror', { code: 'ERR_UPDATER_INVALID_RELEASE_FEED' })

    assert.strictEqual(button.disabled, false, 'the button is enabled again after the error')
    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkForUpdatesButton')
    assert.strictEqual(byId.settingsUpdateTitle.textContent, 'uicore.autoUpdate.checkFailedTitle',
        'the update tab shows the error state')
    assert.strictEqual(byId.settingsUpdateCurrentText.textContent, 'uicore.autoUpdate.checkFailedLine')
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

test('a failed check after "update available" rewrites the whole tab (issue #235)', () => {
    const { button, byId, classLists, notify } = loadUICore()
    const changelog = classLists.get('settingsChangelogContainer')[0]

    notify('update-available', {
        version: '0.3.0',
        releaseName: 'Romanica 0.3.0',
        releaseNotes: '<p>New things</p>'
    })
    assert.strictEqual(byId.settingsUpdateTitle.textContent, 'settings.updates.newReleaseTitle')
    assert.strictEqual(byId.settingsUpdateVersionValue.textContent, '0.3.0')
    assert.strictEqual(byId.settingsUpdateVersionTitle.textContent, 'settings.about.stableReleaseTitle')
    assert.strictEqual(classLists.get('settingsChangelogTitle')[0].textContent, 'Romanica 0.3.0', 'sanity: title written')
    assert.strictEqual(changelog.style.display, null, 'the changelog is shown for an available update')

    notify('checking-for-update')
    notify('realerror', { code: 'ENOTFOUND' })

    assert.strictEqual(byId.settingsUpdateTitle.textContent, 'uicore.autoUpdate.checkFailedTitle')
    assert.strictEqual(byId.settingsUpdateCurrentText.textContent, 'uicore.autoUpdate.checkFailedLine')
    assert.strictEqual(byId.settingsUpdateVersionValue.textContent, '0.2.9',
        'the version block shows the running version again, not the failed-to-fetch one')
    assert.strictEqual(changelog.style.display, 'none', 'the stale release notes are hidden')
    assert.strictEqual(classLists.get('settingsChangelogTitle')[0].textContent, '',
        'the stale release name is cleared')
    assert.strictEqual(classLists.get('settingsChangelogText')[0].textContent, '',
        'the stale release notes are cleared')
    assert.strictEqual(button.disabled, false)
    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkForUpdatesButton')
})

test('"update-not-available" rewrites the whole tab to up to date (issue #235)', () => {
    const { button, byId, classLists, notify } = loadUICore()
    const changelog = classLists.get('settingsChangelogContainer')[0]

    notify('update-available', {
        version: '0.3.0',
        releaseName: 'Romanica 0.3.0',
        releaseNotes: '<p>New things</p>'
    })
    notify('checking-for-update')
    notify('update-not-available')

    assert.strictEqual(byId.settingsUpdateTitle.textContent, 'settings.updates.latestVersionTitle')
    assert.strictEqual(byId.settingsUpdateVersionValue.textContent, '0.2.9')
    assert.strictEqual(changelog.style.display, 'none')
    assert.strictEqual(classLists.get('settingsChangelogTitle')[0].textContent, '')
    assert.strictEqual(classLists.get('settingsChangelogText')[0].textContent, '')
    assert.strictEqual(button.innerHTML, 'settings.updates.checkForUpdatesButton')
    assert.strictEqual(button.disabled, false, 'the button tracks the whole-tab state')
})

test('re-opening Settings re-renders the update tab from the current state (issue #235)', () => {
    const { ctx, button, byId, classLists, notify } = loadUICore()

    notify('update-available', {
        version: '0.3.0',
        releaseName: 'Romanica 0.3.0',
        releaseNotes: '<p>New things</p>'
    })
    notify('checking-for-update')
    notify('realerror', { code: 'ENOTFOUND' })

    // Wipe as if the DOM had been left stale, then re-derive like prepareSettings does.
    byId.settingsUpdateTitle.textContent = 'stale'
    byId.settingsUpdateVersionValue.textContent = '0.3.0'
    classLists.get('settingsChangelogContainer')[0].style.display = null
    classLists.get('settingsChangelogTitle')[0].textContent = 'stale'
    classLists.get('settingsChangelogText')[0].textContent = 'stale'

    ctx.prepareUpdateTab()

    assert.strictEqual(byId.settingsUpdateTitle.textContent, 'uicore.autoUpdate.checkFailedTitle')
    assert.strictEqual(byId.settingsUpdateVersionValue.textContent, '0.2.9')
    assert.strictEqual(classLists.get('settingsChangelogContainer')[0].style.display, 'none')
    assert.strictEqual(classLists.get('settingsChangelogTitle')[0].textContent, '')
    assert.strictEqual(classLists.get('settingsChangelogText')[0].textContent, '')
    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.checkForUpdatesButton')
    assert.strictEqual(button.disabled, false)
})

test('an update that finished downloading stays on Install Now when Settings re-opens (issue #235)', () => {
    const { ctx, button, notify } = loadUICore()

    notify('update-available', { version: '0.3.0', releaseName: 'R', releaseNotes: 'n' })
    notify('update-downloaded', { version: '0.3.0', releaseName: 'R', releaseNotes: 'n' })
    ctx.prepareUpdateTab()

    assert.strictEqual(button.innerHTML, 'uicore.autoUpdate.installNowButton')
    assert.strictEqual(button.disabled, false)
})
