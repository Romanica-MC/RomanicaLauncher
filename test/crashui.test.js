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

function loadCrashUi(options = {}){
    const byId = {}
    const calls = { openPath: [], clipboard: [], safeMode: [] }
    const timers = []
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement())
    }
    const ctx = {
        document,
        console,
        setTimeout: (fn, ms) => {
            timers.push({ fn, ms })
            return timers.length
        },
        LoggerUtil: { getLogger: () => ({ error(){}, warn(){} }) },
        Lang: { queryJS: (k) => k },
        Imperium: {
            onCrashReport(){},
            applySafeMode: () => {
                calls.safeMode.push(true)
                return options.applySafeMode != null ? options.applySafeMode() : Promise.resolve({ ok: true })
            },
            clipboardWriteText: (text) => {
                calls.clipboard.push(text)
                return options.clipboardWriteText != null
                    ? options.clipboardWriteText(text)
                    : Promise.resolve({ ok: true })
            },
            openPath: async (p) => { calls.openPath.push(p); return { ok: true } },
            crashReportUpload: async () => ({ ok: true })
        },
        toggleOverlay(){},
        toggleLaunchArea(){}
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, byId, calls, timers }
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

test('Copy Report says Copied only after the clipboard write resolves (issue #115)', async () => {
    let resolveWrite
    const write = new Promise((resolve) => { resolveWrite = resolve })
    const { ctx, byId, timers } = loadCrashUi({ clipboardWriteText: () => write })
    ctx.showCrashOverlay(payloadWithReport(null))

    const button = byId.crashCopyReport
    const pending = button.onclick()
    assert.notStrictEqual(button.textContent, 'landing.crash.copied',
        'must not claim success while the write is still pending')

    resolveWrite({ ok: true })
    await pending
    assert.strictEqual(button.textContent, 'landing.crash.copied')

    timers[0].fn()
    assert.strictEqual(button.textContent, 'landing.crash.copyReport')
})

test('a rejecting clipboard write shows Copy failed, not Copied, and leaves no unhandled rejection (issue #115)', async () => {
    const unhandled = []
    const onUnhandled = (reason) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
        const { ctx, byId } = loadCrashUi({
            clipboardWriteText: async () => { throw new Error('clipboard locked') }
        })
        ctx.showCrashOverlay(payloadWithReport(null))

        for(const id of ['crashCopyReport', 'crashCopyLogs', 'crashCopyLink']){
            const button = byId[id]
            await button.onclick()
            assert.notStrictEqual(button.textContent, 'landing.crash.copied', `${id} must not claim success`)
            assert.notStrictEqual(button.textContent, 'landing.crash.linkCopied', `${id} must not claim success`)
            assert.strictEqual(button.textContent, 'landing.crash.copyFailed', `${id} must show the failure label`)
        }

        // Give Node a turn to report any rejection that escaped the handlers.
        await new Promise((resolve) => setImmediate(resolve))
        assert.deepStrictEqual(unhandled, [])
    } finally {
        process.off('unhandledRejection', onUnhandled)
    }
})

test('the crash overlay hides the safe-mode offer while Safe Mode is already active (issue #164)', () => {
    const { ctx, byId } = loadCrashUi()
    ctx.showCrashOverlay({ ...payloadWithReport(null), offerSafeMode: true, safeModeActive: true })
    assert.strictEqual(byId.crashSafeMode.hidden, true,
        'a second apply would toggle Safe Mode off, so the offer must be hidden')

    ctx.showCrashOverlay({ ...payloadWithReport(null), offerSafeMode: true, safeModeActive: false })
    assert.strictEqual(byId.crashSafeMode.hidden, false)
})

test('the crash overlay applies safe mode once when offered (issue #164)', async () => {
    const { ctx, byId, calls } = loadCrashUi()
    ctx.showCrashOverlay({ ...payloadWithReport(null), offerSafeMode: true, safeModeActive: false })

    await byId.crashSafeMode.onclick()
    assert.deepStrictEqual(calls.safeMode, [true])
    assert.strictEqual(byId.crashSafeMode.textContent, 'landing.crash.safeModeApplied')
})

test('a partly applied safe mode is never shown as applied', async () => {
    const { ctx, byId } = loadCrashUi({
        applySafeMode: async () => ({ ok: false, applied: ['highDetailTextures', 'autoConnect'], partial: true })
    })
    ctx.showCrashOverlay({ ...payloadWithReport(null), offerSafeMode: true, safeModeActive: false })

    await byId.crashSafeMode.onclick()
    assert.notStrictEqual(byId.crashSafeMode.textContent, 'landing.crash.safeModeApplied')
    assert.strictEqual(byId.crashSafeMode.textContent, 'landing.crash.safeModePartial')
})

test('a refused clipboard write result shows Copy failed (issue #115)', async () => {
    const { ctx, byId } = loadCrashUi({
        clipboardWriteText: async () => ({ ok: false, error: 'clipboard unavailable' })
    })
    ctx.showCrashOverlay(payloadWithReport(null))

    const button = byId.crashCopyLogs
    await button.onclick()
    assert.notStrictEqual(button.textContent, 'landing.crash.copied')
    assert.strictEqual(button.textContent, 'landing.crash.copyFailed')
})
