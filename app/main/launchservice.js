// @ts-check
/**
 * launchservice.js — the launch pipeline, main-process side.
 *
 * Ported from the renderer's landing.js (dlAsync / asyncSystemScan /
 * downloadJava) when the renderer lost node access. The UI feedback that
 * used to be direct DOM calls is emitted as launch events which the
 * renderer translates into the same progress UI. Language strings are
 * resolved here so raw pipeline text never has to be interpreted by the
 * renderer beyond plain display.
 */
const { app } = require('electron')
const fs = require('fs-extra')
const got = /** @type {import('got').Got} */ (/** @type {unknown} */ (require('got')))
const path = require('path')
const { pipeline } = require('stream/promises')
const { LoggerUtil }        = require('helios-core')
const { validateLocalFile } = require('helios-core/common')
const {
    DistributionIndexProcessor,
    MojangIndexProcessor
}                            = require('helios-core/dl')
const {
    validateSelectedJvm,
    ensureJavaDirIsRoot,
    javaExecFromRoot,
    discoverBestJvmInstallation,
    latestOpenJDK,
    extractJdk
}                            = require('helios-core/java')
const { JdkDistribution }    = require('helios-distribution-types')
const { getServerStatus }    = require('helios-core/mojang')

const { ImperiumRepair } = require('../assets/js/assetdl')
const { reapStaleManagedModules } = require('../assets/js/managedmodcleanup')
const ProcessBuilder     = require('../assets/js/processbuilder')
const DiscordWrapper     = require('../assets/js/discordwrapper')
const CrashScreen        = require('../assets/js/crashscreen')
const { PINNED_TEMURIN_MAJOR, pinnedTemurinAsset } = require('./jdkpin')
const CrashGuard         = require('./crashguard')
const GameProcessRecord  = require('./gameprocessrecord')
const { createTracker, tailGameLog } = require('./gameprogress')
const WorldBackup        = require('./worldbackup')

const loggerLaunchSuite = LoggerUtil.getLogger('LaunchSuite')
const loggerLanding     = LoggerUtil.getLogger('Landing')

// Keep reference to the active game process (owned here now).
let proc = null
// Is DiscordRPC enabled
let hasRPC = false
// Set while a launch() is running; the renderer's hidden button is not a
// guard against a double click or an overlapping Retry All.
let launching = false

let emit = (_event) => {}
let core = null
// The data directory the distribution paths were resolved against at startup.
// ConfigManager can change it mid-session, but the loaded distribution and its
// injected directories cannot follow safely: require a restart before launching.
let activeDataDirectory = null

/**
 * Wire the service dependencies.
 *
 * @param {Object} launchercore The launcher core module.
 * @param {function(Object): void} emitFn The launch event emitter.
 */
exports.init = function(launchercore, emitFn){
    core = launchercore
    emit = emitFn
    activeDataDirectory = path.resolve(core.ConfigManager.getDataDirectory())
    CrashScreen.setDispatch((payload) => emitFn({ kind: 'crashReport', payload }))
}

/**
 * Whether the Data Directory setting changed since this process started.
 * The loaded distribution still resolves against the old root, so launching
 * now could sync the new pack and then reap it as stale.
 *
 * @returns {boolean}
 */
exports.isRestartRequired = function(){
    return activeDataDirectory != null
        && path.resolve(core.ConfigManager.getDataDirectory()) !== activeDataDirectory
}

/**
 * Resolve the language string for a key.
 */
function L(key, placeholders){
    return core.LangLoader.queryJS(key, placeholders)
}

// A connection that opens and then stops sending must reject the JDK download
// instead of hanging the Java install forever (issue #98). `socket` is an idle
// timeout: it fires when no data arrives for this long, however large the
// archive is. `request` caps each transfer attempt so a trickle that never
// idles still ends. The 30-minute request cap is deliberate and matches assetdl's:
// the pinned archive is ~141 MB, i.e. about 0.6 Mbps sustained, so a very slow
// connection can raise it with JDKDL_REQUEST_TIMEOUT_MS rather than being cut
// off. JDKDL_IDLE_TIMEOUT_MS likewise overrides the idle timeout.
const JDK_DOWNLOAD_IDLE_TIMEOUT_MS = () => Number.parseInt(process.env.JDKDL_IDLE_TIMEOUT_MS || '30000', 10) || 30000
const JDK_DOWNLOAD_REQUEST_TIMEOUT_MS = () => Number.parseInt(process.env.JDKDL_REQUEST_TIMEOUT_MS || '1800000', 10) || 1800000
// Transient connection failures (a CDN edge dropping the socket, a DNS
// hiccup) are retried with got's own retry ladder. Timeouts are deliberately
// not in this list: issue #98 bounds a stalled connection, and retrying it
// would multiply that bound. JDKDL_RETRY_LIMIT overrides the count.
const JDK_DOWNLOAD_RETRY_LIMIT = () => {
    const parsed = Number.parseInt(process.env.JDKDL_RETRY_LIMIT || '5', 10)
    return Number.isNaN(parsed) ? 5 : Math.max(0, parsed)
}
const JDK_DOWNLOAD_RETRY_ERROR_CODES = [
    'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH', 'ENOTFOUND', 'EPIPE'
]

/**
 * Stream the JDK archive to disk with bounded timeouts and retries, reporting
 * progress. Each retried attempt restarts the file from zero, so the archive
 * on disk is always one complete attempt, never a concatenation.
 *
 * @param {Object} asset The JDK download asset (url, path, size).
 * @param {function(Object): void} onProgress Progress callback.
 * @returns {Promise.<void>}
 */
async function downloadJdkArchive(asset, onProgress){
    await fs.ensureDir(path.dirname(asset.path))
    const retryLimit = JDK_DOWNLOAD_RETRY_LIMIT()
    let retries = 0
    for(;;){
        const downloadStream = got.stream(asset.url, {
            timeout: {
                request: JDK_DOWNLOAD_REQUEST_TIMEOUT_MS(),
                socket: JDK_DOWNLOAD_IDLE_TIMEOUT_MS()
            },
            retry: {
                limit: retryLimit,
                methods: ['GET'],
                errorCodes: JDK_DOWNLOAD_RETRY_ERROR_CODES
            }
        })
        // got counts from the stream's own retryCount: carry it over so the
        // limit covers the whole download, not each attempt.
        downloadStream.retryCount = retries
        // 'w' truncates: a retried attempt must not append to the bytes the
        // dropped attempt already wrote.
        const fileWriterStream = fs.createWriteStream(asset.path)
        downloadStream.on('downloadProgress', onProgress)
        let nextRetry = null
        // got only retries a stream when a 'retry' listener is attached.
        downloadStream.once('retry', (retryCount) => { nextRetry = retryCount })
        try {
            await pipeline(downloadStream, fileWriterStream)
        } catch(err){
            // On a retry got destroys the stream without an error, so the
            // pipeline rejects with a premature close. That is expected.
            if(nextRetry == null){
                throw err
            }
        } finally {
            fileWriterStream.destroy()
        }
        if(nextRetry == null){
            return
        }
        retries = nextRetry
    }
}

// Joined server / launch detection regexes (unchanged from landing.js).
const GAME_JOINED_REGEX = /\[.+\]: Sound engine started/
// One bar for the whole launch: each phase owns a slice, so it never resets to 0
// between phases and never sits at 100% while the game is still loading.
const PHASE = { info: 0, files: [3, 30], download: [30, 55], prepare: 57, game: 60 }
// If the game never logs its ready line (a modded client logging less, say), stop
// showing the launch progress after this long rather than spinning forever.
const GAME_READY_TIMEOUT = 180000

const slice = (range, percent) => Math.round(range[0] + (range[1] - range[0]) * Math.max(0, Math.min(100, percent)) / 100)

/**
 * First stage of the launch button flow: resolve the selected server and
 * decide whether the stored Java executable is usable, or a system scan
 * is required. The renderer uses the result to pick between launching
 * directly and the Java scan/download overlay flow.
 *
 * @returns {Promise.<Object>} {status: 'ready'} | {status: 'scan', effectiveJavaOptions}
 */
exports.launchPrepare = async function(){
    if(exports.isRestartRequired()){
        return {
            status: 'error',
            error: {
                title: L('landing.launch.restartRequiredTitle'),
                desc: L('landing.launch.restartRequiredText')
            }
        }
    }
    const distro = await core.DistroAPI.getDistribution()
    const server = distro.getServerById(core.ConfigManager.getSelectedServer())
    if(server == null){
        return {
            status: 'error',
            error: {
                title: L('landing.launch.failureTitle'),
                desc: L('landing.launch.failureText')
            }
        }
    }

    const jExe = core.ConfigManager.getJavaExecutable(core.ConfigManager.getSelectedServer())
    if(jExe == null){
        return { status: 'scan', effectiveJavaOptions: server.effectiveJavaOptions }
    }

    const details = await validateSelectedJvm(ensureJavaDirIsRoot(jExe), server.effectiveJavaOptions.supported)
    if(details != null){
        return { status: 'ready' }
    }
    return { status: 'scan', effectiveJavaOptions: server.effectiveJavaOptions }
}

/**
 * Scan the system for a valid Java installation. When one is found it is
 * stored as the selected server's executable.
 *
 * @param {Object} effectiveJavaOptions The server's effective java options.
 * @returns {Promise.<Object>} {found: true, javaExec} | {found: false}
 */
exports.javaScan = async function(effectiveJavaOptions){
    emit({ kind: 'details', text: L('landing.systemScan.checking') })
    emit({ kind: 'loading', value: true })
    emit({ kind: 'progress', percent: 0 })

    const jvmDetails = await discoverBestJvmInstallation(
        core.ConfigManager.getDataDirectory(),
        effectiveJavaOptions.supported
    )

    if(jvmDetails == null){
        emit({ kind: 'loading', value: false })
        return { found: false }
    }

    const javaExec = javaExecFromRoot(jvmDetails.path)
    core.ConfigManager.setJavaExecutable(core.ConfigManager.getSelectedServer(), javaExec)
    core.ConfigManager.save()
    return { found: true, javaExec }
}

/**
 * Download and extract a JDK for the server's suggested major version.
 * Progress is reported through the launch events; the returned promise
 * settles when the JDK is installed and stored in the config.
 *
 * @param {Object} effectiveJavaOptions The server's effective java options.
 * @returns {Promise.<Object>} {ok: true, javaExec} | {ok: false, title, desc}
 */
exports.javaDownload = async function(effectiveJavaOptions){
    let asset
    try {
        // Temurin downloads are pinned to exact release assets (URL +
        // size + sha256, see jdkpin.js) instead of floating on the
        // latest GA at launch time. An explicit Corretto preference
        // keeps the old path; an unpinned platform falls back to it.
        if(effectiveJavaOptions.distribution !== 'CORRETTO'){
            asset = pinnedTemurinAsset(
                effectiveJavaOptions.suggestedMajor,
                core.ConfigManager.getDataDirectory()
            )
            if(asset == null && effectiveJavaOptions.suggestedMajor === PINNED_TEMURIN_MAJOR){
                loggerLanding.warn('No pinned Temurin JDK for this platform; falling back to the latest download.')
            }
        }
        asset ??= await latestOpenJDK(
            effectiveJavaOptions.suggestedMajor,
            core.ConfigManager.getDataDirectory(),
            // Issue #2: a managed Temurin 25 runtime on every OS. helios-core
            // falls back to Corretto on macOS when the index names no
            // distribution, so make the launcher's choice explicit.
            effectiveJavaOptions.distribution || JdkDistribution.TEMURIN
        )
    } catch(err){
        loggerLanding.error('Unhandled error in Java Download', err)
    }
    if(asset == null){
        return {
            ok: false,
            title: L('landing.systemScan.javaDownloadFailureTitle'),
            desc: L('landing.systemScan.javaDownloadFailureText')
        }
    }

    let received = 0
    try {
        await downloadJdkArchive(asset, ({ transferred }) => {
            received = transferred
            emit({ kind: 'downloadProgress', percent: Math.trunc((transferred/asset.size)*100) })
        })
    } catch(err){
        loggerLanding.error('Unhandled error in Java Download', err)
        // Never leave a half archive behind: a retry would hash it as if it
        // were a complete download. A failed cleanup (Windows file lock,
        // antivirus) is logged, not thrown: the player still gets the normal
        // failure result instead of a rejected IPC call.
        try {
            await fs.remove(asset.path)
        } catch(cleanupErr){
            loggerLanding.warn('Java Download: could not remove the partial archive.', cleanupErr)
        }
        return {
            ok: false,
            title: L('landing.systemScan.javaDownloadFailureTitle'),
            desc: L('landing.systemScan.javaDownloadFailureText')
        }
    }
    emit({ kind: 'downloadProgress', percent: 100 })

    if(received != asset.size){
        loggerLanding.warn(`Java Download: Expected ${asset.size} bytes but received ${received}`)
    }
    // Always verify: a same-size tampered archive must not reach extraction.
    try {
        if(!await validateLocalFile(asset.path, asset.algo, asset.hash)){
            loggerLaunchSuite.error(`Hashes do not match, ${asset.id} may be corrupted.`)
            return {
                ok: false,
                title: L('landing.systemScan.javaDownloadFailureTitle'),
                desc: L('landing.downloadJava.javaDownloadCorruptedError')
            }
        }
    } catch(err){
        loggerLanding.error('Unhandled error in Java Download', err)
        return {
            ok: false,
            title: L('landing.systemScan.javaDownloadFailureTitle'),
            desc: L('landing.systemScan.javaDownloadFailureText')
        }
    }

    // Show installing progress bar.
    emit({ kind: 'javaIndeterminate' })

    const eLStr = L('landing.downloadJava.extractingJava')
    let dotStr = ''
    emit({ kind: 'details', text: eLStr })
    const extractListener = setInterval(() => {
        if(dotStr.length >= 3){
            dotStr = ''
        } else {
            dotStr += '.'
        }
        emit({ kind: 'details', text: eLStr + dotStr })
    }, 750)

    let newJavaExec
    try {
        newJavaExec = await extractJdk(asset.path)
    } catch(err){
        loggerLanding.error('Unhandled error during Java extraction.', err)
        return {
            ok: false,
            title: L('landing.systemScan.javaDownloadFailureTitle'),
            desc: L('landing.systemScan.javaDownloadFailureText')
        }
    } finally {
        clearInterval(extractListener)
        // Extraction succeeded or failed: the OS progress bar must not be
        // left indeterminate either way.
        emit({ kind: 'javaClear' })
    }

    core.ConfigManager.setJavaExecutable(core.ConfigManager.getSelectedServer(), newJavaExec)
    core.ConfigManager.save()
    emit({ kind: 'details', text: L('landing.downloadJava.javaInstalled') })

    return { ok: true, javaExec: newJavaExec }
}

/**
 * Validate a user-provided Java executable path against the selected
 * server's supported range.
 *
 * @param {string} execPath The executable path.
 * @returns {Promise.<Object|null>} JVM details, or null when invalid.
 */
exports.validateJvm = async function(execPath){
    const distro = await core.DistroAPI.getDistribution()
    const server = distro.getServerById(core.ConfigManager.getSelectedServer())
    if(server == null){
        return null
    }
    return await validateSelectedJvm(ensureJavaDirIsRoot(execPath), server.effectiveJavaOptions.supported)
}

/**
 * The full launch pipeline (former dlAsync). Reports progress through
 * launch events; resolves with {ok} when the game process has been built.
 *
 * @param {boolean} login Whether to launch the game after syncing.
 * @returns {Promise.<Object>} {ok: true} on a successful build, otherwise
 * the failure has already been emitted as a failure event.
 */
exports.launch = async function(login = true){
    // `launching` only covers the pipeline; the game itself can outlive it
    // (detached by default). The in-memory proc handle is lost when the
    // launcher restarts, so the persisted record is consulted too: a second
    // JVM on the same instance folder would share latest.log, options.txt,
    // saves and the server list.
    if(exports.isGameRunning()){
        loggerLaunchSuite.warn('Launch requested while the game is already running, ignoring.')
        emit({ kind: 'failure', title: L('landing.launch.alreadyRunningTitle'), desc: L('landing.launch.alreadyRunningText') })
        return { ok: false, busy: true, alreadyRunning: true }
    }
    if(launching){
        loggerLaunchSuite.warn('Launch requested while another launch is in progress, ignoring.')
        return { ok: false, busy: true }
    }
    launching = true
    try {
        return await runLaunch(login)
    } finally {
        launching = false
    }
}

/**
 * The persisted record of a game this launcher started that is still
 * running. The in-memory proc handle is lost when the launcher restarts;
 * a record whose process is gone (or whose pid was reused) is stale and
 * returns null instead of blocking.
 *
 * @returns {Object|null}
 */
function runningGameRecord(){
    if(core == null){
        return null
    }
    try {
        return GameProcessRecord.getActiveRecord(core.ConfigManager.getLauncherDirectory())
    } catch(err) {
        loggerLaunchSuite.warn('Unable to check the running-game record.', err)
        return null
    }
}

/**
 * @returns {boolean} Whether a game process started by this launcher is
 * still running, in this launcher process or recorded by an earlier one.
 */
exports.isGameRunning = function(){
    return proc != null || runningGameRecord() != null
}

/**
 * Whether the selected server answers its status ping. A missing host or a
 * ping error counts as offline: the player lands in the main menu instead of
 * a quick-join into a dead server.
 *
 * @param {Object} serv The distribution server.
 * @returns {Promise.<boolean>}
 */
async function checkServerOnline(serv){
    if(serv == null || serv.hostname == null){
        return false
    }
    const status = await getServerStatus(47, serv.hostname, serv.port)
    return status != null
}

/**
 * Back up the instance's worlds before the game starts.
 *
 * Awaited on purpose: the game must not write saves while they are copied.
 * It is never fatal - a full disk or a locked world must not stop the player
 * from playing - so every failure is logged and the launch continues. The
 * worldbackup module only reads saves/, skips worlds unchanged since the
 * newest backup and keeps the newest 3 of its own backups.
 *
 * @param {string} instanceDir The ProcessBuilder game directory.
 */
async function backupWorldsBeforeLaunch(instanceDir){
    emit({ kind: 'details', text: L('landing.dlAsync.backingUpWorlds') })
    try {
        const result = await WorldBackup.backupWorlds({
            instanceDir,
            log: (line) => loggerLaunchSuite.info(line)
        })
        if(result.created){
            loggerLaunchSuite.info(`World backup created at ${result.backupDir}`)
        } else {
            loggerLaunchSuite.info(`World backup skipped (${result.reason}).`)
        }
    } catch(err) {
        loggerLaunchSuite.warn('World backup failed; the launch continues.', err)
    }
}

async function runLaunch(login){
    if(exports.isRestartRequired()){
        emit({ kind: 'failure', title: L('landing.launch.restartRequiredTitle'), desc: L('landing.launch.restartRequiredText') })
        emit({ kind: 'loading', value: false })
        return { ok: false }
    }
    emit({ kind: 'details', text: L('landing.dlAsync.loadingServerInfo') })
    emit({ kind: 'progress', percent: PHASE.info })

    let distro
    try {
        distro = await core.DistroAPI.refreshDistributionOrFallback()
    } catch(err){
        loggerLaunchSuite.error('Unable to refresh distribution index.', err)
        emit({ kind: 'failure', title: L('landing.dlAsync.fatalError'), desc: L('landing.dlAsync.unableToLoadDistributionIndex') })
        emit({ kind: 'loading', value: false })
        return { ok: false }
    }

    // The selected server can vanish from the index between launches. Resolve
    // it to the main server (as startup does) so a stale selection never
    // crashes the launch with a missing server.
    let serv = distro.getServerById(core.ConfigManager.getSelectedServer())
    if(serv == null){
        const main = distro.getMainServer()
        if(main != null){
            loggerLaunchSuite.warn('Selected server is not in the distribution; switching to the main server.')
            core.ConfigManager.setSelectedServer(main.rawServer.id)
            core.ConfigManager.save()
            serv = main
        }
    }
    if(serv == null){
        loggerLaunchSuite.error('The distribution has no server to launch.')
        emit({ kind: 'failure', title: L('landing.launch.failureTitle'), desc: L('landing.launch.failureText') })
        emit({ kind: 'loading', value: false })
        return { ok: false }
    }

    // The renderer refreshes its server selection and the news panel off
    // the refreshed index.
    emit({ kind: 'distroRefreshed', summary: core.buildSummary(distro) })

    // Issue #2: quick-join only when the server answers its status ping;
    // an offline server would drop the player on a disconnect screen. The
    // ping runs alongside the file sync, so its timeout never delays launch.
    const serverOnline = checkServerOnline(serv).catch(() => false)

    if(login && core.ConfigManager.getSelectedAccount() == null){
        loggerLanding.error('You must be logged into an account.')
        emit({ kind: 'loading', value: false })
        return { ok: false }
    }

    emit({ kind: 'details', text: L('landing.dlAsync.pleaseWait') })
    emit({ kind: 'loading', value: true })
    emit({ kind: 'progress', percent: PHASE.files[0] })

    const repairModule = new ImperiumRepair(
        core.ConfigManager.getCommonDirectory(),
        core.ConfigManager.getInstanceDirectory(),
        core.ConfigManager.getLauncherDirectory(),
        core.ConfigManager.getSelectedServer(),
        core.DistroAPI.isDevMode()
    )

    // Tracks whether a failure of this sync has already been surfaced to
    // the user. The receiver child exits non-zero after reporting an
    // error, and the 'close' handler must not overwrite the actionable
    // failure overlay with a generic one.
    const syncState = {
        completed: false,
        failureShown: false
    }

    repairModule.spawnReceiver()

    repairModule.childProcess.on('error', (err) => {
        loggerLaunchSuite.error('Error during launch', err)
        syncState.failureShown = true
        emit({ kind: 'clearFileProgress' })
        emit({ kind: 'failure', title: L('landing.dlAsync.errorDuringLaunchTitle'), desc: err.message || L('landing.dlAsync.errorDuringLaunchText') })
    })
    repairModule.childProcess.on('close', (code, _signal) => {
        if(code !== 0 && !syncState.completed && !syncState.failureShown){
            loggerLaunchSuite.error(`Asset download module exited with code ${code}, assuming error.`)
            syncState.failureShown = true
            emit({ kind: 'clearFileProgress' })
            emit({ kind: 'failure', title: L('landing.dlAsync.errorDuringLaunchTitle'), desc: L('landing.dlAsync.seeConsoleForDetails') })
        }
    })

    loggerLaunchSuite.info('Validating files.')
    emit({ kind: 'details', text: L('landing.dlAsync.validatingFileIntegrity') })
    let invalidFileCount = 0
    try {
        invalidFileCount = await repairModule.verifyFiles((percent, checked, total) => {
            emit({ kind: 'progress', percent: slice(PHASE.files, percent) })
            if(total != null){
                emit({ kind: 'details', text: L('landing.dlAsync.checkingFiles', { checked: checked.toLocaleString(), total: total.toLocaleString() }) })
            }
        })
        emit({ kind: 'progress', percent: PHASE.files[1] })
    } catch (err){
        loggerLaunchSuite.error('Error during file validation.')
        syncState.failureShown = true
        emit({ kind: 'failure', title: L('landing.dlAsync.errorDuringFileVerificationTitle'), desc: err.displayable || L('landing.dlAsync.seeConsoleForDetails') })
        return { ok: false }
    }

    if(invalidFileCount > 0){
        loggerLaunchSuite.info('Downloading files.')
        emit({ kind: 'details', text: L('landing.dlAsync.downloadingFiles') })
        emit({ kind: 'progress', percent: PHASE.download[0] })
        emit({ kind: 'clearFileProgress' })
        try {
            await repairModule.download(
                percent => {
                    emit({ kind: 'downloadProgress', percent: slice(PHASE.download, percent) })
                },
                file => {
                    emit({ kind: 'fileProgress', text: L('landing.dlAsync.downloadingFile', {
                        index: file.index,
                        count: file.count,
                        file: file.name,
                        percent: file.percent != null ? file.percent : 0
                    })})
                },
                retry => {
                    emit({ kind: 'fileRetry', text: L('landing.dlAsync.retryingFile', {
                        attempt: retry.attempt,
                        max: retry.max,
                        file: retry.name
                    })})
                }
            )
            emit({ kind: 'downloadProgress', percent: PHASE.download[1] })
        } catch(err){
            loggerLaunchSuite.error('Error during file download.')
            syncState.failureShown = true
            emit({ kind: 'clearFileProgress' })
            emit({ kind: 'downloadFailure', title: L('landing.dlAsync.errorDuringFileDownloadTitle'), desc: err.displayable || L('landing.dlAsync.seeConsoleForDetails') })
            return { ok: false }
        }
    } else {
        loggerLaunchSuite.info('No invalid files, skipping download.')
    }

    syncState.completed = true
    emit({ kind: 'clearFileProgress' })
    emit({ kind: 'javaClear' })

    repairModule.destroyReceiver()

    // Issue #14: the sync just verified every referenced mod in place, so
    // launcher-managed versions that fell out of the distribution can be
    // reaped safely. Cleanup must never take the launch down with it.
    try {
        const { removed } = await reapStaleManagedModules(
            distro,
            core.ConfigManager.getCommonDirectory()
        )
        if(removed.length > 0){
            loggerLaunchSuite.info(`Removed ${removed.length} stale launcher-managed mod file(s) no longer in the distribution.`)
        }
    } catch(err) {
        loggerLaunchSuite.warn('Stale managed-mod cleanup failed; the launch continues.', err)
    }

    emit({ kind: 'details', text: L('landing.dlAsync.preparingToLaunch') })
    emit({ kind: 'progress', percent: PHASE.prepare })

    const mojangIndexProcessor = new MojangIndexProcessor(
        core.ConfigManager.getCommonDirectory(),
        serv.rawServer.minecraftVersion)
    const distributionIndexProcessor = new DistributionIndexProcessor(
        core.ConfigManager.getCommonDirectory(),
        distro,
        serv.rawServer.id
    )

    const modLoaderData = await distributionIndexProcessor.loadModLoaderVersionJson()
    const versionData = await mojangIndexProcessor.getVersionJson()

    if(login){
        const authUser = core.ConfigManager.getSelectedAccount()
        loggerLaunchSuite.info(`Sending selected account (${authUser.displayName}) to ProcessBuilder.`)
        const pb = new ProcessBuilder(serv, versionData, modLoaderData, authUser, app.getVersion(), { quickConnect: await serverOnline })

        const escapedName = authUser.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const SERVER_JOINED_REGEX = new RegExp(`\\[.+\\]: \\[CHAT\\] ${escapedName} joined the game`)

        let child = null
        let loadCompleted = false
        let readyTimer = null
        let stopTail = () => {}
        const onLoadComplete = () => {
            if(loadCompleted){
                return
            }
            loadCompleted = true
            clearTimeout(readyTimer)
            stopTail()
            emit({ kind: 'gameLaunched' })
            if(hasRPC){
                DiscordWrapper.updateDetails(L('landing.discord.loading'))
                child.stdout.on('data', gameStateChange)
            }
            child.stderr.removeListener('data', gameErrorListener)
        }
        // Follow the game's own log through its startup and keep the bar moving
        // until it is actually ready, instead of hiding at "Loading Minecraft".
        const gameProgress = createTracker()
        const tempListener = function(data){
            const stage = gameProgress.feed(data)
            if(stage != null){
                emit({ kind: 'progress', percent: slice([PHASE.game, 100], (stage.percent - PHASE.game) * 100 / (100 - PHASE.game)) })
                emit({ kind: 'details', text: L(`landing.dlAsync.${stage.key}`) })
                if(stage.done){
                    onLoadComplete()
                }
            }
        }

        // Listener for Discord RPC.
        const gameStateChange = function(data){
            data = data.trim()
            if(SERVER_JOINED_REGEX.test(data)){
                DiscordWrapper.updateDetails(L('landing.discord.joined'))
            } else if(GAME_JOINED_REGEX.test(data)){
                DiscordWrapper.updateDetails(L('landing.discord.joining'))
            }
        }

        const gameErrorListener = function(data){
            data = data.trim()
            if(data.indexOf('Could not find or load main class net.minecraft.launchwrapper.Launch') > -1){
                loggerLaunchSuite.error('Game launch failed, LaunchWrapper was not downloaded properly.')
                emit({ kind: 'failure', title: L('landing.dlAsync.errorDuringLaunchTitle'), desc: L('landing.dlAsync.launchWrapperNotDownloaded') })
            }
        }

        // Right before the spawn: back up the worlds once, never fatally.
        await backupWorldsBeforeLaunch(pb.gameDir)
        emit({ kind: 'details', text: L('landing.dlAsync.launchingGame') })
        emit({ kind: 'progress', percent: PHASE.game })

        try {
            // Build Minecraft process.
            child = pb.build()
            proc = child
            // Persist the running game before any exit can be missed: the
            // game is detached, so a launcher restart must still see it.
            try {
                const record = GameProcessRecord.begin(core.ConfigManager.getLauncherDirectory(), {
                    pid: child.pid,
                    instanceDir: pb.gameDir
                })
                if(record == null){
                    loggerLaunchSuite.warn('Unable to record the running game; a reopened launcher will not see it.')
                }
            } catch(err) {
                loggerLaunchSuite.warn('Unable to record the running game; a reopened launcher will not see it.', err)
            }
            emit({ kind: 'gameStarted' })
            const startedAt = Date.now()
            // Optimistic marker: closing the launcher during this detached
            // launch means the exit below is never observed, and the next
            // launch must still skip auto-connect once (issue #30).
            CrashGuard.beginLaunch(core.ConfigManager)

            // Follow the game's latest.log (not stdout, which does not reach the
            // launcher on every setup) to drive the startup stages.
            stopTail = tailGameLog(pb.gameDir, tempListener)
            child.stderr.on('data', gameErrorListener)

            emit({ kind: 'details', text: L('landing.dlAsync.gameStarting') })
            readyTimer = setTimeout(onLoadComplete, GAME_READY_TIMEOUT)

            // Init Discord Hook
            if(distro.rawDistribution.discord != null && serv.rawServer.discord != null){
                DiscordWrapper.initRPC(distro.rawDistribution.discord, serv.rawServer.discord)
                hasRPC = true
            }
            // spawn reports a Java executable it can't start (missing, relative to
            // the game folder, blocked) as 'error' and never 'close'. Unhandled, that
            // crashed the main process and the launch hung at "Starting Minecraft".
            child.on('error', (err) => {
                loggerLaunchSuite.error('The game process could not be started.', err)
                CrashGuard.clearPendingLaunch(core.ConfigManager)
                stopTail()
                clearTimeout(readyTimer)
                if(proc === child){
                    proc = null
                    GameProcessRecord.clear(core.ConfigManager.getLauncherDirectory())
                    emit({ kind: 'gameExited' })
                }
                emit({ kind: 'failure', title: L('landing.dlAsync.errorDuringLaunchTitle'), desc: L('landing.dlAsync.gameStartFailed') })
            })
            child.on('close', (code, _signal) => {
                if(CrashGuard.recordExit(core.ConfigManager, code, Date.now() - startedAt)){
                    loggerLaunchSuite.warn(`Game exited with code ${code} shortly after launch; the next launch will open the menus instead of auto-connecting.`)
                }
                stopTail()
                clearTimeout(readyTimer)
                if(hasRPC){
                    loggerLaunchSuite.info('Shutting down Discord Rich Presence..')
                    DiscordWrapper.shutdownRPC()
                    hasRPC = false
                }
                if(proc === child){
                    proc = null
                    GameProcessRecord.clear(core.ConfigManager.getLauncherDirectory())
                    emit({ kind: 'gameExited' })
                }
            })

        } catch(err){
            loggerLaunchSuite.error('Error during launch', err)
            emit({ kind: 'failure', title: L('landing.dlAsync.errorDuringLaunchTitle'), desc: L('landing.dlAsync.checkConsoleForDetails') })
            return { ok: false }
        }
    }

    return { ok: true }
}
