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
 * looks like a good backup - only a temp directory, which the next run removes.
 *
 * Retention is bounded and conservative: only directories whose name is one of
 * our timestamps AND which carry a valid manifest are ever deleted. Anything
 * the player put beside the backups survives.
 *
 * Worlds that did not change since the newest backup are skipped by comparing
 * a fingerprint (relative path, size, mtime) of every entry. A fingerprint
 * mismatch - or an unreadable world - copies, so the only failure mode is a
 * redundant copy, never a silently skipped change.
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
 * Remove temp directories left by an interrupted earlier run. Only our own
 * `.tmp-` entries inside the backup root are touched.
 *
 * @param {string} backupRoot
 * @param {function(string): void} log
 */
async function removeStaleTempDirs(backupRoot, log){
    let entries
    try {
        entries = await fs.readdir(backupRoot, { withFileTypes: true })
    } catch {
        return
    }
    for(const entry of entries){
        if(entry.isDirectory() && entry.name.startsWith(TEMP_PREFIX)){
            try {
                await fs.remove(path.join(backupRoot, entry.name))
            } catch(err){
                log(`[WorldBackup] could not remove stale temp ${entry.name}: ${err.message}`)
            }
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
    for(const name of worldNames){
        let fingerprint = null
        try {
            fingerprint = await fingerprintWorld(path.join(savesDir, name))
        } catch {
            // Unreadable: copy rather than guess it is unchanged.
            fingerprint = null
        }
        const previous = newest == null ? null : newest.manifest.worlds[name]
        if(fingerprint != null && previous != null && sameFingerprint(previous.fingerprint, fingerprint)){
            result.skipped.push(name)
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
    await removeStaleTempDirs(root, log)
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
