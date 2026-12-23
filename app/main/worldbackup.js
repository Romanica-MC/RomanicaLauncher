// @ts-check
/**
 * worldbackup.js - timestamped backups of an instance's Minecraft worlds.
 *
 * The instance model splits every instance into managed files (the launcher
 * may replace them) and player-owned files (plan 0a). `saves/` is the most
 * player-owned thing there is, so it is only ever read here: every backup is a
 * copy into a new folder, never a move.
 *
 * A backup is built in a hidden temp directory and renamed into its final
 * timestamped name only after every world was copied and the manifest was
 * written. A crash or a full disk therefore leaves no half-copied folder that
 * looks like a good backup - only a temp directory, which the next run removes
 * (unless the process that owns it is still running a backup).
 *
 * Retention is bounded and conservative: only directories whose name is one of
 * our timestamps AND which carry a valid manifest are ever deleted. Anything
 * the player put beside the backups survives.
 *
 * Worlds that did not change since the newest backup are not re-read from
 * saves: they are carried from that backup into the new one, so every backup
 * stays a complete snapshot and retention can safely prune older ones. The
 * comparison is a fingerprint (relative path, size, mtime) of every entry. A
 * fingerprint mismatch - or an unreadable world - copies from saves, so the
 * only failure mode is a redundant copy, never a silently skipped change.
 *
 * Plain node plus fs-extra, no Electron: it runs in the main process and under
 * `node --test` (test/worldbackup.test.js).
 */
'use strict'

const fs = require('fs-extra')
const path = require('path')

const DEFAULT_RETENTION = 3
const MANIFEST_NAME = 'worldbackup.json'
const MANIFEST_VERSION = 1
const TEMP_PREFIX = '.tmp-'
// .tmp-<stamp>-<pid>-<n>, see chooseTempDir().
const TEMP_NAME_RE = /^\.tmp-(\d{8}-\d{6})-(\d+)-(\d+)$/
// A temp directory whose owner process is alive is kept, but only this long:
// pids are reused, so an alive pid must not keep junk forever.
const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000
// YYYYMMDD-HHmmss, with -2, -3, ... when two backups land in the same second.
const BACKUP_NAME_RE = /^(\d{8}-\d{6})(?:-(\d+))?$/

function pad(value){
    return String(value).padStart(2, '0')
}

/**
 * The UTC timestamp in a backup folder name. UTC keeps names ordered and
 * comparable regardless of the machine's timezone or a DST change.
 *
 * @param {Date} date
 * @returns {string}
 */
function formatTimestamp(date){
    return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-`
        + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
}

/**
 * @param {string} name
 * @returns {{base: string, seq: number}|null}
 */
function parseBackupName(name){
    const match = BACKUP_NAME_RE.exec(name)
    if(match == null){
        return null
    }
    return { base: match[1], seq: match[2] == null ? 1 : Number(match[2]) }
}

/**
 * Newest first: by timestamp, then by the collision suffix (-2 is newer than
 * the plain name it collided with).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareBackupNames(a, b){
    const left = parseBackupName(a)
    const right = parseBackupName(b)
    if(left == null || right == null){
        return 0
    }
    if(left.base !== right.base){
        return left.base < right.base ? 1 : -1
    }
    return right.seq - left.seq
}

/**
 * Walk one world and record every entry: relative path, kind, size, mtime.
 * Symlinks are recorded as links and never followed, so a link cannot make
 * the walk leave the world folder or loop.
 *
 * @param {string} root
 * @param {string} rel
 * @param {Array.<Array.<(string|number)>>} out
 */
async function fingerprintEntry(root, rel, out){
    const abs = rel === '' ? root : path.join(root, rel)
    const stat = await fs.lstat(abs)
    if(stat.isSymbolicLink()){
        out.push([rel, 'link', await fs.readlink(abs)])
    } else if(stat.isDirectory()){
        out.push([rel, 'dir', 0, 0])
        const names = (await fs.readdir(abs)).sort()
        for(const name of names){
            await fingerprintEntry(root, rel === '' ? name : `${rel}/${name}`, out)
        }
    } else if(stat.isFile()){
        out.push([rel, 'file', stat.size, stat.mtimeMs])
    } else {
        out.push([rel, 'other', stat.size, stat.mtimeMs])
    }
}

/**
 * @param {string} worldDir
 * @returns {Promise.<Array.<Array.<(string|number)>>>} Sorted entries.
 */
async function fingerprintWorld(worldDir){
    const out = []
    await fingerprintEntry(worldDir, '', out)
    out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    return out
}

function sameFingerprint(a, b){
    return Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b)
}

/**
 * @param {any} value
 * @returns {boolean}
 */
function isManifest(value){
    return value != null
        && typeof value === 'object'
        && value.version === MANIFEST_VERSION
        && value.worlds != null
        && typeof value.worlds === 'object'
        && !Array.isArray(value.worlds)
}

/**
 * @param {string} backupDir
 * @returns {Promise.<Object|null>}
 */
async function readManifest(backupDir){
    try {
        const data = await fs.readJson(path.join(backupDir, MANIFEST_NAME))
        return isManifest(data) ? data : null
    } catch {
        return null
    }
}

/**
 * Completed backups (valid manifest, our name), newest first.
 *
 * @param {string} backupRoot
 * @returns {Promise.<Array.<{name: string, dir: string, manifest: Object}>>}
 */
async function listBackups(backupRoot){
    let entries
    try {
        entries = await fs.readdir(backupRoot, { withFileTypes: true })
    } catch {
        return []
    }
    const names = entries
        .filter((entry) => entry.isDirectory() && parseBackupName(entry.name) != null)
        .map((entry) => entry.name)
        .sort(compareBackupNames)
    const backups = []
    for(const name of names){
        const dir = path.join(backupRoot, name)
        const manifest = await readManifest(dir)
        if(manifest != null){
            backups.push({ name, dir, manifest })
        }
    }
    return backups
}

/**
 * A final name that does not exist yet: the timestamp, else -2, -3, ...
 * An existing foreign folder is never reused or overwritten.
 *
 * @param {string} backupRoot
 * @param {string} base
 * @returns {Promise.<string>}
 */
async function chooseBackupName(backupRoot, base){
    let name = base
    for(let seq = 2; await fs.pathExists(path.join(backupRoot, name)); seq++){
        name = `${base}-${seq}`
    }
    return name
}

/**
 * @param {string} backupRoot
 * @param {string} stamp
 * @returns {Promise.<string>}
 */
async function chooseTempDir(backupRoot, stamp){
    for(let n = 0; ; n++){
        const dir = path.join(backupRoot, `${TEMP_PREFIX}${stamp}-${process.pid}-${n}`)
        if(!(await fs.pathExists(dir))){
            return dir
        }
    }
}

/**
 * The pid and start time encoded in a temp directory name, or null when the
 * name is not one of ours (only `.tmp-` entries may ever be removed, and an
 * unknown one is treated as stale junk).
 *
 * @param {string} name
 * @returns {{pid: number, startedAt: number}|null}
 */
function parseTempName(name){
    const match = TEMP_NAME_RE.exec(name)
    if(match == null){
        return null
    }
    const stamp = match[1]
    return {
        pid: Number(match[2]),
        startedAt: Date.UTC(
            Number(stamp.slice(0, 4)),
            Number(stamp.slice(4, 6)) - 1,
            Number(stamp.slice(6, 8)),
            Number(stamp.slice(9, 11)),
            Number(stamp.slice(11, 13)),
            Number(stamp.slice(13, 15))
        )
    }
}

/**
 * Whether a process with this pid exists. EPERM means it exists but belongs
 * to another user, so it counts as alive. A reused pid can only postpone
 * cleanup until TEMP_MAX_AGE_MS, never forever.
 *
 * @param {number} pid
 * @returns {boolean}
 */
function isProcessAlive(pid){
    if(!Number.isInteger(pid) || pid <= 0){
        return false
    }
    try {
        process.kill(pid, 0)
        return true
    } catch(err){
        return err != null && err.code === 'EPERM'
    }
}

/**
 * Whether a directory was modified recently. Used only for `.tmp-` names we
 * cannot parse: their age is the sole evidence that nobody is using them.
 *
 * @param {string} dir
 * @param {number} nowMs
 * @returns {Promise.<boolean>}
 */
async function isRecent(dir, nowMs){
    try {
        const stat = await fs.stat(dir)
        return nowMs - stat.mtimeMs < TEMP_MAX_AGE_MS
    } catch {
        return false
    }
}

/**
 * Remove temp directories left by an interrupted earlier run. Only our own
 * `.tmp-` entries inside the backup root are touched. A temp directory whose
 * owner process is still alive belongs to a backup in progress and is kept,
 * unless it is older than TEMP_MAX_AGE_MS (a reused pid must not keep junk
 * forever). A `.tmp-` name we cannot parse is only removed once its mtime is
 * older than TEMP_MAX_AGE_MS, so an unknown naming scheme is never deleted
 * while it may still be in use.
 *
 * @param {string} backupRoot
 * @param {function(string): void} log
 * @param {Date} now
 */
async function removeStaleTempDirs(backupRoot, log, now){
    let entries
    try {
        entries = await fs.readdir(backupRoot, { withFileTypes: true })
    } catch {
        return
    }
    const nowMs = now.getTime()
    for(const entry of entries){
        if(!entry.isDirectory() || !entry.name.startsWith(TEMP_PREFIX)){
            continue
        }
        const dir = path.join(backupRoot, entry.name)
        const owner = parseTempName(entry.name)
        if(owner != null){
            if(isProcessAlive(owner.pid) && nowMs - owner.startedAt < TEMP_MAX_AGE_MS){
                continue
            }
        } else if(await isRecent(dir, nowMs)){
            continue
        }
        try {
            await fs.remove(dir)
        } catch(err){
            log(`[WorldBackup] could not remove stale temp ${entry.name}: ${err.message}`)
        }
    }
}

/**
 * Back up `<instanceDir>/saves` into timestamped folders.
 *
 * @param {Object} [options]
 * @param {string} [options.instanceDir] The instance folder (contains saves/).
 * @param {string} [options.backupRoot] Defaults to `<instanceDir>/backups/worlds`.
 * @param {number} [options.keep] Backups to keep after a successful run (at least 1).
 * @param {function(): Date} [options.now] Injectable clock for tests.
 * @param {function(string): void} [options.log] One-line log sink.
 * @param {function(string, string, Object): Promise} [options.copy] Injectable for tests.
 * @returns {Promise.<{created: boolean, reason: string, backupDir: string, copied: string[], skipped: string[], pruned: string[]}>}
 */
exports.backupWorlds = async function({
    instanceDir,
    backupRoot,
    keep = DEFAULT_RETENTION,
    now = () => new Date(),
    log = () => {},
    copy = fs.copy
} = {}){
    const result = { created: false, reason: '', backupDir: '', copied: [], skipped: [], pruned: [] }

    if(typeof instanceDir !== 'string' || instanceDir.length === 0){
        result.reason = 'invalid-instance'
        return result
    }
    const savesDir = path.join(instanceDir, 'saves')
    const root = typeof backupRoot === 'string' && backupRoot.length > 0
        ? backupRoot
        : path.join(instanceDir, 'backups', 'worlds')

    let worldNames
    try {
        worldNames = (await fs.readdir(savesDir, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort()
    } catch {
        result.reason = 'no-saves'
        return result
    }
    if(worldNames.length === 0){
        result.reason = 'no-saves'
        return result
    }

    const newest = (await listBackups(root))[0] ?? null
    const worlds = {}
    const toCopy = []
    const toCarry = []
    for(const name of worldNames){
        let fingerprint = null
        try {
            fingerprint = await fingerprintWorld(path.join(savesDir, name))
        } catch {
            // Unreadable: copy rather than guess it is unchanged.
            fingerprint = null
        }
        const previous = newest == null ? null : newest.manifest.worlds[name]
        const unchanged = fingerprint != null
            && previous != null
            && sameFingerprint(previous.fingerprint, fingerprint)
        // Every backup must be complete on its own: an unchanged world is
        // carried into the new backup, never left only in an older one that
        // retention may prune. A manifest entry without its folder (an older,
        // incremental backup) is not trusted - the world is copied from saves.
        if(newest != null && unchanged && await fs.pathExists(path.join(newest.dir, name))){
            result.skipped.push(name)
            worlds[name] = { fingerprint }
            toCarry.push({ name, from: newest.dir })
            continue
        }
        toCopy.push(name)
        if(fingerprint != null){
            worlds[name] = { fingerprint }
        }
    }

    if(toCopy.length === 0){
        result.reason = 'unchanged'
        return result
    }

    const date = now()
    const stamp = formatTimestamp(date)
    await fs.ensureDir(root)
    await removeStaleTempDirs(root, log, date)
    const tempDir = await chooseTempDir(root, stamp)

    try {
        await fs.ensureDir(tempDir)
        for(const name of toCopy){
            await copy(path.join(savesDir, name), path.join(tempDir, name), {
                dereference: false,
                overwrite: false,
                errorOnExist: true,
                preserveTimestamps: true
            })
            result.copied.push(name)
        }
        for(const carry of toCarry){
            await copy(path.join(carry.from, carry.name), path.join(tempDir, carry.name), {
                dereference: false,
                overwrite: false,
                errorOnExist: true,
                preserveTimestamps: true
            })
        }
        await fs.writeJson(path.join(tempDir, MANIFEST_NAME), {
            version: MANIFEST_VERSION,
            createdAt: date.toISOString(),
            worlds
        })
        const finalDir = path.join(root, await chooseBackupName(root, stamp))
        await fs.rename(tempDir, finalDir)
        result.created = true
        result.reason = 'created'
        result.backupDir = finalDir
    } catch(err){
        try {
            await fs.remove(tempDir)
        } catch(_err){
            // Best effort: the next run removes a leftover temp.
        }
        result.copied = []
        result.reason = 'copy-failed'
        log(`[WorldBackup] backup failed: ${err && err.message ? err.message : err}`)
        return result
    }

    const keepCount = Math.max(1, Number.isFinite(Number(keep)) ? Math.trunc(Number(keep)) : DEFAULT_RETENTION)
    const all = await listBackups(root)
    for(const backup of all.slice(keepCount)){
        if(backup.dir === result.backupDir){
            continue
        }
        try {
            await fs.remove(backup.dir)
            result.pruned.push(backup.dir)
        } catch(err){
            log(`[WorldBackup] could not prune ${backup.name}: ${err.message}`)
        }
    }

    log(`[WorldBackup] ${path.basename(result.backupDir)}: copied ${result.copied.length}, skipped ${result.skipped.length}, pruned ${result.pruned.length}`)
    return result
}

exports.DEFAULT_RETENTION = DEFAULT_RETENTION
exports.MANIFEST_NAME = MANIFEST_NAME
