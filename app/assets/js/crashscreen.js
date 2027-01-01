/**
 * crashscreen.js — crash report watcher for the launched game process.
 *
 * The launcher used to log "Exited with code" and move on, leaving the
 * player with a silently closed game. This module watches the game
 * process ProcessBuilder spawned and detects a crash when:
 *
 *   - the process exits non-zero within the first EARLY_CRASH_WINDOW_MS
 *     (a launch that dies that fast is a crash, not a quit), OR
 *   - a new file appears under the instance's crash-reports/ directory
 *     during the session (the game wrote a crash report).
 *
 * This module runs in the main process: it collects the log tail, parses
 * the crash summary and builds the clipboard report, then hands a plain
 * payload to the renderer, which owns the overlay DOM (see
 * app/assets/js/scripts/crashui.js). Nothing from the game log is ever
 * interpreted as HTML; the renderer attaches every value as text.
 */
const fs     = require('fs-extra')
const path   = require('path')
const { LoggerUtil } = require('helios-core')
const Lang   = require('./langloader')
const { redactText } = require('../../main/redact')
const CrashGuard     = require('../../main/crashguard')
const OptionsPreset  = require('./optionspreset')

const logger = LoggerUtil.getLogger('CrashScreen')

// Non-zero exits within this window of the spawn count as crashes. Shared
// with the crash-loop guard (issue #42): its window covers startup, joining
// and the first minutes of loading on a slow PC, so the dialog and the
// guard must agree on what "early" means.
const EARLY_CRASH_WINDOW_MS = CrashGuard.EARLY_CRASH_WINDOW_MS
/** How often crash-reports/ is polled for new files. */
const CRASH_REPORT_POLL_MS = 5000
/** Game log lines kept for the cause parse and the clipboard report. */
const TAIL_LINES = 300
/** Game log lines shown in the crash dialog itself (issue #2). */
const DIALOG_TAIL_LINES = 50
/** Maximum bytes of a crash report file appended to the clipboard. */
const CRASH_FILE_CLIPBOARD_LIMIT = 16 * 1024
/** Maximum bytes of the crash report file handed to the upload endpoint. */
const CRASH_FILE_UPLOAD_LIMIT = 64 * 1024
/**
 * Signals that mean the game died on its own (native crash, JVM abort),
 * not that someone stopped it: treated like a non-zero exit for the
 * dialog. A user-initiated SIGTERM/SIGKILL keeps the old quiet behaviour.
 */
const FATAL_SIGNALS = new Set(['SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGILL', 'SIGFPE'])

// Plain-language hints for the crashes old or weak hardware hits most
// (issue #165). Matched against the cause AND the log tail: an early
// GLFW/OpenGL failure often has no "Caused by:" line at all. The patterns
// are failure-specific on purpose: every normal log mentions OpenGL, so a
// bare /OpenGL/ match would mislabel unrelated crashes.
// "Could not reserve enough space..." and "insufficient memory..." are
// JVM startup heap-reservation failures (Max RAM too high / too little
// free memory) — the player can fix them by lowering Maximum RAM (issue #209).
const OUT_OF_MEMORY_REGEX = /OutOfMemoryError|out of memory|Could not reserve enough space|insufficient memory|Failed to allocate|native memory allocation/i
// GL_OUT_OF_MEMORY is an OpenGL driver allocation failure, not a JVM heap
// shortage: raising Maximum RAM does not fix it, so it belongs here (lower
// graphics settings / Safe Mode), never to the memory hint.
const GRAPHICS_CRASH_REGEX = /GLFW error|Failed to create (?:GLFW )?window|OpenGL \d+(?:\.\d+)? is not supported|Unsupported (?:GL|OpenGL)|No OpenGL context|Pixel format not accelerated|WGL: The driver does not appear to support OpenGL|GLX: Failed to create context|(?:Failed to|Could not|Cannot|Unable to) (?:create|make) (?:the )?(?:OpenGL |GL )context|(?:GL|OpenGL) context (?:creation|initialization) failed|Failed to initialize (?:GL|OpenGL)|GL_OUT_OF_MEMORY/i

const CAUSED_BY_REGEX = /^\s*Caused by:\s*(.+)$/
const PROVIDED_BY_REGEX = /provided by '([^']+)'/
const CRASH_REPORT_REGEX = /^crash-(\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.\d{2})/

/**
 * Payload sink. The IPC layer registers the function that forwards the
 * payload to the renderer window. Without a sink (plain node, tests)
 * detected crashes are only logged.
 *
 * @type {function(Object): void}
 */
let dispatch = null

const CrashScreen = {

    /**
     * Register the crash payload sink (called once by the main IPC
     * wiring).
     *
     * @param {function(Object): void} fn The dispatch function.
     */
    setDispatch(fn){
        dispatch = fn
    },

    /**
     * Watch a spawned game process and report a crash when it happens.
     * Attached from ProcessBuilder.build().
     *
     * @param {ChildProcess} child The spawned game process.
     * @param {string} gameDir The instance's game directory.
     * @param {Object} [meta] {mcVersion, clientVersion} from the server
     * entry, forwarded with the crash payload so the upload endpoint can
     * bucket the report by pack version.
     */
    attach(child, gameDir, meta){
        if(child == null || gameDir == null) {
            return
        }

        const state = {
            startedAt: Date.now(),
            shown: false,
            logLines: [],
            knownCrashFiles: new Set(),
            pollTimer: null,
            mcVersion: meta != null && typeof meta.mcVersion === 'string' ? meta.mcVersion : null,
            clientVersion: meta != null && typeof meta.clientVersion === 'string' ? meta.clientVersion : null
        }

        const pushLines = (data) => {
            for(const line of `${data}`.split(/\r?\n/)){
                const trimmed = line.trim()
                if(trimmed.length === 0) {
                    continue
                }
                state.logLines.push(trimmed)
                if(state.logLines.length > TAIL_LINES) {
                    state.logLines.shift()
                }
            }
        }
        child.stdout?.on('data', pushLines)
        child.stderr?.on('data', pushLines)

        const crashDir = path.join(gameDir, 'crash-reports')
        // Snapshot every crash report present at launch: these are from a
        // previous session and must be ignored. Freshness is "was not here at
        // attach time", not an mtime comparison — Windows NTFS rounds file
        // mtimes to ~15.6 ms ticks, so a report written just after attach can
        // be stamped slightly before startedAt and look old (issue #215).
        state.knownCrashFiles = new Set(CrashScreen._listCrashReports(crashDir))
        state.preExistingCrashFiles = new Set(state.knownCrashFiles)

        // One check, used by the poll and again as the final check on
        // close: a report written between the last poll tick and the exit
        // must not be missed just because no tick saw it (issue #42).
        // Returns true when a fresh report was found (shown, unless the
        // dialog is already up — shown is the exactly-once guard).
        const checkForCrashReport = (exitCode) => {
            const fresh = CrashScreen._listCrashReports(crashDir)
                .filter(fileName => !state.knownCrashFiles.has(fileName))
            if(fresh.length === 0) {
                return false
            }
            for(const fileName of fresh) {
                state.knownCrashFiles.add(fileName)
            }
            if(!state.shown) {
                CrashScreen._show(state, crashDir, exitCode != null && exitCode !== 0 ? exitCode : null)
            }
            return true
        }

        // Poll for a crash report appearing mid-session: the game can write
        // one and exit 0 (or hang), which the exit-code rule would miss.
        state.pollTimer = setInterval(() => checkForCrashReport(null), CRASH_REPORT_POLL_MS)

        const handleProcessEnd = (code, signal) => {
            clearInterval(state.pollTimer)
            if(state.shown) {
                return
            }
            if(checkForCrashReport(code)) {
                return
            }
            // A fatal signal (SIGSEGV, SIGABRT, ...) is a crash even though
            // the exit code is null. Any other signal, such as a user kill
            // (SIGTERM/SIGKILL), keeps the old quiet behaviour.
            const fatalSignal = signal != null && FATAL_SIGNALS.has(signal)
            if(!fatalSignal && (code == null || code === 0)) {
                return
            }
            if(Date.now() - state.startedAt > EARLY_CRASH_WINDOW_MS) {
                return
            }
            CrashScreen._show(state, crashDir, code, fatalSignal ? signal : null)
        }

        child.on('close', handleProcessEnd)
        // A spawn failure emits 'error' and is not guaranteed to emit
        // 'close' on every platform: without this handler the poll above
        // kept running forever and a report written just before the failure
        // was never checked (issue #83). Null is not an exit code, so only a
        // fresh crash report can raise the dialog here; launchservice reports
        // the failed start itself.
        child.on('error', () => handleProcessEnd(null))
    },

    /**
     * List crash report files in the folder, optionally only those last
     * modified after the given time. Returns [] when the folder does not
     * exist yet (it is created by the game on its first crash).
     *
     * @param {string} crashDir The crash-reports directory.
     * @param {number} [modifiedSince] Epoch ms cutoff for mtime.
     * @returns {Array.<string>} Crash report file names.
     */
    _listCrashReports(crashDir, modifiedSince = 0){
        try {
            return fs.readdirSync(crashDir)
                .filter(fileName => CRASH_REPORT_REGEX.test(fileName))
                .filter(fileName => {
                    try {
                        return fs.statSync(path.join(crashDir, fileName)).mtimeMs >= modifiedSince
                    } catch {
                        return false
                    }
                })
                .sort()
        } catch {
            return []
        }
    },

    /**
     * Plain-language explanation for the common early-crash graphics and
     * memory failures (issue #165).
     *
     * @param {string|null} cause The deepest parsed "Caused by:" line.
     * @param {Array.<string>} lines The game log tail.
     * @returns {string|null} The hint, or null when the cause is unknown
     * (the dialog then keeps today's raw text).
     */
    _hintForCrash(cause, lines){
        const text = (cause != null ? [cause] : []).concat(lines).join('\n')
        // Memory first for JVM heap exhaustion: a heap OOM during startup
        // also logs graphics errors, and the RAM setting is the actionable
        // one for it. GL_OUT_OF_MEMORY is a GPU allocation failure and is
        // matched by the graphics hint below instead.
        if(OUT_OF_MEMORY_REGEX.test(text)) {
            return Lang.queryJS('landing.crash.hintMemory')
        }
        if(GRAPHICS_CRASH_REGEX.test(text)) {
            return Lang.queryJS('landing.crash.hintGraphics')
        }
        return null
    },

    /**
     * Parse the crash summary from a game log tail.
     *
     * @param {Array.<string>} lines Game log lines (trimmed).
     * @returns {{cause: string|null, mod: string|null}} The deepest
     * "Caused by:" line and the mod Fabric's "provided by" line names.
     */
    _parseCrashSummary(lines){
        // The deepest cause is the LAST "Caused by:" line in the log.
        let cause = null
        for(const line of lines) {
            const match = line.match(CAUSED_BY_REGEX)
            if(match != null) {
                cause = match[1].trim()
            }
        }
        // Fabric entrypoint failures name the providing mod.
        let mod = null
        for(const line of lines) {
            const match = line.match(PROVIDED_BY_REGEX)
            if(match != null) {
                mod = match[1]
            }
        }
        return { cause, mod }
    },

    /**
     * Collect the crash payload and forward it to the renderer.
     *
     * @param {Object} state The watcher state (log tail, timestamps).
     * @param {string} crashDir The crash-reports directory.
     * @param {number|null} exitCode The game's exit code, when it exited.
     * @param {string|null} [signal] The fatal signal that ended the game.
     */
    _show(state, crashDir, exitCode, signal = null){
        state.shown = true
        clearInterval(state.pollTimer)

        const tail = state.logLines.slice()
        const { cause, mod } = CrashScreen._parseCrashSummary(tail)

        // Prefer reports created during this session (not present at attach).
        // Manual/legacy _show() callers without a pre-existing snapshot fall back
        // to every report in the folder.
        const preExisting = state.preExistingCrashFiles instanceof Set ? state.preExistingCrashFiles : null
        const allCrashFiles = CrashScreen._listCrashReports(crashDir)
        const crashFiles = preExisting != null
            ? allCrashFiles.filter(fileName => !preExisting.has(fileName))
            : allCrashFiles
        const crashReportPath = crashFiles.length > 0 ? path.join(crashDir, crashFiles[crashFiles.length - 1]) : null
        const crashReportTail = crashReportPath != null ? CrashScreen._readTail(crashReportPath, CRASH_FILE_CLIPBOARD_LIMIT) : null
        // The upload endpoint accepts a longer excerpt than the clipboard
        // report; read the file again with the endpoint's budget.
        const crashReportUploadTail = crashReportPath != null ? CrashScreen._readTail(crashReportPath, CRASH_FILE_UPLOAD_LIMIT) : null

        // Summary line for the overlay, resolved main-side so the renderer
        // never has to interpret raw log text.
        let summary
        if(cause != null) {
            summary = cause
        } else if(signal != null) {
            summary = Lang.queryJS('landing.crash.exitedSignal', { signal })
        } else if(exitCode != null) {
            summary = Lang.queryJS('landing.crash.exited', { code: exitCode })
        } else {
            summary = Lang.queryJS('landing.crash.unknownCause')
        }

        // Explain the common old-hardware failures above the raw text
        // (issue #165). The raw cause stays in reportText and in the
        // upload payload for support.
        const rawSummary = summary
        const hint = CrashScreen._hintForCrash(cause, tail)
        if(hint != null && hint.length > 0) {
            summary = `${hint} ${summary}`
        }

        const reportText = [
            'Romanica crash report',
            `Time: ${new Date().toISOString()}`,
            exitCode != null ? `Exit code: ${exitCode}` : signal != null ? `Exit code: n/a (killed by ${signal})` : 'Exit code: n/a (crash report detected)',
            cause != null ? `Cause: ${cause}` : 'Cause: not parsed from the log',
            mod != null ? `Mod: ${mod}` : 'Mod: not identified',
            crashReportPath != null ? `Crash report: ${crashReportPath}` : 'Crash report: none',
            '',
            crashReportTail != null ? '--- crash report (tail) ---\n' + crashReportTail + '\n' : '',
            '--- game log (last ' + tail.length + ' lines) ---',
            tail.join('\n')
        ].join('\n')

        const gameDir = CrashScreen._gameDirFromCrashDir(crashDir)
        const logsDir = fs.existsSync(path.join(gameDir, 'logs')) ? path.join(gameDir, 'logs') : gameDir

        // Safe-mode offer (plan W2), on top of the crash-loop guard's
        // early-crash rule. A written crash report is a crash even when
        // the process exits 0, hence the effective code. ConfigManager is
        // required lazily (it needs the electron app object) and its
        // absence falls back to the crash-only rule.
        let configManager = null
        try {
            configManager = require('./configmanager')
        } catch(_err) {
            configManager = null
        }
        const offerSafeMode = CrashGuard.shouldOfferSafeMode(
            configManager,
            exitCode ?? (signal != null || crashReportPath != null ? 1 : 0),
            Date.now() - state.startedAt,
            { cause, mod, shadersEnabled: OptionsPreset.shadersEnabled(gameDir) })
        const safeModeActive = OptionsPreset.isSafeModeActive(gameDir)

        const payload = {
            summary,
            offerSafeMode,
            safeModeActive,
            modLine: mod != null ? Lang.queryJS('landing.crash.providedBy', { mod }) : null,
            reportText,
            // Verbatim local-only fields for the dialog (same rule as
            // reportText below): the last DIALOG_TAIL_LINES of the game log
            // shown in the overlay, and the crash-reports folder so the
            // dialog can offer to open the actual crash report. Nothing
            // here leaves the machine unredacted.
            dialogLogTail: tail.slice(-DIALOG_TAIL_LINES).join('\n'),
            crashReportsDir: crashDir,
            crashReportPath,
            gameDir,
            logsDir,
            // Already-parsed fields for the crash-report endpoint. The
            // renderer passes this verbatim through the bridge; the main
            // process clamps sizes and performs the POST. The free-text
            // fields are scrubbed HERE, at the source, with the shared rule
            // set (app/main/redact.js — rules mirrored in the backend's
            // src/utils/crashTextRedaction.ts): usernames in paths, profile
            // env refs and any echoed credentials never even reach the
            // renderer's upload payload. crashreport.js re-scrubs on upload
            // (idempotent) as the last gate. Only the fields that leave the
            // machine are redacted — reportText/gameDir stay verbatim for
            // the local clipboard copy and the overlay.
            upload: {
                cause: redactText(cause != null ? cause : rawSummary),
                mod,
                mcVersion: state.mcVersion,
                clientVersion: state.clientVersion,
                logTail: redactText(tail.join('\n')),
                crashReport: crashReportUploadTail != null ? redactText(crashReportUploadTail) : null
            }
        }

        if(typeof dispatch === 'function') {
            try {
                dispatch(payload)
            } catch(err) {
                logger.error('Failed to forward crash payload.', err)
            }
        }

        logger.info(`Crash detected (exitCode=${exitCode}, signal=${signal}, crashReport=${crashReportPath}).`)
    },

    /**
     * @param {string} crashDir .../crash-reports
     * @returns {string} The instance game directory.
     */
    _gameDirFromCrashDir(crashDir){
        return path.dirname(crashDir)
    },

    /**
     * Read the last `limit` bytes of a file as UTF-8.
     *
     * @param {string} filePath The file to read.
     * @param {number} limit Maximum bytes to read from the end.
     * @returns {string|null} The tail content, or null when unreadable.
     */
    _readTail(filePath, limit){
        try {
            const { size } = fs.statSync(filePath)
            const start = Math.max(0, size - limit)
            const handle = fs.openSync(filePath, 'r')
            try {
                const buffer = Buffer.alloc(size - start)
                fs.readSync(handle, buffer, 0, buffer.length, start)
                return buffer.toString('utf8')
            } finally {
                fs.closeSync(handle)
            }
        } catch(err) {
            logger.warn(`Could not read crash report ${filePath}:`, err)
            return null
        }
    }

}

module.exports = CrashScreen
