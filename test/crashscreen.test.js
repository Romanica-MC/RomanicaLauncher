const test         = require('node:test')
const assert       = require('node:assert')
const fs           = require('fs-extra')
const os           = require('os')
const path         = require('path')
const { EventEmitter } = require('events')

const CrashScreen = require('../app/assets/js/crashscreen')
const CrashGuard  = require('../app/main/crashguard')
const { stubModule } = require('../test-helpers/stubs')

// CrashScreen._show lazily requires configmanager, which loads the real
// electron package (and its real app-data cache) without a stub. These
// tests run with no loaded config, so stub the manager with no getters:
// safe mode then uses the crash-only rule and never resolves real user data.
stubModule(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'configmanager.js'), {})

test('crash summary takes the deepest Caused by line and Fabric provided-by mod', () => {
    const tail = [
        '[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.16.9',
        '[main/ERROR]: Could not execute entrypoint stage \'preLaunch\' due to errors, provided by \'sodium\' at SodiumPreLaunch',
        'java.lang.UnsatisfiedLinkError: Failed to locate library: lwjgl.dll',
        '\tat org.lwjgl.system.Library.loadSystem(Library.java:177)',
        'Caused by: java.lang.RuntimeException: inner failure',
        'Caused by: java.lang.UnsatisfiedLinkError: Failed to locate library: lwjgl.dll'
    ]
    const summary = CrashScreen._parseCrashSummary(tail)

    assert.strictEqual(summary.cause, 'java.lang.UnsatisfiedLinkError: Failed to locate library: lwjgl.dll')
    assert.strictEqual(summary.mod, 'sodium')
})

test('crash summary tolerates logs without a cause or mod', () => {
    const summary = CrashScreen._parseCrashSummary(['[main/INFO]: nothing to see here'])

    assert.strictEqual(summary.cause, null)
    assert.strictEqual(summary.mod, null)
})

test('crash report listing filters non-report files and missing folders', { timeout: 20000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-crashscreen-'))
    t.after(() => fs.remove(workDir))
    const crashDir = path.join(workDir, 'crash-reports')

    // Missing folder: no crash reports.
    assert.deepStrictEqual(CrashScreen._listCrashReports(crashDir), [])

    await fs.ensureDir(crashDir)
    await fs.writeFile(path.join(crashDir, 'crash-2026-10-18_09.30.00-client.txt'), 'old report')
    await fs.writeFile(path.join(crashDir, 'latest.log'), 'not a crash report')

    assert.deepStrictEqual(CrashScreen._listCrashReports(crashDir), ['crash-2026-10-18_09.30.00-client.txt'])
})

test('the crash payload carries the last 50 log lines and the crash-reports folder (issue #2)', { timeout: 20000 }, async (t) => {
    // _show resolves its summary line through the language table.
    require('../app/assets/js/langloader').setupLanguage()
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-crashscreen-dialog-'))
    t.after(() => fs.remove(workDir))
    const crashDir = path.join(workDir, 'crash-reports')
    await fs.ensureDir(crashDir)
    const reportFile = path.join(crashDir, 'crash-2026-10-18_10.00.00-client.txt')
    await fs.writeFile(reportFile, '---- Minecraft Crash Report ----\n')

    const captured = []
    CrashScreen.setDispatch((payload) => captured.push(payload))
    t.after(() => CrashScreen.setDispatch(() => {}))

    const logLines = Array.from({ length: 60 }, (_v, i) => `line-${i}`)
    CrashScreen._show({
        startedAt: Date.now() - 1000,
        shown: false,
        logLines,
        knownCrashFiles: new Set(),
        pollTimer: null,
        mcVersion: '26.3',
        clientVersion: '0.2.0-beta.27'
    }, crashDir, 1)

    assert.strictEqual(captured.length, 1)
    const shown = captured[0].dialogLogTail.split('\n')
    assert.strictEqual(shown.length, 50, 'dialog shows exactly the last 50 lines')
    assert.strictEqual(shown[0], 'line-10')
    assert.strictEqual(shown[49], 'line-59')
    assert.strictEqual(captured[0].crashReportsDir, crashDir)
    assert.strictEqual(captured[0].crashReportPath, reportFile)
})

test('lang keys for the crash overlay resolve', () => {
    const LangLoader = require('../app/assets/js/langloader')
    LangLoader.setupLanguage()

    assert.strictEqual(LangLoader.queryJS('landing.crash.title'), 'The Game Crashed')
    assert.strictEqual(LangLoader.queryJS('landing.crash.copyLogs'), 'Copy Logs')
    assert.strictEqual(LangLoader.queryJS('landing.crash.openCrashReport'), 'Open Crash Report')
    assert.strictEqual(LangLoader.queryJS('landing.crash.providedBy', { mod: 'sodium' }), 'Mod involved: sodium')
    assert.match(LangLoader.queryJS('landing.crash.exited', { code: '1' }), /code 1/)
})

test('the crash payload carries the already-parsed upload fields', { timeout: 20000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-crashscreen-upload-'))
    t.after(() => fs.remove(workDir))
    const crashDir = path.join(workDir, 'crash-reports')
    await fs.ensureDir(crashDir)
    const reportFile = path.join(crashDir, 'crash-2026-10-18_10.00.00-client.txt')
    await fs.writeFile(reportFile, '---- Minecraft Crash Report ----\n'.repeat(200))

    const captured = []
    CrashScreen.setDispatch((payload) => captured.push(payload))
    t.after(() => CrashScreen.setDispatch(() => {}))

    CrashScreen._show({
        startedAt: Date.now() - 1000,
        shown: false,
        logLines: [
            '[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.16.9',
            'provided by \'sodium\' at SodiumPreLaunch',
            'Caused by: java.lang.UnsatisfiedLinkError: Failed to locate library: lwjgl.dll'
        ],
        knownCrashFiles: new Set(),
        pollTimer: null,
        mcVersion: '26.3',
        clientVersion: '0.2.0-beta.8'
    }, crashDir, 1)

    assert.strictEqual(captured.length, 1)
    const upload = captured[0].upload
    assert.strictEqual(upload.cause, 'java.lang.UnsatisfiedLinkError: Failed to locate library: lwjgl.dll')
    assert.strictEqual(upload.mod, 'sodium')
    assert.strictEqual(upload.mcVersion, '26.3')
    assert.strictEqual(upload.clientVersion, '0.2.0-beta.8')
    assert.ok(upload.logTail.includes('Loading Minecraft 26.3'))
    assert.ok(upload.logTail.includes('lwjgl.dll'))
    assert.ok(upload.crashReport.includes('Minecraft Crash Report'))
    assert.ok(Buffer.byteLength(upload.crashReport, 'utf8') <= 64 * 1024)
})

test('the upload payload is scrubbed at the source; local report text stays verbatim', { timeout: 20000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-crashscreen-redact-'))
    t.after(() => fs.remove(workDir))
    const crashDir = path.join(workDir, 'crash-reports')
    await fs.ensureDir(crashDir)

    const captured = []
    CrashScreen.setDispatch((payload) => captured.push(payload))
    t.after(() => CrashScreen.setDispatch(() => {}))

    CrashScreen._show({
        startedAt: Date.now() - 1000,
        shown: false,
        logLines: [
            '[main/INFO]: natives at C:\\Users\\MylesThePro\\AppData\\Roaming\\Romanica\\natives',
            '[main/ERROR]: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
            'Caused by: java.io.FileNotFoundException: C:\\Users\\MylesThePro\\Romanica\\config.json (no such file)',
            '\tat org.lwjgl.system.Library.loadSystem(Library.java:177)'
        ],
        knownCrashFiles: new Set(),
        pollTimer: null,
        mcVersion: '26.3',
        clientVersion: '0.2.0-beta.8'
    }, crashDir, 1)

    assert.strictEqual(captured.length, 1)
    const upload = captured[0].upload
    // Scrubbed at the source: no username, no token anywhere in the payload
    // that is handed toward the upload path.
    const flattened = JSON.stringify(upload)
    assert.ok(!flattened.includes('MylesThePro'), 'upload payload must not carry the username')
    assert.ok(!flattened.includes('eyJhbGciOiJIUzI1NiJ9'), 'upload payload must not carry the bearer JWT')
    assert.ok(upload.cause.includes('C:\\Users\\REDACTED\\Romanica\\config.json'))
    assert.ok(upload.logTail.includes('C:\\Users\\REDACTED\\AppData\\Roaming\\Romanica\\natives'))
    assert.ok(upload.logTail.includes('Authorization: Bearer [REDACTED]'))
    // Diagnostics survive.
    assert.ok(upload.logTail.includes('\tat org.lwjgl.system.Library.loadSystem(Library.java:177)'))
    // The local-only fields (clipboard copy, overlay) keep the verbatim
    // text: nothing leaves the machine with those.
    assert.ok(captured[0].reportText.includes('C:\\Users\\MylesThePro'))
    assert.ok(captured[0].reportText.includes('Caused by: java.io.FileNotFoundException: C:\\Users\\MylesThePro\\Romanica\\config.json'))
})

function fakeChild(){
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    return child
}

// Attach as if the game had spawned ageMs ago, without waiting that long.
function attachBackdated(child, gameDir, ageMs){
    const realNow = Date.now
    const startedAt = realNow() - ageMs
    Date.now = () => startedAt
    try {
        CrashScreen.attach(child, gameDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    } finally {
        Date.now = realNow
    }
}

async function attachCapture(t, prefix){
    require('../app/assets/js/langloader').setupLanguage()
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
    t.after(() => fs.remove(workDir))
    const crashDir = path.join(workDir, 'crash-reports')
    await fs.ensureDir(crashDir)
    const captured = []
    CrashScreen.setDispatch((payload) => captured.push(payload))
    t.after(() => CrashScreen.setDispatch(() => {}))
    return { workDir, crashDir, captured }
}

test('attach shows the crash dialog for a report written after the last poll, on an exit-0 close (issue #42)', { timeout: 20000 }, async (t) => {
    const { workDir, crashDir, captured } = await attachCapture(t, 'imperium-crashscreen-close0-')

    const child = fakeChild()
    CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    // Written between the last 5s poll tick and the close: no tick sees it.
    const reportFile = path.join(crashDir, 'crash-2026-10-18_10.00.00-client.txt')
    await fs.writeFile(reportFile, '---- Minecraft Crash Report ----\n')
    child.emit('close', 0)

    assert.strictEqual(captured.length, 1, 'the late crash report must not be silently missed')
    assert.strictEqual(captured[0].crashReportPath, reportFile)
})

test('attach shows the crash dialog for a fresh report on a non-zero exit past the old 2-minute window (issue #42)', { timeout: 20000 }, async (t) => {
    const { workDir, crashDir, captured } = await attachCapture(t, 'imperium-crashscreen-late-report-')

    const child = fakeChild()
    attachBackdated(child, workDir, 5 * 60 * 1000)
    const reportFile = path.join(crashDir, 'crash-2026-10-18_10.00.00-client.txt')
    await fs.writeFile(reportFile, '---- Minecraft Crash Report ----\n')
    child.emit('close', 1)

    assert.strictEqual(captured.length, 1)
    assert.strictEqual(captured[0].crashReportPath, reportFile)
})

test('attach shows the crash dialog for a non-zero exit 5 minutes after spawn with no report file (issue #42)', { timeout: 20000 }, async (t) => {
    // Slow-PC field report: crash ~15s after joining, typically >2 min after
    // launch. Five minutes is past crashscreen's old window but inside the
    // crash-loop guard's window, which is there to cover exactly this.
    const { workDir, captured } = await attachCapture(t, 'imperium-crashscreen-late-exit-')

    const child = fakeChild()
    attachBackdated(child, workDir, 5 * 60 * 1000)
    child.emit('close', 1)

    assert.strictEqual(captured.length, 1)
    assert.strictEqual(captured[0].crashReportPath, null)
})

test('attach shows the crash dialog exactly once when a fresh report and an early exit coincide (issue #42)', { timeout: 20000 }, async (t) => {
    const { workDir, crashDir, captured } = await attachCapture(t, 'imperium-crashscreen-once-')

    const child = fakeChild()
    CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    await fs.writeFile(path.join(crashDir, 'crash-2026-10-18_10.00.00-client.txt'), '---- Minecraft Crash Report ----\n')
    child.emit('close', 1)
    child.emit('close', 1)

    assert.strictEqual(captured.length, 1)
})

test('a crash shown by the poll is not re-dispatched by the final close check (issue #42)', { timeout: 20000 }, async (t) => {
    const { workDir, crashDir, captured } = await attachCapture(t, 'imperium-crashscreen-poll-once-')

    const child = fakeChild()
    CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    await fs.writeFile(path.join(crashDir, 'crash-2026-10-18_10.00.00-client.txt'), '---- Minecraft Crash Report ----\n')

    // Wait for the 5s poll to be the thing that shows the dialog.
    for(let waited = 0; waited < 9000 && captured.length === 0; waited += 100){
        await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.strictEqual(captured.length, 1, 'the poll shows the dialog')

    child.emit('close', 1)
    assert.strictEqual(captured.length, 1, 'the final close check must not show it again')
})

test('attach stays quiet on a clean exit with no new crash report (issue #42)', { timeout: 20000 }, async (t) => {
    const { workDir, captured } = await attachCapture(t, 'imperium-crashscreen-quiet-0-')

    const child = fakeChild()
    CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    child.emit('close', 0)

    assert.strictEqual(captured.length, 0)
})

test('attach stays quiet on a non-zero exit past the shared early-crash window with no report (issue #42)', { timeout: 20000 }, async (t) => {
    const { workDir, captured } = await attachCapture(t, 'imperium-crashscreen-quiet-late-')

    const child = fakeChild()
    attachBackdated(child, workDir, CrashGuard.EARLY_CRASH_WINDOW_MS + 60 * 1000)
    child.emit('close', 1)

    assert.strictEqual(captured.length, 0)
})

test('attach shows the crash dialog once for a fatal signal exit and clears the poll (issue #104)', { timeout: 20000 }, async (t) => {
    const { workDir, captured } = await attachCapture(t, 'imperium-crashscreen-sigsegv-')

    const child = fakeChild()
    const realSetInterval = global.setInterval
    const realClearInterval = global.clearInterval
    const pollTimers = []
    const clearedTimers = []
    global.setInterval = (fn, ms) => {
        const handle = realSetInterval(fn, ms)
        pollTimers.push(handle)
        return handle
    }
    global.clearInterval = (handle) => {
        clearedTimers.push(handle)
        return realClearInterval(handle)
    }
    t.after(() => {
        global.setInterval = realSetInterval
        global.clearInterval = realClearInterval
        for(const handle of pollTimers){
            realClearInterval(handle)
        }
    })
    try {
        CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    } finally {
        global.setInterval = realSetInterval
    }

    // A native crash or JVM abort on Linux/macOS ends the child with a
    // null exit code and a fatal signal.
    child.emit('close', null, 'SIGSEGV')

    assert.ok(clearedTimers.includes(pollTimers[0]), 'the poll timer must be cleared on a signal exit')
    assert.strictEqual(captured.length, 1, 'a fatal signal must show the crash dialog')
    assert.match(captured[0].reportText, /SIGSEGV/)

    // Exactly once: a repeated close must not dispatch again.
    child.emit('close', null, 'SIGSEGV')
    assert.strictEqual(captured.length, 1)
})

test('attach stays quiet when the game is killed (SIGKILL/SIGTERM) (issue #104)', { timeout: 20000 }, async (t) => {
    const { workDir, captured } = await attachCapture(t, 'imperium-crashscreen-killed-')

    for(const signal of ['SIGKILL', 'SIGTERM']){
        const child = fakeChild()
        CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
        child.emit('close', null, signal)
    }

    assert.strictEqual(captured.length, 0, 'a user-initiated kill is a quit, not a crash')
})

test('attach clears the crash-report poll and checks for a fresh report when the child errors (issue #83)', { timeout: 20000 }, async (t) => {
    const { workDir, crashDir, captured } = await attachCapture(t, 'imperium-crashscreen-error-')

    const child = fakeChild()
    const realSetInterval = global.setInterval
    const realClearInterval = global.clearInterval
    const pollTimers = []
    const clearedTimers = []
    global.setInterval = (fn, ms) => {
        const handle = realSetInterval(fn, ms)
        pollTimers.push(handle)
        return handle
    }
    global.clearInterval = (handle) => {
        clearedTimers.push(handle)
        return realClearInterval(handle)
    }
    t.after(() => {
        global.setInterval = realSetInterval
        global.clearInterval = realClearInterval
        for(const handle of pollTimers){
            realClearInterval(handle)
        }
    })
    try {
        CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    } finally {
        global.setInterval = realSetInterval
    }

    assert.strictEqual(pollTimers.length, 1, 'attach starts exactly one poll timer')

    // A report written just before the failure must still be checked at the
    // moment of the error, exactly like the final close check (issue #42).
    const reportFile = path.join(crashDir, 'crash-2026-10-18_10.00.00-client.txt')
    await fs.writeFile(reportFile, '---- Minecraft Crash Report ----\n')

    // Before the fix, 'error' had no listener (EventEmitter throws) and the
    // poll timer stayed armed forever.
    child.emit('error', new Error('spawn ENOENT'))

    assert.ok(clearedTimers.includes(pollTimers[0]), 'the poll timer must be cleared on a spawn error')
    assert.strictEqual(captured.length, 1, 'a report written before the error is not missed')
    assert.strictEqual(captured[0].crashReportPath, reportFile)
})

test('attach dispatches nothing and clears the poll when the child errors with no fresh crash report (issue #158)', { timeout: 20000 }, async (t) => {
    // No crash-reports folder: a failed spawn wrote no crash report, so
    // there is nothing to show. Null is not an exit code, and 'error' must
    // not be treated as a crash: a dialog here would hide the real launch
    // failure message launchservice reports.
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-crashscreen-error-quiet-'))
    t.after(() => fs.remove(workDir))
    const captured = []
    CrashScreen.setDispatch((payload) => captured.push(payload))
    t.after(() => CrashScreen.setDispatch(() => {}))

    const child = fakeChild()
    const realSetInterval = global.setInterval
    const realClearInterval = global.clearInterval
    const pollTimers = []
    const clearedTimers = []
    global.setInterval = (fn, ms) => {
        const handle = realSetInterval(fn, ms)
        pollTimers.push(handle)
        return handle
    }
    global.clearInterval = (handle) => {
        clearedTimers.push(handle)
        return realClearInterval(handle)
    }
    t.after(() => {
        global.setInterval = realSetInterval
        global.clearInterval = realClearInterval
        for(const handle of pollTimers){
            realClearInterval(handle)
        }
    })
    try {
        CrashScreen.attach(child, workDir, { mcVersion: '26.3', clientVersion: '0.2.0-beta.27' })
    } finally {
        global.setInterval = realSetInterval
    }

    assert.strictEqual(pollTimers.length, 1, 'attach starts exactly one poll timer')

    child.emit('error', new Error('spawn ENOENT'))

    assert.ok(clearedTimers.includes(pollTimers[0]), 'the poll timer must be cleared on a spawn error')
    assert.strictEqual(captured.length, 0, 'no crash dialog without a fresh crash report')
})

test('crashscreen shares the crashguard early-crash window instead of a second constant (issue #42)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'js', 'crashscreen.js'), 'utf8')
    assert.match(src, /crashguard/, 'the window must come from crashguard')
    assert.doesNotMatch(src, /2 \* 60 \* 1000/, 'the old 2-minute window must be gone')
})
// Run one crash through _show, the same path the dialog payload takes.
async function showCrash(t, logLines, exitCode = 1){
    require('../app/assets/js/langloader').setupLanguage()
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-crashscreen-hint-'))
    t.after(() => fs.remove(workDir))
    const crashDir = path.join(workDir, 'crash-reports')
    await fs.ensureDir(crashDir)
    const captured = []
    CrashScreen.setDispatch((payload) => captured.push(payload))
    t.after(() => CrashScreen.setDispatch(() => {}))
    CrashScreen._show({
        startedAt: Date.now() - 1000,
        shown: false,
        logLines,
        knownCrashFiles: new Set(),
        pollTimer: null,
        mcVersion: '26.3',
        clientVersion: '0.2.0-beta.27'
    }, crashDir, exitCode)
    assert.strictEqual(captured.length, 1)
    return captured[0]
}

test('a GLFW/OpenGL context crash gets the driver hint and the safe-mode suggestion (issue #165)', { timeout: 20000 }, async (t) => {
    // Real early failure on old hardware: no "Caused by:" line, the GLFW
    // error only appears in the log, so the hint must read the log tail.
    const payload = await showCrash(t, [
        '[Render thread/ERROR]: Failed to create GLFW window',
        '[Render thread/WARN]: GLFW error 65542: WGL: The driver does not appear to support OpenGL',
        'java.lang.IllegalStateException: GLFW error before init: [0x10008]Failed to create window'
    ])

    assert.match(payload.summary, /graphics driver or GPU/i, 'the dialog says what likely happened')
    assert.match(payload.summary, /Safe Mode/i, 'the dialog suggests safe mode')
    // The raw cause stays for support, in Copy Report and Copy Logs.
    assert.ok(payload.reportText.includes('GLFW error 65542'))
    assert.ok(payload.dialogLogTail.includes('GLFW error 65542'))
})

test('an unsupported OpenGL version gets the driver hint next to the raw cause (issue #165)', { timeout: 20000 }, async (t) => {
    const cause = 'java.lang.RuntimeException: OpenGL 3.2 is not supported by your graphics card'
    const payload = await showCrash(t, [
        '[Render thread/INFO]: OpenGL Version: 2.1',
        '[Render thread/ERROR]: OpenGL 3.2 is not supported by your graphics card',
        `Caused by: ${cause}`
    ])

    assert.match(payload.summary, /graphics driver or GPU/i)
    assert.ok(payload.summary.includes(cause), 'the raw cause stays in the dialog too')
    assert.ok(payload.reportText.includes(cause))
})

test('an out-of-memory crash points at the RAM setting (issue #165)', { timeout: 20000 }, async (t) => {
    const cause = 'java.lang.OutOfMemoryError: Java heap space'
    const payload = await showCrash(t, [
        '[Render thread/ERROR]: Failed to upload texture',
        'java.lang.OutOfMemoryError: Failed to allocate a 16777232 byte allocation',
        `Caused by: ${cause}`
    ])

    assert.match(payload.summary, /out of memory/i, 'the dialog names the memory failure')
    assert.match(payload.summary, /Maximum RAM/i, 'the dialog points at the RAM setting')
    assert.ok(payload.reportText.includes(cause))
})

test('a JVM heap-reservation failure gets the RAM hint, not the graphics hint (issue #209)', { timeout: 20000 }, async (t) => {
    require('../app/assets/js/langloader').setupLanguage()
    // Real JVM startup failure when Max RAM exceeds what the PC can reserve.
    const lines = [
        'Error occurred during initialization of VM',
        'Could not reserve enough space for 3145728KB object heap'
    ]

    assert.strictEqual(
        CrashScreen._hintForCrash(null, lines),
        require('../app/assets/js/langloader').queryJS('landing.crash.hintMemory'),
        'the classifier returns the memory hint for the real JVM heap-reservation error'
    )

    const payload = await showCrash(t, lines)
    assert.match(payload.summary, /Maximum RAM/i, 'the dialog points at the RAM setting')
    assert.doesNotMatch(payload.summary, /graphics driver or GPU/i, 'this is not a graphics failure')
})

test('an insufficient-memory JVM failure gets the RAM hint (issue #209)', { timeout: 20000 }, async (t) => {
    // Real hs_err_pid line when the JVM cannot continue for lack of memory.
    const payload = await showCrash(t, [
        '# There is insufficient memory for the Java Runtime Environment to continue.',
        '# Native memory allocation (malloc) failed to allocate 1048576 bytes for AllocateHeap'
    ])

    assert.match(payload.summary, /Maximum RAM/i, 'the dialog points at the RAM setting')
    assert.doesNotMatch(payload.summary, /graphics driver or GPU/i, 'this is not a graphics failure')
})

test('an unrecognised cause keeps the raw summary exactly as before (issue #165)', { timeout: 20000 }, async (t) => {
    const payload = await showCrash(t, ['Caused by: java.io.FileNotFoundException: mods/sodium.jar'])

    assert.strictEqual(payload.summary, 'java.io.FileNotFoundException: mods/sodium.jar')
})

test('normal OpenGL info lines do not turn an unrelated crash into a GPU hint (issue #165)', { timeout: 20000 }, async (t) => {
    const cause = 'java.lang.NullPointerException: Cannot read the array length'
    const payload = await showCrash(t, [
        '[Render thread/INFO]: OpenGL Vendor: Intel',
        '[Render thread/INFO]: OpenGL Version: 4.6',
        `Caused by: ${cause}`
    ])

    assert.strictEqual(payload.summary, cause)
})

test('a GL_OUT_OF_MEMORY crash gets the graphics hint, not the RAM hint (issue #175)', { timeout: 20000 }, async (t) => {
    // A GPU allocation failure from the OpenGL driver: raising the JVM
    // heap does not fix it, lowering graphics settings or Safe Mode does.
    const payload = await showCrash(t, [
        '[Render thread/ERROR]: OpenGL error: GL_OUT_OF_MEMORY (0x505)',
        'Caused by: java.lang.IllegalStateException: Failed to upload buffer'
    ])

    assert.match(payload.summary, /graphics driver or GPU/i, 'the dialog points at graphics, not RAM')
    assert.doesNotMatch(payload.summary, /Maximum RAM/i, 'the JVM heap setting cannot fix a GPU allocation failure')
})

test('a Java heap OOM keeps the RAM hint even when GL_OUT_OF_MEMORY is also logged (issue #175)', { timeout: 20000 }, async (t) => {
    // The memory check stays first for heap exhaustion: GL errors during
    // startup are a common side effect, but the RAM setting is the fix.
    const cause = 'java.lang.OutOfMemoryError: Java heap space'
    const payload = await showCrash(t, [
        '[Render thread/ERROR]: OpenGL error: GL_OUT_OF_MEMORY (0x505)',
        `Caused by: ${cause}`
    ])

    assert.match(payload.summary, /Maximum RAM/i)
    assert.doesNotMatch(payload.summary, /graphics driver or GPU/i)
})

test('OpenGL context creation failures get the driver hint (issue #175)', { timeout: 20000 }, async (t) => {
    for(const line of ['OpenGL context creation failed', 'Could not create GL context']) {
        await t.test(line, async (t) => {
            const payload = await showCrash(t, [`[Render thread/ERROR]: ${line}`])
            assert.match(payload.summary, /graphics driver or GPU/i, line)
        })
    }
})

test('a bare GL_INVALID_OPERATION during play does not get the GPU hint (issue #175)', { timeout: 20000 }, async (t) => {
    // GL_INVALID_OPERATION happens during normal play and shader
    // compilation; only failure-specific OpenGL phrasings may hint.
    const cause = 'java.lang.NullPointerException: Cannot read the array length'
    const payload = await showCrash(t, [
        '[Render thread/ERROR]: OpenGL error: GL_INVALID_OPERATION (0x502)',
        `Caused by: ${cause}`
    ])

    assert.strictEqual(payload.summary, cause)
})
