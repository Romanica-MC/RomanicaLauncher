/**
 * Auto-update event wiring in the main process. electron-updater is a
 * process-wide singleton while a new renderer window can be opened after the
 * previous one closed (macOS activate), so re-initialising must replace the
 * destination window instead of stacking listeners aimed at a dead one.
 */
const test   = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('events')

const { createAutoUpdaterBridge } = require('../app/main/autoupdate')

function fakeAutoUpdater(){
    return new EventEmitter()
}

function fakeSender(){
    let destroyed = false
    return {
        messages: [],
        isDestroyed: () => destroyed,
        destroy(){ destroyed = true },
        send(...args){ this.messages.push(args) }
    }
}

const ENV = { isDev: false, platform: 'win32', devConfigPath: 'dev-app-update.yml' }

test('re-initialising drives the new window without duplicating listeners', () => {
    const autoUpdater = fakeAutoUpdater()
    const bridge = createAutoUpdaterBridge(autoUpdater)
    const first = fakeSender()
    const second = fakeSender()

    bridge.init({ sender: first }, false, ENV)
    bridge.init({ sender: second }, false, ENV)

    const info = { version: '1.2.3' }
    autoUpdater.emit('update-available', info)

    assert.strictEqual(autoUpdater.listenerCount('update-available'), 1)
    assert.strictEqual(autoUpdater.listenerCount('update-downloaded'), 1)
    assert.strictEqual(autoUpdater.listenerCount('update-not-available'), 1)
    assert.strictEqual(autoUpdater.listenerCount('checking-for-update'), 1)
    assert.strictEqual(autoUpdater.listenerCount('error'), 1)
    assert.deepStrictEqual(first.messages, [], 'the replaced window is not messaged')
    assert.deepStrictEqual(second.messages, [['autoUpdateNotification', 'update-available', info]])
})

test('an event after the window is destroyed is dropped instead of throwing', () => {
    const autoUpdater = fakeAutoUpdater()
    const bridge = createAutoUpdaterBridge(autoUpdater)
    const sender = fakeSender()
    bridge.init({ sender }, false, ENV)
    sender.destroy()

    assert.doesNotThrow(() => autoUpdater.emit('update-not-available', { version: '1.0.0' }))
    assert.doesNotThrow(() => autoUpdater.emit('error', new Error('offline')))
    assert.deepStrictEqual(sender.messages, [])
})

test('init applies prerelease, dev and macOS updater settings', () => {
    const autoUpdater = fakeAutoUpdater()
    const bridge = createAutoUpdaterBridge(autoUpdater)

    bridge.init({ sender: fakeSender() }, true, { isDev: true, platform: 'darwin', devConfigPath: '/tmp/dev-app-update.yml' })

    assert.strictEqual(autoUpdater.allowPrerelease, true)
    assert.strictEqual(autoUpdater.autoInstallOnAppQuit, false)
    assert.strictEqual(autoUpdater.updateConfigPath, '/tmp/dev-app-update.yml')
    assert.strictEqual(autoUpdater.autoDownload, false)
})
