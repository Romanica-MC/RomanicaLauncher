const test         = require('node:test')
const assert       = require('node:assert')
const crypto       = require('crypto')
const EventEmitter = require('events')
const fs           = require('fs-extra')
const http         = require('http')
const os           = require('os')
const path         = require('path')

const { stubModule } = require('../test-helpers/stubs')

const JS = path.resolve(__dirname, '..', 'app', 'assets', 'js')

/* ------------------------------------------------------------------ */
/* Stubs: everything the pipeline touches outside launchservice.js     */
/* ------------------------------------------------------------------ */

stubModule('electron', { app: { getVersion: () => '0.0.0-test' } })

const javaStub = Object.assign({}, require('helios-core/java'), {
    latestOpenJDK: async (...args) => {
        javaStub.lastOpenJDKArgs = args
        return javaStub.nextAsset
    },
    extractJdk: async () => { if(javaStub.extractError != null) throw javaStub.extractError; return path.join(os.tmpdir(), 'fake-jdk', 'bin', 'javaw.exe') },
    validateSelectedJvm: async () => ({})
})
stubModule('helios-core/java', javaStub)

const dlStub = Object.assign({}, require('helios-core/dl'), {
    downloadFile: async (url, dest, onProgress) => dlStub.nextDownload(url, dest, onProgress),
    MojangIndexProcessor: class { async getVersionJson(){ return {} } },
    DistributionIndexProcessor: class { async loadModLoaderVersionJson(){ return {} } }
})
stubModule('helios-core/dl', dlStub)

const mojangStub = Object.assign({}, require('helios-core/mojang'), {
    getServerStatus: async () => {
        if(mojangStub.failPing){
            throw new Error('status ping timed out')
        }
        return mojangStub.nextStatus
    }
})
stubModule('helios-core/mojang', mojangStub)
mojangStub.nextStatus = { players: { online: 3, max: 20 } }
mojangStub.failPing = false

class FakeRepair {
    spawnReceiver(){ this.childProcess = new EventEmitter() }
    async verifyFiles(){
        if(FakeRepair.verifyError != null){
            throw FakeRepair.verifyError
        }
        return FakeRepair.invalidCount
    }
    async download(onProgress){
        if(FakeRepair.downloadError != null){
            throw FakeRepair.downloadError
        }
        if(FakeRepair.onDownloadProgress != null){
            FakeRepair.onDownloadProgress(onProgress)
        }
        return []
    }
    destroyReceiver(){}
}
FakeRepair.verifyError = null
FakeRepair.invalidCount = 0
FakeRepair.downloadError = null
FakeRepair.onDownloadProgress = null
stubModule(path.join(JS, 'assetdl.js'), { ImperiumRepair: FakeRepair })
stubModule(path.join(JS, 'managedmodcleanup.js'), { reapStaleManagedModules: async () => ({ removed: [] }) })
stubModule(path.join(JS, 'discordwrapper.js'), { initRPC(){}, shutdownRPC(){}, updateDetails(){} })
stubModule(path.join(JS, 'crashscreen.js'), { setDispatch(){} })

// The real backup module behind a call-recording wrapper: the wiring test
// exercises real copies over a temp instance, while the wrapper lets a test
// count calls and force a rejection.
const realWorldBackup = require('../app/main/worldbackup')
const worldBackupStub = {
    calls: [],
    failNext: false,
    async backupWorlds(options){
        this.calls.push(options)
        if(this.failNext){
            this.failNext = false
            throw new Error('disk full')
        }
        return realWorldBackup.backupWorlds(options)
    }
}
stubModule(path.resolve(__dirname, '..', 'app', 'main', 'worldbackup.js'), worldBackupStub)

// The real running-game record is a file in the launcher directory; here its
// state lives in memory so the launch tests stay fast and deterministic. The
// file format and the OS process matching have their own tests in
// gameprocessrecord.test.js.
const recordStub = {
    records: new Map(),
    getActiveRecord(dir){
        const record = this.records.get(dir)
        return record != null && record.active ? record : null
    },
    begin(dir, info){
        const record = { pid: info.pid, instanceDir: info.instanceDir, active: true }
        this.records.set(dir, record)
        return record
    },
    clear(dir){
        this.records.delete(dir)
    }
}
stubModule(path.resolve(__dirname, '..', 'app', 'main', 'gameprocessrecord.js'), recordStub)

class FakeProcessBuilder {
    constructor(_serv, _versionData, _modLoaderData, authUser, _launcherVersion, launchOptions){
        this.authUser = authUser
        this.gameDir = FakeProcessBuilder.gameDir
        FakeProcessBuilder.lastLaunchOptions = launchOptions
    }
    build(){
        if(FakeProcessBuilder.onBuild != null){
            FakeProcessBuilder.onBuild(this)
        }
        if(FakeProcessBuilder.failNextBuild){
            FakeProcessBuilder.failNextBuild = false
            throw new Error('spawn failed')
        }
        const child = new EventEmitter()
        child.pid = process.pid
        child.stdout = new EventEmitter()
        child.stderr = new EventEmitter()
        FakeProcessBuilder.lastChild = child
        FakeProcessBuilder.children.push(child)
        return child
    }
}
// Never exists on disk: the launch's log tail finds no game log, like a fresh instance.
const DEFAULT_GAME_DIR = path.join(os.tmpdir(), 'romanica-ls-game')
FakeProcessBuilder.gameDir = DEFAULT_GAME_DIR
FakeProcessBuilder.onBuild = null
FakeProcessBuilder.children = []
FakeProcessBuilder.failNextBuild = false
stubModule(path.join(JS, 'processbuilder.js'), FakeProcessBuilder)

const pinStub = { nextAsset: null }
stubModule(path.resolve(__dirname, '..', 'app', 'main', 'jdkpin.js'), {
    PINNED_TEMURIN_MAJOR: 25,
    pinnedTemurinAsset: (_major, _dataDir) => pinStub.nextAsset
})

const launchservice = require('../app/main/launchservice')
const crashguard    = require('../app/main/crashguard')

/* ------------------------------------------------------------------ */
/* Fake launcher core                                                  */
/* ------------------------------------------------------------------ */

const account = { uuid: '0123456789abcdef0123456789abcdef', displayName: 'Marcus', type: 'microsoft' }
const server = { rawServer: { id: 'Romanica', minecraftVersion: '26.3', discord: null }, hostname: 'play.romanica.net', port: 25565 }
const distro = { getServerById: () => server, rawDistribution: { discord: null } }

const DEFAULT_DATA_DIRECTORY = path.join(os.tmpdir(), 'romanica-ls-data')
let dataDirectory = DEFAULT_DATA_DIRECTORY

const core = {
    refresh: async () => distro,
    DistroAPI: {
        refreshDistributionOrFallback: () => core.refresh(),
        isDevMode: () => false
    },
    ConfigManager: {
        getSelectedServer: () => 'Romanica',
        getSelectedAccount: () => account,
        getCommonDirectory: () => path.join(os.tmpdir(), 'romanica-ls-common'),
        getInstanceDirectory: () => path.join(os.tmpdir(), 'romanica-ls-instances'),
        getLauncherDirectory: () => path.join(os.tmpdir(), 'romanica-ls-launcher'),
        getDataDirectory: () => dataDirectory,
        setJavaExecutable(){},
        skipAutoConnectOnce: false,
        getSkipAutoConnectOnce(){ return this.skipAutoConnectOnce },
        setSkipAutoConnectOnce(v){ this.skipAutoConnectOnce = v },
        save(){}
    },
    buildSummary: () => ({}),
    LangLoader: { queryJS: (key) => key }
}

const events = []
launchservice.init(core, (e) => events.push(e))

function deferred(){
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

const settleWithin = (p, ms) => Promise.race([
    p, new Promise((_res, rej) => setTimeout(() => rej(new Error(`not settled within ${ms}ms`)), ms))
])

test.afterEach(() => {
    core.refresh = async () => distro
    FakeRepair.verifyError = null
    FakeRepair.invalidCount = 0
    FakeRepair.downloadError = null
    FakeRepair.onDownloadProgress = null
    dataDirectory = DEFAULT_DATA_DIRECTORY
    account.displayName = 'Marcus'
    mojangStub.nextStatus = { players: { online: 3, max: 20 } }
    mojangStub.failPing = false
    // Close every launched child so each launch's log tail and ready timer stop.
    for(const child of FakeProcessBuilder.children.splice(0)){
        child.emit('close', 0, null)
    }
    recordStub.records.clear()
    core.ConfigManager.skipAutoConnectOnce = false
    worldBackupStub.calls.length = 0
    worldBackupStub.failNext = false
    FakeProcessBuilder.onBuild = null
    if(FakeProcessBuilder.gameDir !== DEFAULT_GAME_DIR){
        fs.removeSync(FakeProcessBuilder.gameDir)
        FakeProcessBuilder.gameDir = DEFAULT_GAME_DIR
    }
})

/* ------------------------------------------------------------------ */
/* Launch mutex                                                        */
/* ------------------------------------------------------------------ */

test('a second launch while one is in flight is refused', async () => {
    const gate = deferred()
    core.refresh = () => gate.promise

    const first = launchservice.launch()
    const second = await settleWithin(launchservice.launch(), 1000)
    assert.deepStrictEqual(second, { ok: false, busy: true })

    gate.resolve(distro)
    assert.strictEqual((await first).ok, true)

    // The in-flight guard is released once the first launch settles. The
    // running game is a separate guard, so close it before launching again.
    FakeProcessBuilder.lastChild.emit('close', 0, null)
    assert.strictEqual((await settleWithin(launchservice.launch(), 1000)).ok, true)
})

test('a launch that throws releases the guard', async () => {
    core.refresh = async () => { throw new Error('offline') }
    assert.strictEqual((await launchservice.launch()).ok, false)

    core.refresh = async () => distro
    assert.strictEqual((await settleWithin(launchservice.launch(), 1000)).ok, true)
})

test('a silent receiver rejection reaches the file-verification failure overlay', async () => {
    // Issue #99: the watchdog rejects verifyFiles when the receiver stays alive
    // but stops answering. The player must see that failure, not a stuck bar.
    const err = Object.assign(new Error('receiver stopped responding (no message for 100ms)'), {
        displayable: 'The file check stopped responding and was cancelled. Check your internet connection and try again.'
    })
    FakeRepair.verifyError = err
    events.length = 0

    const res = await launchservice.launch()
    assert.strictEqual(res.ok, false)
    const failure = events.find(e => e.kind === 'failure' && e.title === 'landing.dlAsync.errorDuringFileVerificationTitle')
    assert.ok(failure, 'the player sees the verification failure overlay')
    assert.strictEqual(failure.desc, err.displayable)
    assert.strictEqual(FakeProcessBuilder.children.length, 0, 'the game is never spawned')
    const clearIdx = events.findIndex(e => e.kind === 'javaClear')
    const failIdx = events.indexOf(failure)
    assert.ok(clearIdx !== -1 && clearIdx < failIdx, 'the OS progress bar is cleared before the overlay')
})

test('file download progress carries the raw fraction for the OS progress bar (issue #234)', async () => {
    FakeRepair.invalidCount = 1
    FakeRepair.onDownloadProgress = (cb) => cb(50)
    events.length = 0

    const res = await launchservice.launch()
    assert.strictEqual(res.ok, true)
    const progress = events.find(e => e.kind === 'downloadProgress' && e.fraction === 0.5)
    assert.ok(progress, 'a downloadProgress event carries the raw 0-1 fraction')
    assert.ok(progress.percent >= 30 && progress.percent <= 55 && progress.percent !== 50,
        'the UI percentage stays on the launch-phase scale (30-55), not the raw fraction')
    const final = events.filter(e => e.kind === 'downloadProgress').at(-1)
    assert.strictEqual(final.fraction, 1, 'the download completion reports a full fraction')
})

test('a file download failure clears the OS progress bar (issue #234)', async () => {
    FakeRepair.invalidCount = 1
    FakeRepair.downloadError = Object.assign(new Error('download stopped'), { displayable: 'Download failed.' })
    events.length = 0

    const res = await launchservice.launch()
    assert.strictEqual(res.ok, false)
    const failure = events.find(e => e.kind === 'downloadFailure')
    assert.ok(failure, 'the player sees the download failure overlay')
    const clearIdx = events.findIndex(e => e.kind === 'javaClear')
    assert.ok(clearIdx !== -1 && clearIdx < events.indexOf(failure), 'the OS progress bar is cleared before the overlay')
    assert.strictEqual(FakeProcessBuilder.children.length, 0, 'the game is never spawned')
})

/* ------------------------------------------------------------------ */
/* Data Directory changes require a restart                            */
/* ------------------------------------------------------------------ */

test('a launch is refused after the data directory changes, until restart', async () => {
    dataDirectory = path.join(os.tmpdir(), 'romanica-ls-data-changed')

    const prep = await launchservice.launchPrepare()
    assert.strictEqual(prep.status, 'error')
    assert.strictEqual(prep.error.title, 'landing.launch.restartRequiredTitle')

    events.length = 0
    const res = await launchservice.launch()
    assert.strictEqual(res.ok, false)
    assert.ok(events.some(e => e.kind === 'failure' && e.title === 'landing.launch.restartRequiredTitle'),
        'the player is told to restart')
    assert.strictEqual(FakeProcessBuilder.children.length, 0, 'nothing may be spawned')
})

/* ------------------------------------------------------------------ */
/* Game process lifetime                                               */
/* ------------------------------------------------------------------ */

test('a launch while the game is still running is refused', async () => {
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.strictEqual(launchservice.isGameRunning(), true)
    assert.strictEqual(recordStub.records.size, 1, 'the running game is persisted')
    events.length = 0

    const second = await settleWithin(launchservice.launch(), 1000)
    assert.strictEqual(second.ok, false)
    assert.strictEqual(second.busy, true)
    assert.strictEqual(second.alreadyRunning, true)
    assert.strictEqual(FakeProcessBuilder.children.length, 1, 'no second game process is spawned')
    assert.ok(events.some(e => e.kind === 'failure' && e.title === 'landing.launch.alreadyRunningTitle'),
        'the refusal is shown to the player, not a silent no-op')

    // The guard is released once the running game exits.
    FakeProcessBuilder.lastChild.emit('close', 0, null)
    assert.strictEqual(recordStub.records.size, 0, 'the record is removed on the observed exit')
    assert.strictEqual((await settleWithin(launchservice.launch(), 1000)).ok, true)
})

test('the renderer is told when the game starts and exits', async () => {
    events.length = 0
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.ok(events.some(e => e.kind === 'gameStarted'), 'the Play button can be locked from spawn')

    events.length = 0
    FakeProcessBuilder.lastChild.emit('close', 0, null)
    assert.deepStrictEqual(events.filter(e => e.kind === 'gameExited'), [{ kind: 'gameExited' }],
        'the exit event re-enables the Play button')
})

test('the game process is released when it exits without Discord RPC', async () => {
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.strictEqual(launchservice.isGameRunning(), true)

    FakeProcessBuilder.lastChild.emit('close', 0, null)
    assert.strictEqual(launchservice.isGameRunning(), false)
})

test('a freshly started launcher refuses a launch while a game from the previous session runs', async () => {
    // The game is spawned detached + unref'd, so it outlives the launcher.
    // Closing and reopening the launcher loses the in-memory `proc` guard:
    // the persisted running-game record must keep the second launch out.
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.strictEqual(launchservice.isGameRunning(), true)

    delete require.cache[require.resolve('../app/main/launchservice')]
    const fresh = require('../app/main/launchservice')
    fresh.init(core, (e) => events.push(e))

    assert.strictEqual(fresh.isGameRunning(), true, 'the reopened launcher still sees the running game')
    events.length = 0
    const second = await settleWithin(fresh.launch(), 1000)
    assert.strictEqual(second.ok, false)
    assert.strictEqual(second.alreadyRunning, true)
    assert.strictEqual(FakeProcessBuilder.children.length, 1, 'no second game process is spawned')
    assert.ok(events.some(e => e.kind === 'failure' && e.title === 'landing.launch.alreadyRunningTitle'),
        'the player sees the existing already-running message')
})

test('a game process that fails to start is reported, not left hanging', async () => {
    // A bad Java path makes spawn emit 'error' (ENOENT) and never 'close'. Unhandled,
    // it crashed the main process into an invisible error dialog and the launch hung
    // at "Starting Minecraft" (smoke runs 40439619862, 40442872463).
    assert.strictEqual((await launchservice.launch()).ok, true)
    events.length = 0
    const err = Object.assign(new Error('spawn jre\\bin\\javaw.exe ENOENT'), { code: 'ENOENT' })
    assert.doesNotThrow(() => FakeProcessBuilder.lastChild.emit('error', err))
    assert.strictEqual(launchservice.isGameRunning(), false)
    assert.strictEqual(recordStub.records.size, 0, 'a failed start does not leave a running-game record')
    assert.ok(events.some(e => e.kind === 'failure' && e.desc === 'landing.dlAsync.gameStartFailed'),
        'the player is told the game could not start')
})

test('a failed spawn writes no running-game record', async () => {
    FakeProcessBuilder.failNextBuild = true
    assert.strictEqual((await launchservice.launch()).ok, false)
    assert.strictEqual(recordStub.records.size, 0)
})

test('a stale running-game record does not block a launch and is replaced', async () => {
    const launcherDir = core.ConfigManager.getLauncherDirectory()
    recordStub.records.set(launcherDir, { pid: 999999, instanceDir: '/old-instance', active: false })

    assert.strictEqual((await launchservice.launch()).ok, true)
    const record = recordStub.records.get(launcherDir)
    assert.ok(record != null && record.active, 'the launch replaced the stale record')
    assert.strictEqual(record.pid, process.pid)
    assert.strictEqual(record.instanceDir, FakeProcessBuilder.gameDir)
})

test('closing the launcher during a detached launch still leaves the crash-loop marker', async () => {
    // Issue #30: the game spawns detached + unref'd by default, so closing the
    // launcher means the game's exit is never observed and recordExit never
    // runs. The pending-launch marker recorded at spawn must survive that:
    // the next launch then skips auto-connect once instead of rejoining into
    // the same early crash.
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.strictEqual(launchservice.isGameRunning(), true)

    // The player closes the launcher here: no 'close' is ever emitted for
    // this child (afterEach emits one only to stop the log tail/timer).
    assert.strictEqual(core.ConfigManager.getSkipAutoConnectOnce(), true,
        'spawn must leave a persisted pending-launch marker even when no exit is observed')

    // The next launch: ProcessBuilder's auto-connect step is what consumes
    // the skip (stubbed out in this harness), so run exactly that here.
    assert.strictEqual(crashguard.consumeSkip(core.ConfigManager), true,
        'the next launch must not auto-connect')
    assert.strictEqual(crashguard.consumeSkip(core.ConfigManager), false,
        'the suspension is for one launch only, then auto-connect behaves normally')
})

test('a clean observed exit clears the pending marker', async () => {
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.strictEqual(core.ConfigManager.getSkipAutoConnectOnce(), true, 'spawn sets the pending marker')

    FakeProcessBuilder.lastChild.emit('close', 0, null)
    assert.strictEqual(core.ConfigManager.getSkipAutoConnectOnce(), false, 'a clean exit clears it')
    assert.strictEqual(crashguard.consumeSkip(core.ConfigManager), false,
        'the following launch auto-connects as usual')
})

test('an observed early crash keeps the marker for the next launch', async () => {
    assert.strictEqual((await launchservice.launch()).ok, true)

    FakeProcessBuilder.lastChild.emit('close', 1, null)
    assert.strictEqual(core.ConfigManager.getSkipAutoConnectOnce(), true)
    assert.strictEqual(crashguard.consumeSkip(core.ConfigManager), true)
    assert.strictEqual(crashguard.consumeSkip(core.ConfigManager), false)
})

test('a game that fails to start does not leave the pending marker behind', async () => {
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.strictEqual(core.ConfigManager.getSkipAutoConnectOnce(), true)

    const err = Object.assign(new Error('spawn jre\\bin\\javaw.exe ENOENT'), { code: 'ENOENT' })
    FakeProcessBuilder.lastChild.emit('error', err)
    assert.strictEqual(core.ConfigManager.getSkipAutoConnectOnce(), false)
})

test('a player name with regex metacharacters does not break the launch', async () => {
    account.displayName = 'Mar(cus'
    assert.strictEqual((await launchservice.launch()).ok, true)
})

/* ------------------------------------------------------------------ */
/* Quick-join gating (issue #2)                                        */
/* ------------------------------------------------------------------ */

test('quick-join is allowed when the server answers its status ping', async () => {
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.deepStrictEqual(FakeProcessBuilder.lastLaunchOptions, { quickConnect: true })
})

test('an offline server opens the menus instead of quick-joining', async () => {
    mojangStub.nextStatus = null
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.deepStrictEqual(FakeProcessBuilder.lastLaunchOptions, { quickConnect: false })
})

test('a failed status ping falls back to the menus', async () => {
    mojangStub.failPing = true
    assert.strictEqual((await launchservice.launch()).ok, true)
    assert.deepStrictEqual(FakeProcessBuilder.lastLaunchOptions, { quickConnect: false })
})

/* ------------------------------------------------------------------ */
/* JDK download verification                                           */
/* ------------------------------------------------------------------ */

// Serve bytes over a local HTTP server: the JDK download streams with got
// (bounded by timeouts), so these tests exercise the real transfer.
function startHttpServer(handler){
    return new Promise((resolve) => {
        let requests = 0
        const sockets = new Set()
        const server = http.createServer((req, res) => {
            requests++
            handler(req, res)
        })
        server.on('connection', (socket) => {
            sockets.add(socket)
            socket.on('close', () => sockets.delete(socket))
        })
        server.listen(0, '127.0.0.1', () => resolve({
            url: `http://127.0.0.1:${server.address().port}/jdk.zip`,
            requestCount: () => requests,
            close: () => new Promise((done) => {
                for(const socket of sockets) {
                    socket.destroy()
                }
                server.close(done)
            })
        }))
    })
}

async function jdkFixture(t, served){
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-jdk-'))
    t.after(() => fs.remove(dir))
    const expected = Buffer.from('the real temurin archive bytes')
    const body = served(expected)
    const fixture = await startHttpServer((_req, res) => {
        res.writeHead(200, { 'content-length': body.length })
        res.end(body)
    })
    t.after(() => fixture.close())
    javaStub.nextAsset = {
        id: 'OpenJDK25U-jre_x64_windows_hotspot.zip',
        url: fixture.url,
        path: path.join(dir, 'jdk.zip'),
        size: expected.length,
        algo: 'sha256',
        hash: crypto.createHash('sha256').update(expected).digest('hex')
    }
    return { fixture, expected }
}

const JAVA_OPTS = { suggestedMajor: 25, supported: '>=25' }

// A CDN edge / proxy / dropped Wi-Fi that accepts the connection and then
// never sends a byte: no response, no error, no progress.
function startStallingServer() {
    return startHttpServer((_req, _res) => {
        // Deliberately never respond.
    })
}

// Regression test for issue #98: the JDK download had no timeout, so a
// connection that opened and then stalled never rejected and the Java install
// hung forever. With a short injected idle timeout javaDownload must resolve
// the normal failure result, and the partial archive must be gone so a retry
// cannot hash a half file.
test('a stalled JDK download times out and is reported instead of hanging', { timeout: 15000 }, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-jdk-stall-'))
    t.after(() => fs.remove(dir))
    const fixture = await startStallingServer()
    t.after(() => fixture.close())

    const assetPath = path.join(dir, 'jdk.zip')
    javaStub.nextAsset = {
        id: 'OpenJDK25U-jdk_x64_windows_hotspot.zip',
        url: fixture.url,
        path: assetPath,
        size: 1024,
        algo: 'sha256',
        hash: crypto.createHash('sha256').update('expected').digest('hex')
    }
    // The old path handed the transfer to helios-core's downloadFile, which
    // never settles on a stalled connection.
    const previousDownload = dlStub.nextDownload
    dlStub.nextDownload = () => new Promise(() => {})
    process.env.JDKDL_IDLE_TIMEOUT_MS = '300'
    process.env.JDKDL_REQUEST_TIMEOUT_MS = '1000'
    t.after(() => {
        delete process.env.JDKDL_IDLE_TIMEOUT_MS
        delete process.env.JDKDL_REQUEST_TIMEOUT_MS
        dlStub.nextDownload = previousDownload
    })

    const res = await settleWithin(launchservice.javaDownload(JAVA_OPTS), 5000)
    assert.strictEqual(res.ok, false, 'the stalled download must fail, not hang')
    assert.strictEqual(res.title, 'landing.systemScan.javaDownloadFailureTitle')
    assert.strictEqual(res.desc, 'landing.systemScan.javaDownloadFailureText')
    assert.strictEqual(fixture.requestCount(), 1, 'the download actually reached the server')
    assert.strictEqual(await fs.pathExists(assetPath), false, 'the partial archive is removed')
})

// A CDN edge that drops the connection mid-body: the first response is
// cut short, the second is complete. helios-core's downloadFile retried
// this; the bounded got stream must too.
test('a JDK download reset mid-body is retried and succeeds', { timeout: 20000 }, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-jdk-reset-'))
    t.after(() => fs.remove(dir))
    const expected = Buffer.from('the real temurin archive bytes')
    let requests = 0
    const fixture = await startHttpServer((_req, res) => {
        requests++
        res.writeHead(200, { 'content-length': expected.length })
        if(requests === 1){
            res.write(expected.subarray(0, 8))
            setTimeout(() => res.destroy(), 10)
            return
        }
        res.end(expected)
    })
    t.after(() => fixture.close())

    javaStub.nextAsset = {
        id: 'OpenJDK25U-jdk_x64_windows_hotspot.zip',
        url: fixture.url,
        path: path.join(dir, 'jdk.zip'),
        size: expected.length,
        algo: 'sha256',
        hash: crypto.createHash('sha256').update(expected).digest('hex')
    }
    process.env.JDKDL_RETRY_LIMIT = '1'
    t.after(() => { delete process.env.JDKDL_RETRY_LIMIT })

    const res = await settleWithin(launchservice.javaDownload(JAVA_OPTS), 5000)
    assert.strictEqual(res.ok, true, 'the retried download must succeed')
    assert.strictEqual(fixture.requestCount(), 2, 'the first attempt was dropped, the second completed')
})

// Windows can refuse to delete the half archive (file lock, antivirus). That
// must not turn the intended failure result into a rejected IPC call.
test('a failing partial-file cleanup still returns the normal failure result', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-jdk-cleanup-'))
    t.after(() => fs.remove(dir))
    const fixture = await startHttpServer((_req, res) => {
        res.writeHead(404)
        res.end()
    })
    t.after(() => fixture.close())

    javaStub.nextAsset = {
        id: 'OpenJDK25U-jdk_x64_windows_hotspot.zip',
        url: fixture.url,
        path: path.join(dir, 'jdk.zip'),
        size: 1024,
        algo: 'sha256',
        hash: crypto.createHash('sha256').update('expected').digest('hex')
    }

    const originalRemove = fs.remove
    let removeCalls = 0
    fs.remove = async () => {
        removeCalls++
        const err = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
        throw err
    }
    let res
    try {
        res = await launchservice.javaDownload(JAVA_OPTS)
    } finally {
        fs.remove = originalRemove
    }
    assert.strictEqual(removeCalls, 1, 'cleanup was attempted')
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.title, 'landing.systemScan.javaDownloadFailureTitle')
    assert.strictEqual(res.desc, 'landing.systemScan.javaDownloadFailureText')
})

test('a same-size tampered JDK download is rejected', async (t) => {
    const { fixture } = await jdkFixture(t, (expected) => Buffer.alloc(expected.length, 0x41))
    const res = await launchservice.javaDownload(JAVA_OPTS)
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.desc, 'landing.downloadJava.javaDownloadCorruptedError')
    assert.strictEqual(fixture.requestCount(), 1, 'the archive was really fetched')
})

test('a Temurin JDK download uses the pinned asset, not the floating latest', async (t) => {
    const { fixture } = await jdkFixture(t, (expected) => Buffer.alloc(expected.length, 0x41))
    // Pinned asset (real pin shape): hash of the genuine archive. The
    // floating-latest stub below would accept the tampered body, so a
    // pass here proves the pin was honored and verified anyway.
    pinStub.nextAsset = Object.assign({}, javaStub.nextAsset, { url: fixture.url })
    t.after(() => { pinStub.nextAsset = null })
    const tamperedHash = crypto.createHash('sha256').update(Buffer.alloc(javaStub.nextAsset.size, 0x41)).digest('hex')
    javaStub.nextAsset = Object.assign({}, pinStub.nextAsset, { hash: tamperedHash })

    const res = await launchservice.javaDownload({ suggestedMajor: 25, supported: '>=25', distribution: 'TEMURIN' })
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.desc, 'landing.downloadJava.javaDownloadCorruptedError')
})

test('a JDK extraction failure clears the OS progress bar', async (t) => {
    await jdkFixture(t, (expected) => expected)
    javaStub.extractError = new Error('extraction failed')
    t.after(() => { javaStub.extractError = null })
    events.length = 0
    const res = await launchservice.javaDownload(JAVA_OPTS)
    assert.strictEqual(res.ok, false)
    assert.ok(events.some(e => e.kind === 'javaIndeterminate'), 'the OS progress bar goes indeterminate while extracting')
    assert.ok(events.some(e => e.kind === 'javaClear'), 'the OS progress bar is cleared after a failed extraction')
})

test('a JDK download that matches its hash is installed', async (t) => {
    const { fixture } = await jdkFixture(t, (expected) => expected)
    const res = await launchservice.javaDownload(JAVA_OPTS)
    assert.strictEqual(res.ok, true)
    assert.strictEqual(fixture.requestCount(), 1, 'the archive was really fetched')
})

test('the managed runtime is Eclipse Temurin on every OS', async (t) => {
    await jdkFixture(t, (expected) => expected)
    assert.strictEqual((await launchservice.javaDownload(JAVA_OPTS)).ok, true)
    // helios-core downloads Corretto on macOS when the distribution is
    // unspecified; the launcher must name Temurin explicitly (issue #2).
    assert.strictEqual(javaStub.lastOpenJDKArgs[2], 'TEMURIN')
})

/* ------------------------------------------------------------------ */
/* World backups before launch                                        */
/* ------------------------------------------------------------------ */

test('worlds are backed up once, before the game is spawned', async () => {
    const instance = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-ls-worlds-'))
    FakeProcessBuilder.gameDir = instance
    const saves = path.join(instance, 'saves', 'Survival')
    await fs.ensureDir(saves)
    await fs.writeFile(path.join(saves, 'level.dat'), 'level')

    let backupsAtBuild = null
    FakeProcessBuilder.onBuild = () => {
        const root = path.join(instance, 'backups', 'worlds')
        backupsAtBuild = fs.existsSync(root)
            ? fs.readdirSync(root).filter(name => !name.startsWith('.'))
            : []
    }

    events.length = 0
    const res = await launchservice.launch()
    assert.strictEqual(res.ok, true)
    assert.strictEqual(worldBackupStub.calls.length, 1, 'exactly one backup per launch')
    assert.strictEqual(worldBackupStub.calls[0].instanceDir, instance)
    assert.strictEqual(backupsAtBuild.length, 1, 'the backup existed before the spawn')
    const backupDir = path.join(instance, 'backups', 'worlds', backupsAtBuild[0])
    assert.strictEqual(await fs.readFile(path.join(backupDir, 'Survival', 'level.dat'), 'utf8'), 'level')
    assert.strictEqual(await fs.readFile(path.join(saves, 'level.dat'), 'utf8'), 'level', 'saves are untouched')
    assert.ok(events.some(e => e.kind === 'details' && e.text === 'landing.dlAsync.backingUpWorlds'),
        'the player sees the backup step')
})

test('a world backup that throws does not stop the launch', async () => {
    worldBackupStub.failNext = true
    events.length = 0

    const res = await launchservice.launch()
    assert.strictEqual(res.ok, true)
    assert.strictEqual(worldBackupStub.calls.length, 1)
    assert.strictEqual(FakeProcessBuilder.children.length, 1, 'the game is still spawned')
    assert.strictEqual(events.some(e => e.kind === 'failure'), false, 'no launch failure is shown')
})

test('a copy-failed world backup still launches and leaves no temp folder', async () => {
    const instance = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-ls-worlds-'))
    FakeProcessBuilder.gameDir = instance
    await fs.ensureDir(path.join(instance, 'saves', 'Survival'))
    await fs.writeFile(path.join(instance, 'saves', 'Survival', 'level.dat'), 'level')

    const originalCopy = fs.copy
    fs.copy = async () => { throw new Error('disk full') }
    let res
    try {
        res = await launchservice.launch()
    } finally {
        fs.copy = originalCopy
    }

    assert.strictEqual(res.ok, true)
    assert.strictEqual(FakeProcessBuilder.children.length, 1, 'the game is still spawned')
    const entries = await fs.readdir(path.join(instance, 'backups', 'worlds'))
    assert.deepStrictEqual(entries.filter(name => name.startsWith('.tmp-')), [], 'no temp folder is left')
    assert.deepStrictEqual(entries.filter(name => !name.startsWith('.')), [], 'no final backup is left')
})

test('a refused launch does not back up worlds', async () => {
    assert.strictEqual((await launchservice.launch()).ok, true)
    worldBackupStub.calls.length = 0

    const second = await launchservice.launch()
    assert.strictEqual(second.ok, false)
    assert.strictEqual(second.alreadyRunning, true)
    assert.strictEqual(worldBackupStub.calls.length, 0, 'nothing is copied when no game is spawned')
})
