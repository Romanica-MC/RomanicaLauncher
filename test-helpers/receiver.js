const childProcess = require('child_process')
const path         = require('path')

const ASSETDL_PATH = path.resolve(__dirname, '..', 'app', 'assets', 'js', 'assetdl.js')

// Generous ceiling: forking assetdl.js (helios-core require chain)
// measured ~17s to first download on a slow Windows runner, which blew
// the old 25s ceiling while every assertion still held. The ceiling
// only bounds hangs; early exits settle promptly via the handler below.
const DEFAULT_TIMEOUT_MS = 60000
const STDERR_TAIL_CHARS = 2000

/**
 * Fork assetdl.js as a receiver child (exactly like ImperiumRepair does)
 * and drive the standalone download stage with fixture assets.
 *
 * Resolves with the collected events once a terminal message
 * (downloadComplete/error) has been received and the child has exited.
 * On downloadComplete the receiver is disconnected the same way the
 * transmitter's destroyReceiver() does (the receiver then exits 0); on
 * error the receiver exits 1 by itself, so the helper must not
 * disconnect — that would race its disconnect-exit(0) against the
 * real exit(1) and falsify events.exitCode. If the child exits before any
 * terminal message, rejects promptly with the exit code/signal and the
 * child's stderr tail instead of hanging until the ceiling. If the
 * child neither completes nor exits within timeoutMs, kills it and
 * rejects with a timeout error (message keeps the historical
 * 'receiver child timed out' prefix).
 *
 * options.scriptPath overrides the fork target (used by the helper's
 * own tests with stub receivers); options.t registers a kill-on-test-
 * end hook; options.env adds environment variables for the child
 * (e.g. a short injected download timeout); options.execArgv adds node
 * options to the child (e.g. ['--require', preload] to stub its clock).
 */
function runReceiver(assets, options = {}) {
    const { t = null, scriptPath = ASSETDL_PATH, timeoutMs = DEFAULT_TIMEOUT_MS, env = {}, execArgv = [] } = options
    return new Promise((resolve, reject) => {
        const events = { retries: 0, complete: false, error: null, exitCode: null, messages: [] }
        let stderrTail = ''
        let terminalSeen = false
        let settled = false
        const child = childProcess.fork(scriptPath, [], {
            env: { ...process.env, ASSETDL_RETRY_BASE_MS: '1', ...env },
            execArgv,
            stdio: ['pipe', 'pipe', 'pipe', 'ipc']
        })
        // Drain stdout so a chatty child cannot stall on a full pipe;
        // keep a bounded stderr tail so an early exit surfaces the
        // child's real error instead of a bare timeout.
        child.stdout.resume()
        child.stderr.on('data', (chunk) => {
            stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_CHARS)
        })
        if(t) {
            t.after(() => { try { child.kill() } catch(_err) { /* already gone */ } })
        }
        const timeout = setTimeout(() => {
            if(settled) {
                return
            }
            settled = true
            child.kill()
            const detail = stderrTail.trim()
            reject(new Error(`receiver child timed out after ${timeoutMs}ms${detail ? `: ${detail}` : ''}`))
        }, timeoutMs)
        const finish = (settleFn, value) => {
            if(settled) {
                return
            }
            settled = true
            clearTimeout(timeout)
            settleFn(value)
        }
        const settleAfterTerminal = () => {
            // Mirror ImperiumRepair.destroyReceiver(): the receiver
            // exits cleanly once its IPC channel is gone. The exit
            // handler below resolves once the child is actually out.
            // ('exit', not 'close': on Windows 'close' never fires
            // after a parent-side disconnect(), while the stdio
            // streams still end — and flush the stderr tail — before
            // 'exit'.)
            if(child.connected) {
                child.disconnect()
            }
        }
        child.on('error', (err) => {
            finish(reject, err)
        })
        child.on('exit', (code, signal) => {
            events.exitCode = code
            if(terminalSeen) {
                finish(resolve, events)
            } else {
                const detail = stderrTail.trim()
                finish(reject, new Error(`receiver exited before completing (exit code ${code}, signal ${signal})${detail ? `: ${detail}` : ''}`))
            }
        })
        child.on('message', (message) => {
            events.messages.push(message)
            switch(message.response) {
                case 'downloadRetry':
                    events.retries++
                    break
                case 'downloadComplete':
                    events.complete = true
                    terminalSeen = true
                    settleAfterTerminal()
                    break
                case 'error':
                    events.error = message
                    terminalSeen = true
                    // No disconnect here: the receiver exits 1 by
                    // itself right after reporting the error, and
                    // disconnecting would race that with its
                    // disconnect-exit(0), falsifying events.exitCode.
                    break
            }
        })
        try {
            child.send({ action: 'download', assets })
        } catch(_err) { /* channel already closed; the exit handler settles */ }
    })
}

module.exports = { runReceiver, DEFAULT_TIMEOUT_MS }
