// @ts-check
/**
 * gameprocessrecord.js — the running-game record that outlives the launcher.
 *
 * The game is spawned detached and unref'd, so it keeps running when the
 * player closes the launcher. The in-memory child handle dies with the
 * launcher; without a persisted record, reopening it starts a second JVM on
 * the same instance folder (shared latest.log, options.txt, server list and
 * saves). The record stores the pid, the OS process start time (a pid alone
 * can be reused by an unrelated process) and the instance directory.
 *
 * A record whose process is gone, or whose pid now belongs to a process
 * with a different start time, is stale: it never blocks a launch and is
 * replaced by the next successful spawn.
 */
const fs = require('fs-extra')
const path = require('path')
const { execFileSync } = require('child_process')

const RECORD_FILE_NAME = 'running-game.json'
// A process query that hangs must not hang the launch button.
const PROCESS_QUERY_TIMEOUT_MS = 10000

/**
 * @param {string} launcherDir The launcher's userData directory.
 * @returns {string} Absolute path of the running-game record.
 */
function getRecordPath(launcherDir){
    return path.join(launcherDir, RECORD_FILE_NAME)
}

/**
 * Read the persisted record. A missing or malformed file is no record.
 *
 * @param {string} launcherDir The launcher's userData directory.
 * @returns {Object|null}
 */
function read(launcherDir){
    try {
        const record = JSON.parse(fs.readFileSync(getRecordPath(launcherDir), 'utf8'))
        return record != null && typeof record === 'object' ? record : null
    } catch (_err) {
        return null
    }
}

/**
 * Write the record atomically (temp file + rename) so a crash mid-write can
 * never leave half a JSON document behind.
 *
 * @param {string} launcherDir The launcher's userData directory.
 * @param {Object} record The record to persist.
 * @returns {boolean} True when the record reached its final path.
 */
function write(launcherDir, record){
    const recordPath = getRecordPath(launcherDir)
    const tempPath = `${recordPath}.tmp`
    try {
        fs.ensureDirSync(launcherDir)
        fs.writeFileSync(tempPath, JSON.stringify(record), 'utf8')
        // Overwrites an existing record on purpose: a stale one must be
        // replaced, not keep blocking.
        fs.renameSync(tempPath, recordPath)
        return true
    } catch (_err) {
        try { fs.removeSync(tempPath) } catch (_err2) { /* best effort */ }
        return false
    }
}

/**
 * Remove the record. Never throws: a leftover record is harmless (it is
 * detected as stale), a failed launch because of it is not.
 *
 * @param {string} launcherDir The launcher's userData directory.
 */
function clear(launcherDir){
    try {
        fs.removeSync(getRecordPath(launcherDir))
    } catch (_err) { /* best effort */ }
}

/**
 * Whether a pid names a live process.
 *
 * @param {number} pid Process id.
 * @returns {boolean}
 */
function isProcessAlive(pid){
    if(!Number.isInteger(pid) || pid <= 0){
        return false
    }
    try {
        process.kill(pid, 0)
        return true
    } catch (err) {
        // EPERM: the process exists but belongs to another user. It cannot
        // be our game, but the pid is taken; the start-time comparison
        // decides whether it is the recorded one.
        return err.code === 'EPERM'
    }
}

/**
 * Linux: /proc/<pid>/stat field 22 (starttime, in clock ticks) combined with
 * the boot time so the value stays meaningful across reboots.
 *
 * @param {number} pid Process id.
 * @returns {string|null}
 */
function readLinuxProcessStartTime(pid){
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    // The process name may contain spaces and parentheses; fields resume
    // after the last ')'.
    const fields = stat.substring(stat.lastIndexOf(')') + 2).split(' ')
    // fields[0] is field 3 (state), so field 22 (starttime) is fields[19].
    const startTime = fields[19]
    if(startTime == null){
        return null
    }
    let bootTime = ''
    try {
        const boot = /^btime\s+(\d+)/m.exec(fs.readFileSync('/proc/stat', 'utf8'))
        if(boot != null){
            bootTime = boot[1]
        }
    } catch (_err) { /* starttime alone still identifies a process */ }
    return `${bootTime}:${startTime}`
}

/**
 * macOS: the process start timestamp from ps.
 *
 * @param {number} pid Process id.
 * @returns {string|null}
 */
function readPsProcessStartTime(pid){
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
        encoding: 'utf8',
        timeout: PROCESS_QUERY_TIMEOUT_MS,
        windowsHide: true,
        // The same process must produce the same string from one launcher
        // run to the next: a locale-dependent date format could look like
        // a different process and let a second game start.
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
    })
    return out.trim() || null
}

/**
 * Windows: the process start time from PowerShell. Windows has no /proc and
 * wmic is gone from current installs, so Windows PowerShell (always present
 * in System32) is the reliable query.
 *
 * @param {number} pid Process id.
 * @returns {string|null}
 */
function readWindowsProcessStartTime(pid){
    const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`
    const out = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: PROCESS_QUERY_TIMEOUT_MS,
        windowsHide: true
    })
    return out.trim() || null
}

/**
 * The OS process start time, as an opaque comparable string. Null when the
 * process is gone or the OS would not tell us.
 *
 * @param {number} pid Process id.
 * @param {string} [platform] Defaults to process.platform.
 * @returns {string|null}
 */
function getProcessStartTime(pid, platform = process.platform){
    if(!Number.isInteger(pid) || pid <= 0){
        return null
    }
    try {
        switch(platform){
            case 'win32': return readWindowsProcessStartTime(pid)
            case 'darwin': return readPsProcessStartTime(pid)
            case 'linux': return readLinuxProcessStartTime(pid)
            default: return null
        }
    } catch (_err) {
        return null
    }
}

/**
 * Whether a record still describes a running game.
 *
 * @param {Object|null} record The persisted record.
 * @param {Object} [deps] Test seam: { isProcessAlive, getProcessStartTime }.
 * @returns {boolean}
 */
function isActive(record, deps = {}){
    if(record == null || typeof record !== 'object'){
        return false
    }
    const pid = record.pid
    if(!Number.isInteger(pid) || pid <= 0){
        return false
    }
    const isAlive = deps.isProcessAlive ?? isProcessAlive
    if(!isAlive(pid)){
        return false
    }
    if(record.processStartTime == null || record.processStartTime === ''){
        // A record without a start time cannot be told apart from a reused
        // pid. Treat it as stale instead of blocking launches forever.
        return false
    }
    const readStartTime = deps.getProcessStartTime ?? getProcessStartTime
    const current = readStartTime(pid)
    if(current == null){
        // The pid is alive but its start time is unreadable. Assume it is
        // our game: refusing a launch is recoverable, a second JVM writing
        // the same saves is not.
        return true
    }
    return String(current) === String(record.processStartTime)
}

/**
 * The record for a game that is still running, or null.
 *
 * @param {string} launcherDir The launcher's userData directory.
 * @param {Object} [deps] Test seam, see isActive.
 * @returns {Object|null}
 */
function getActiveRecord(launcherDir, deps = {}){
    const record = read(launcherDir)
    return isActive(record, deps) ? record : null
}

/**
 * Persist a record for a just-spawned game. Called only after a successful
 * spawn; returns null (and writes nothing) when the pid or its start time is
 * unavailable, since such a record could never be told apart from a reused
 * pid.
 *
 * @param {string} launcherDir The launcher's userData directory.
 * @param {{ pid: number, instanceDir?: string|null }} info The spawned game.
 * @param {Object} [deps] Test seam: { getProcessStartTime }.
 * @returns {Object|null} The written record, or null.
 */
function begin(launcherDir, info, deps = {}){
    if(info == null || !Number.isInteger(info.pid) || info.pid <= 0){
        return null
    }
    const readStartTime = deps.getProcessStartTime ?? getProcessStartTime
    const processStartTime = readStartTime(info.pid)
    if(processStartTime == null){
        return null
    }
    const record = {
        pid: info.pid,
        processStartTime: String(processStartTime),
        instanceDir: info.instanceDir ?? null,
        launchedAt: new Date().toISOString()
    }
    return write(launcherDir, record) ? record : null
}

exports.RECORD_FILE_NAME = RECORD_FILE_NAME
exports.getRecordPath = getRecordPath
exports.read = read
exports.write = write
exports.clear = clear
exports.isProcessAlive = isProcessAlive
exports.getProcessStartTime = getProcessStartTime
exports.isActive = isActive
exports.getActiveRecord = getActiveRecord
exports.begin = begin
