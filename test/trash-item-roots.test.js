/**
 * Issue #108: TRASH_ITEM accepted the instance, modstore and launcher
 * roots themselves. One renderer call could bin every instance (worlds,
 * saves, options.txt, player mods) or the whole launcher profile.
 * A root is a container, never a trashable item: only paths strictly
 * below a root are allowed.
 *
 * The handler is registered in index.js, so this test loads the real
 * entry point with the surrounding startup stubbed out and drives the
 * handler that was actually registered.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const path   = require('path')

const { sandboxElectron, stubModule, ROOT } = require('../test-helpers/stubs')

const handlers = new Map()
const trashed = []

const { userData } = sandboxElectron({
    ipcMain: {
        handle: (channel, fn) => handlers.set(channel, fn),
        on: () => {}
    },
    Menu: {},
    BrowserWindow: class {},
    shell: {
        trashItem: async (target) => { trashed.push(target) },
        openExternal: async () => {}
    }
})

// index.js touches the app lifecycle at require time; none of it is
// needed to register the shell handlers.
const electron = require('electron')
electron.app.on = () => {}
electron.app.setPath = () => {}
electron.app.quit = () => {}
electron.app.disableHardwareAcceleration = () => {}

stubModule('electron-updater', { autoUpdater: { on(){} } })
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
    notifyDistroReady: () => {}
})

require('../app/assets/js/langloader').setupLanguage()
const ConfigManager = require('../app/assets/js/configmanager')
ConfigManager.load()
stubModule(path.join(ROOT, 'app', 'main', 'launchercore.js'), { ConfigManager })

require('../index.js')

const trash = (target) => handlers.get('TRASH_ITEM')({}, target)

test('TRASH_ITEM refuses the instance, modstore and launcher roots (issue #108)', async (t) => {
    assert.strictEqual(typeof handlers.get('TRASH_ITEM'), 'function', 'TRASH_ITEM handler must be registered')

    const roots = [
        ['instance', ConfigManager.getInstanceDirectory()],
        ['modstore', path.join(ConfigManager.getCommonDirectory(), 'modstore')],
        ['launcher', ConfigManager.getLauncherDirectory()]
    ]

    for(const [name, root] of roots){
        await t.test(`${name} root: ${root}`, async () => {
            await fs.ensureDir(root)
            trashed.length = 0

            const result = await trash(root)

            assert.strictEqual(result.result, false, `the ${name} root must be rejected`)
            assert.deepStrictEqual(trashed, [], `the ${name} root must never reach shell.trashItem`)
        })
    }
})

test('TRASH_ITEM still trashes a specific file inside an instance (issue #108)', async () => {
    const modFile = path.join(ConfigManager.getInstanceDirectory(), 'Romanica', 'mods', 'player-mod.jar')
    await fs.outputFile(modFile, 'player-added mod')
    trashed.length = 0

    const result = await trash(modFile)

    assert.strictEqual(result.result, true, 'a file below a root stays trashable')
    assert.deepStrictEqual(trashed, [modFile], 'exactly the requested file is trashed')
})

test('TRASH_ITEM still refuses a path outside every root', async () => {
    trashed.length = 0

    const result = await trash(path.join(userData, '..', 'outside.txt'))

    assert.strictEqual(result.result, false)
    assert.deepStrictEqual(trashed, [])
})
