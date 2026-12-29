/**
 * Issue #221: tests must not touch real user data. Every suite runs in a
 * child process with its own temporary app-data/profile directories; a
 * preload records any write outside the temporary directory, any access
 * under the real profile roots, and any load of the real electron package
 * (which resolves userData and installs the binary into the real
 * %LOCALAPPDATA%\electron\Cache).
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')

const PROBE_SOURCE = `'use strict'
const fs = require('fs')
const Module = require('module')
const path = require('path')

const LOG = process.env.ISOLATION_PROBE_LOG
const TEMP_ROOT = path.resolve(process.env.ISOLATION_PROBE_TEMP)
const PROFILE_ROOTS = process.env.ISOLATION_PROBE_PROFILE.split(path.delimiter).filter(Boolean).map(function(p){ return path.resolve(p) })
const ELECTRON_INDEX = path.resolve(process.env.ISOLATION_PROBE_ROOT, 'node_modules', 'electron', 'index.js')

const realAppendFileSync = fs.appendFileSync.bind(fs)
const realResolve = path.resolve.bind(path)
const BACKSLASH = String.fromCharCode(92)

function norm(p){
    return realResolve(String(p)).split(BACKSLASH).join('/').toLowerCase()
}

function inRoot(n, root){
    return n === root || n.startsWith(root + '/')
}

const tempNorm = norm(TEMP_ROOT)
const profileNorms = PROFILE_ROOTS.map(norm)

function record(kind, op, target, detail){
    const line = JSON.stringify({ kind: kind, op: op, target: String(target), detail: detail || null })
    try { realAppendFileSync(LOG, line + String.fromCharCode(10)) } catch(_err){ /* best effort */ }
}

function pathOf(value){
    if(typeof value === 'string') return value
    if(value instanceof URL) return value.pathname
    if(Buffer.isBuffer(value)) return value.toString()
    return null
}

function underProfile(p){
    const n = norm(p)
    return profileNorms.some(function(root){ return inRoot(n, root) })
}

function isWriteOpen(name, rest){
    if(name === 'createWriteStream') return true
    if(name === 'open' || name === 'openSync'){
        const flags = typeof rest[0] === 'string' ? rest[0] : 'r'
        return /[wa+x]/.test(flags)
    }
    return true
}

function wrapWrite(name){
    const orig = fs[name]
    if(typeof orig !== 'function') return
    fs[name] = function(target, ...rest){
        const p = pathOf(target)
        if(p != null && isWriteOpen(name, rest)){
            if(underProfile(p)) record('profile-write', name, p)
            else if(!inRoot(norm(p), tempNorm)) record('write-outside-temp', name, p)
        }
        return orig.call(this, target, ...rest)
    }
}

function wrapRead(name){
    const orig = fs[name]
    if(typeof orig !== 'function') return
    fs[name] = function(target, ...rest){
        const p = pathOf(target)
        if(p != null && underProfile(p)) record('profile-access', name, p)
        return orig.call(this, target, ...rest)
    }
}

for(const name of ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'mkdir', 'mkdirSync', 'open', 'openSync', 'rename', 'renameSync', 'copyFile', 'copyFileSync', 'unlink', 'unlinkSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync', 'truncate', 'truncateSync', 'symlink', 'symlinkSync', 'link', 'linkSync']){
    wrapWrite(name)
}
for(const name of ['exists', 'existsSync', 'readFile', 'readFileSync', 'stat', 'statSync', 'lstat', 'lstatSync', 'readdir', 'readdirSync', 'access', 'accessSync', 'realpath', 'realpathSync', 'readlink', 'readlinkSync']){
    wrapRead(name)
}

if(fs.promises){
    for(const name of ['writeFile', 'appendFile', 'mkdir', 'open', 'rename', 'copyFile', 'unlink', 'rm', 'rmdir', 'truncate', 'symlink', 'link']){
        const orig = fs.promises[name]
        if(typeof orig !== 'function') continue
        fs.promises[name] = function(target, ...rest){
            const p = pathOf(target)
            if(p != null){
                let writes = true
                if(name === 'open'){
                    const flags = typeof rest[0] === 'string' ? rest[0] : 'r'
                    writes = /[wa+x]/.test(flags)
                }
                if(writes){
                    if(underProfile(p)) record('profile-write', 'promises.' + name, p)
                    else if(!inRoot(norm(p), tempNorm)) record('write-outside-temp', 'promises.' + name, p)
                }
            }
            return orig.call(this, target, ...rest)
        }
    }
    for(const name of ['readFile', 'stat', 'lstat', 'readdir', 'access', 'realpath', 'readlink']){
        const orig = fs.promises[name]
        if(typeof orig !== 'function') continue
        fs.promises[name] = function(target, ...rest){
            const p = pathOf(target)
            if(p != null && underProfile(p)) record('profile-access', 'promises.' + name, p)
            return orig.call(this, target, ...rest)
        }
    }
}

const origExtension = Module._extensions['.js']
const electronNorm = norm(ELECTRON_INDEX)
Module._extensions['.js'] = function(mod, filename){
    if(norm(filename) === electronNorm){
        record('real-electron-loaded', 'require', filename)
    }
    return origExtension.apply(this, arguments)
}
`

function walk(dir, base = dir){
    if(!fs.existsSync(dir)){
        return []
    }
    const out = []
    for(const entry of fs.readdirSync(dir, { withFileTypes: true })){
        const full = path.join(dir, entry.name)
        const rel = path.relative(base, full).split(path.sep).join('/')
        out.push(rel)
        if(entry.isDirectory()){
            out.push(...walk(full, base))
        }
    }
    return out.sort()
}

async function runIsolated(t, testFile, pattern){
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-isolation-'))
    t.after(() => fs.remove(base))

    const childTmp = path.join(base, 'tmp')
    const profile = path.join(base, 'profile')
    const profileDirs = {
        Roaming: path.join(profile, 'Roaming'),
        Local: path.join(profile, 'Local'),
        Home: path.join(profile, 'Home')
    }
    await fs.ensureDir(childTmp)
    for(const dir of Object.values(profileDirs)){
        await fs.ensureDir(dir)
    }

    const preloadPath = path.join(base, 'probe.cjs')
    await fs.writeFile(preloadPath, PROBE_SOURCE)
    const logPath = path.join(base, 'probe.log')
    const profileBefore = walk(profile)

    const env = Object.assign({}, process.env, {
        APPDATA: profileDirs.Roaming,
        LOCALAPPDATA: profileDirs.Local,
        HOME: profileDirs.Home,
        USERPROFILE: profileDirs.Home,
        TEMP: childTmp,
        TMP: childTmp,
        TMPDIR: childTmp,
        // Keep an accidental electron install out of the real user profile
        // and off the network so the probe fails fast on the module load.
        ELECTRON_OVERRIDE_DIST_PATH: path.join(childTmp, 'electron-dist'),
        electron_config_cache: path.join(childTmp, 'electron-cache'),
        ISOLATION_PROBE_LOG: logPath,
        ISOLATION_PROBE_TEMP: childTmp,
        ISOLATION_PROBE_PROFILE: [profileDirs.Roaming, profileDirs.Local, profileDirs.Home].join(path.delimiter),
        ISOLATION_PROBE_ROOT: ROOT,
        NODE_OPTIONS: '--require "' + preloadPath.split(path.sep).join('/') + '"'
    })
    delete env.NODE_TEST_CONTEXT

    const result = spawnSync(process.execPath,
        ['--test', '--test-reporter=tap', '--test-name-pattern', pattern, testFile],
        { cwd: ROOT, env, encoding: 'utf8', timeout: 60000 })

    const events = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
        : []
    const profileAfter = walk(profile)
    return {
        result,
        events,
        tempEntries: walk(childTmp),
        profileNewEntries: profileAfter.filter((entry) => !profileBefore.includes(entry)),
        profileEvents: events.filter((event) => event.kind === 'profile-access' || event.kind === 'profile-write'),
        outsideWrites: events.filter((event) => event.kind === 'write-outside-temp'),
        realElectronLoads: events.filter((event) => event.kind === 'real-electron-loaded')
    }
}

test('crashscreen tests do not load the real electron package or touch the real user profile', { timeout: 60000 }, async (t) => {
    const run = await runIsolated(t, 'test/crashscreen.test.js', 'the crash payload carries the last 50 log lines')

    assert.strictEqual(run.result.status, 0, `crashscreen suite failed:\n${run.result.stdout}\n${run.result.stderr}`)
    assert.match(run.result.stdout, /^ok \d+ - /m, 'the targeted crashscreen test actually ran')
    assert.match(run.result.stdout, /# pass [1-9]/, 'the targeted crashscreen test actually passed')
    assert.deepStrictEqual(run.profileEvents, [],
        'crashscreen tests must not access the real user profile or app-data locations')
    assert.deepStrictEqual(run.profileNewEntries, [],
        'crashscreen tests must not create files in the real user profile')
    assert.deepStrictEqual(run.realElectronLoads, [],
        'crashscreen tests must stub electron instead of loading the real package (which reads/installs into the real %LOCALAPPDATA% cache)')
})

test('smoke-driver tests clean up every temporary user-data directory they create', { timeout: 60000 }, async (t) => {
    const run = await runIsolated(t, 'test/smoke-driver.test.js', 'runSmoke passes when')

    assert.strictEqual(run.result.status, 0, `smoke-driver suite failed:\n${run.result.stdout}\n${run.result.stderr}`)
    assert.match(run.result.stdout, /^ok \d+ - /m, 'the targeted smoke-driver test actually ran')
    assert.match(run.result.stdout, /# pass [1-9]/, 'the targeted smoke-driver test actually passed')
    assert.deepStrictEqual(run.profileEvents, [],
        'smoke-driver tests must not access the real user profile or app-data locations')
    assert.deepStrictEqual(run.profileNewEntries, [],
        'smoke-driver tests must not create files in the real user profile')
    assert.deepStrictEqual(run.outsideWrites, [],
        'smoke-driver tests must write only inside their temporary directory')
    assert.deepStrictEqual(run.tempEntries, [],
        'temporary test data (config.json, stub APPDATA) must be removed after the run')
})
