/**
 * Issue #236: "Install Now" must run the downloaded update without asking
 * anything — a silent NSIS install that restarts the launcher afterwards —
 * instead of the assisted installer's install-mode page.
 *
 * The autoUpdateAction handler is registered in index.js, so this test loads
 * the real entry point with the surrounding startup stubbed out and drives
 * the handler that was actually registered.
 */
const test   = require('node:test')
const assert = require('node:assert')
const path   = require('path')

const { sandboxElectron, stubModule, ROOT } = require('../test-helpers/stubs')

const listeners = new Map()
const quitAndInstallCalls = []

sandboxElectron({
    ipcMain: {
        handle: () => {},
        on: (channel, fn) => listeners.set(channel, fn)
    },
    Menu: {},
    BrowserWindow: class {},
    shell: {
        trashItem: async () => {},
        openExternal: async () => {}
    }
})

// index.js touches the app lifecycle at require time; none of it is
// needed to register the update action handler.
const electron = require('electron')
electron.app.on = () => {}
electron.app.setPath = () => {}
electron.app.quit = () => {}
electron.app.disableHardwareAcceleration = () => {}

stubModule('electron-updater', {
    autoUpdater: {
        on(){},
        quitAndInstall(...args){ quitAndInstallCalls.push(args) }
    }
})
stubModule('ejs-electron', { data: () => {} })
stubModule('helios-core', {
    LoggerUtil: { getLogger: () => ({ info(){}, warn(){}, error(){}, debug(){} }) }
})
stubModule(path.join(ROOT, 'app', 'main', 'singleinstance.js'), {
    acquireSingleInstanceLock: () => false
})
stubModule(path.join(ROOT, 'app', 'main', 'processguard.js'), {
    installProcessGuards: () => {}
})
stubModule(path.join(ROOT, 'app', 'main', 'launchservice.js'), {})
stubModule(path.join(ROOT, 'app', 'main', 'ipc.js'), {
    register: () => {},
    notifyDevtoolsOpened: () => {},
    notifyDistroReady: () => {},
    emitLaunchEvent: () => {}
})
stubModule(path.join(ROOT, 'app', 'main', 'userdatamigration.js'), { init: () => {} })

require('../app/assets/js/langloader').setupLanguage()
const ConfigManager = require('../app/assets/js/configmanager')
ConfigManager.load()
stubModule(path.join(ROOT, 'app', 'main', 'launchercore.js'), { ConfigManager })

require('../index.js')

test('Install Now runs the update silently and restarts the launcher (issue #236)', () => {
    const action = listeners.get('autoUpdateAction')
    assert.strictEqual(typeof action, 'function', 'autoUpdateAction handler must be registered')

    action({ sender: { send(){} } }, 'installUpdateNow')

    assert.strictEqual(quitAndInstallCalls.length, 1, 'the downloaded update is installed once')
    assert.deepStrictEqual(quitAndInstallCalls[0], [true, true],
        'isSilent=true skips the assisted installer pages (including the install-mode page) and isForceRunAfter=true restarts the launcher')
})
