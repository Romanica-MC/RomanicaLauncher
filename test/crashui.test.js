/**
 * The crash overlay actions in crashui.js, run in a vm context with a
 * minimal fake DOM (the renderer script has no module exports), in the
 * style of test/overlay-selection.test.js.
 */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'crashui.js'), 'utf8')

class FakeElement {
    constructor(){
        this.hidden = false
        this.disabled = false
        this.textContent = ''
        this.onclick = null
    }
}

function loadCrashUi(){
    const byId = {}
    const calls = { openPath: [], clipboard: [] }
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement())
    }
    const ctx = {
        document,
        console,
        setTimeout,
        LoggerUtil: { getLogger: () => ({ error(){}, warn(){} }) },
        Lang: { queryJS: (k) => k },
        Imperium: {
            onCrashReport(){},
            clipboardWriteText: (text) => calls.clipboard.push(text),
            openPath: async (p) => { calls.openPath.push(p); return { ok: true } },
            crashReportUpload: async () => ({ ok: true })
        },
        toggleOverlay(){},
        toggleLaunchArea(){}
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId, calls }
}

function payloadWithReport(crashReportPath){
    return {
        summary: 'boom',
        modLine: null,
        reportText: 'report',
        dialogLogTail: 'log line',
        crashReportsDir: '/game/crash-reports',
        crashReportPath,
        gameDir: '/game',
        logsDir: '/game/logs',
        upload: { cause: 'boom', mod: null, mcVersion: '26.3', clientVersion: '0.2.0-beta.27', logTail: '', crashReport: null }
    }
}

test('Open Crash Report is hidden when this crash wrote no report file (issue #42)', () => {
    const { ctx, byId, calls } = loadCrashUi()
    ctx.showCrashOverlay(payloadWithReport(null))

    const button = byId.crashOpenReport
    assert.strictEqual(button.hidden, true, 'no report was written, so there is nothing to open')
    assert.strictEqual(button.disabled, true)
    assert.deepStrictEqual(calls.openPath, [])
})

test('clicking Open Crash Report with no report written opens nothing (issue #42)', async () => {
    const { ctx, byId, calls } = loadCrashUi()
    ctx.showCrashOverlay(payloadWithReport(null))

    const button = byId.crashOpenReport
    if(button.onclick != null){
        await button.onclick()
    }
    assert.deepStrictEqual(calls.openPath, [], 'must not open a possibly missing crash-reports folder')
})

test('Open Crash Report stays available when a report was written (issue #42)', async () => {
    const { ctx, byId, calls } = loadCrashUi()
    ctx.showCrashOverlay(payloadWithReport('/game/crash-reports/crash-2026-10-18_10.00.00-client.txt'))

    const button = byId.crashOpenReport
    assert.notStrictEqual(button.hidden, true)
    assert.notStrictEqual(button.disabled, true)
    await button.onclick()
    assert.deepStrictEqual(calls.openPath, ['/game/crash-reports'])
})
