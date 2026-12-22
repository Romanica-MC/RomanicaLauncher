/**
 * Issue #96: the crash-report IPC gate must not reject an over-long
 * `cause` before crashreport.js gets the chance to clamp it. The gate
 * keeps the non-empty check and a loose sanity bound; the endpoint
 * limit is enforced by the module that builds the body.
 */
const test   = require('node:test')
const assert = require('node:assert')
const path   = require('path')

const { sandboxElectron, stubModule, ROOT } = require('../test-helpers/stubs')

const handlers = new Map()
sandboxElectron({
    ipcMain: {
        handle: (channel, fn) => handlers.set(channel, fn),
        on: () => {}
    },
    clipboard: {},
    dialog: {},
    shell: { openPath: async () => '' }
})

const JS = path.join(ROOT, 'app', 'assets', 'js')
stubModule(path.join(JS, 'distromanager.js'), {
    DistroAPI: { getDistribution: async () => null, isDevMode: () => false }
})
stubModule(path.join(JS, 'authmanager.js'), {})
stubModule(path.join(JS, 'dropinmodutil.js'), {})
stubModule(path.join(JS, 'highdetail.js'), { reconcileModConfigs(){} })
stubModule(path.join(ROOT, 'app', 'main', 'launchercore.js'), { configSnapshot: () => ({}) })
stubModule(path.join(ROOT, 'app', 'main', 'launchservice.js'), {})

// The real limits, but a recording upload so no network is touched.
const realCrashReport = require(path.join(ROOT, 'app', 'main', 'crashreport.js'))
let uploaded = null
stubModule(path.join(ROOT, 'app', 'main', 'crashreport.js'), {
    LIMITS: realCrashReport.LIMITS,
    upload: async (fields) => {
        uploaded = fields
        return { ok: true }
    }
})

require('../app/assets/js/langloader').setupLanguage()
const ConfigManager = require('../app/assets/js/configmanager')
ConfigManager.load()
require('../app/main/ipc').register(() => null)

test('the crash-report bridge accepts an over-long cause for clamping (issue #96)', async () => {
    const handler = handlers.get('IMPERIUM_CRASH_REPORT_UPLOAD')
    assert.strictEqual(typeof handler, 'function', 'CRASH_REPORT_UPLOAD handler must be registered')

    const cause = 'x'.repeat(500)
    const result = await handler({}, { cause, logTail: 'log' })

    assert.deepStrictEqual(result, { ok: true }, 'the IPC gate must not reject a long cause')
    assert.strictEqual(uploaded.cause, cause, 'the module receives the whole cause and clamps it')
})

test('the crash-report bridge still rejects an empty cause (issue #96)', async () => {
    const handler = handlers.get('IMPERIUM_CRASH_REPORT_UPLOAD')

    const result = await handler({}, { cause: '', logTail: 'log' })

    assert.strictEqual(result.ok, false)
    assert.match(result.error.desc, /Invalid crash report payload/)
})
