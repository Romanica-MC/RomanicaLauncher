/**
 * crashguard.js - stops the auto-join crash loop.
 *
 * With auto-connect on, a game that crashes shortly after joining relaunches
 * straight back into the same server and crashes again, and the player never
 * reaches the menus to change anything (field report 2026-10-25: an old 8 GB
 * PC crashing ~15 s after joining). After an early crash, the next launch skips
 * auto-connect once. The player's auto-connect setting itself is left alone.
 *
 * The game usually launches detached and unref'd, so the player can close
 * the launcher while it runs and its exit is then never observed. The skip
 * flag is therefore also set optimistically at spawn (beginLaunch) and
 * cleared again when an exit is observed (recordExit). A flag nobody cleared -
 * the launcher died first - is consumed by the next launch however late that
 * happens: it only knows when the game started, never how long it ran, so a
 * late reopen cannot tell an unobserved early crash from a long healthy
 * detached session (issue #84). Suspending auto-connect once costs a manual
 * join; assuming a long session costs the crash loop this guard exists for.
 */
const path = require('path')
const { LoggerUtil } = require('helios-core')
const OptionsPreset = require('../assets/js/optionspreset')

const logger = LoggerUtil.getLogger('CrashGuard')

// A crash this soon after launch counts as "early": long enough to cover
// startup, the join and the first minutes of loading on a slow PC.
const EARLY_CRASH_WINDOW_MS = 10 * 60 * 1000

/**
 * The instance directory of the selected server, when the config manager
 * knows one (the renderer mirror and test doubles may not).
 *
 * @param {Object|null} configManager The launcher ConfigManager.
 * @returns {string|null} The instance directory, or null.
 */
function instanceDirFor(configManager){
    if(typeof configManager?.getInstanceDirectory !== 'function' || typeof configManager?.getSelectedServer !== 'function'){
        return null
    }
    const base = configManager.getInstanceDirectory()
    const serverId = configManager.getSelectedServer()
    if(typeof base !== 'string' || base.length === 0 || typeof serverId !== 'string' || serverId.length === 0){
        return null
    }
    return path.join(base, serverId)
}

/**
 * Whether a game exit should suspend auto-connect for the next launch.
 *
 * @param {number|null} code The game's exit code (null when killed by a signal).
 * @param {number} runtimeMs How long the game ran.
 * @returns {boolean} True for a non-zero exit within the early-crash window.
 */
exports.isEarlyCrash = function(code, runtimeMs){
    if(code == null || code === 0){
        return false
    }
    return runtimeMs >= 0 && runtimeMs < EARLY_CRASH_WINDOW_MS
}

/**
 * Record an optimistic pending-launch marker at spawn.
 *
 * Set after any previous marker was consumed while building this launch's
 * arguments, so a game whose exit is never observed (the launcher was
 * closed during a detached launch) still leaves the suspension behind for
 * the next launch. recordExit or clearPendingLaunch clears it again when the
 * exit is known.
 *
 * @param {Object} configManager The launcher ConfigManager.
 */
exports.beginLaunch = function(configManager){
    configManager.setSkipAutoConnectOnce(true)
    configManager.save()
}

/**
 * Clear the pending marker without consuming it: the game never started.
 *
 * @param {Object} configManager The launcher ConfigManager.
 */
exports.clearPendingLaunch = function(configManager){
    if(configManager.getSkipAutoConnectOnce()){
        configManager.setSkipAutoConnectOnce(false)
        configManager.save()
    }
}

/**
 * Record an observed game exit. After an early crash, skip auto-connect on
 * the next launch. A clean, late or signal exit clears the optimistic
 * marker from beginLaunch, so following launches behave normally.
 *
 * @param {Object} configManager The launcher ConfigManager.
 * @param {number|null} code The game's exit code.
 * @param {number} runtimeMs How long the game ran.
 * @returns {boolean} True when auto-connect was suspended.
 */
exports.recordExit = function(configManager, code, runtimeMs){
    if(!exports.isEarlyCrash(code, runtimeMs)){
        exports.clearPendingLaunch(configManager)
        return false
    }
    configManager.setSkipAutoConnectOnce(true)
    configManager.save()
    return true
}

/**
 * Consume the one-launch suspension. Returns true when this launch must not
 * auto-connect, and clears the flag so the launch after it behaves normally.
 *
 * A pending marker is never expired by age: it records when the game
 * started, not how long it ran, so an old one may be an early crash the
 * launcher never observed (issue #84). It suspends exactly once, whenever
 * the player reopens the launcher.
 *
 * @param {Object} configManager The launcher ConfigManager.
 * @returns {boolean} True when auto-connect is suspended for this launch.
 */
exports.consumeSkip = function(configManager){
    if(!configManager.getSkipAutoConnectOnce()){
        return false
    }
    configManager.setSkipAutoConnectOnce(false)
    configManager.save()
    return true
}

/**
 * Safe mode (plan W2): the low-end preset offered after an early crash.
 * Built on top of the crash-loop guard above — recordExit/consumeSkip keep
 * their exact behaviour (factory issue #30 owns those semantics); safe
 * mode adds an offer, it does not change when auto-connect is suspended.
 * The preset only touches settings that already exist, so accepting it
 * persists through the normal setters and the player can undo it in
 * Settings at any time.
 */
const SAFE_MODE_PRESET = {
    highDetailTextures: false,
    autoConnect: false
}

/**
 * Whether the crash text points at shaders as the likely cause. Iris and
 * the shader pipeline name themselves in the crash report (mod id, cause
 * chain, GL/GLSL errors), and that evidence outranks "both settings are
 * already off": a shader crash loop still needs Safe Mode's way out.
 *
 * @param {Object|null} crashContext {cause, mod} parsed from the log.
 * @returns {boolean} True when shaders are a likely cause.
 */
exports.isShaderLikelyCause = function(crashContext){
    if(crashContext == null){
        return false
    }
    const text = [crashContext.cause, crashContext.mod]
        .filter(value => typeof value === 'string')
        .join('\n')
    return /iris|shader|glsl|opengl|lwjgl/i.test(text)
}

/**
 * Whether the crash overlay should offer safe mode for this exit.
 * Offered after an early crash (the same rule that suspends auto-connect)
 * when safe mode would actually change something: high-detail textures on,
 * auto-connect on, or crash evidence naming shaders. A config manager
 * without the getters (tests, or a mirror that has not loaded) falls back
 * to the crash-only rule.
 *
 * @param {Object|null} configManager The launcher ConfigManager, or null.
 * @param {number|null} code The game's exit code (null when killed).
 * @param {number} runtimeMs How long the game ran.
 * @param {Object|null} [crashContext] {cause, mod, shadersEnabled} from the crash.
 * @returns {boolean} True when the offer should be shown.
 */
exports.shouldOfferSafeMode = function(configManager, code, runtimeMs, crashContext = null){
    if(!exports.isEarlyCrash(code, runtimeMs)){
        return false
    }
    if(exports.isShaderLikelyCause(crashContext) || crashContext?.shadersEnabled === true){
        return true
    }
    const highDetail = typeof configManager?.getHighDetailTextures === 'function'
        ? configManager.getHighDetailTextures() === true
        : false
    const autoConnect = typeof configManager?.getAutoConnect === 'function'
        ? configManager.getAutoConnect() !== false
        : false
    if(typeof configManager?.getHighDetailTextures !== 'function' && typeof configManager?.getAutoConnect !== 'function'){
        return true
    }
    return highDetail || autoConnect
}

/**
 * Apply the safe-mode preset through the existing setters and persist,
 * or restore the previous graphics options when Safe Mode is already
 * active (the one bridge channel is a toggle, so preload/ipc stay as they
 * are). Missing setters and file failures are skipped or logged, never
 * fatal: the offer button must not become a new failure path.
 *
 * @param {Object} configManager The launcher ConfigManager.
 * @returns {{applied: Array.<string>, partial: boolean}} Preset keys applied
 *     (or ['restoreOptions']), and whether Safe Mode could only be partly applied.
 */
exports.applySafeMode = function(configManager){
    const instanceDir = instanceDirFor(configManager)
    if(instanceDir != null && OptionsPreset.isSafeModeActive(instanceDir)){
        try {
            if(OptionsPreset.restoreSafeMode(instanceDir).restored){
                return { applied: ['restoreOptions'], partial: false }
            }
        } catch(err) {
            logger.warn('Unable to restore the original graphics options; re-applying Safe Mode.', err)
        }
    }

    const applied = []
    let partial = false
    if(typeof configManager?.setHighDetailTextures === 'function'){
        configManager.setHighDetailTextures(SAFE_MODE_PRESET.highDetailTextures)
        applied.push('highDetailTextures')
    }
    if(typeof configManager?.setAutoConnect === 'function'){
        configManager.setAutoConnect(SAFE_MODE_PRESET.autoConnect)
        applied.push('autoConnect')
    }
    if(instanceDir != null){
        try {
            const preset = OptionsPreset.applySafeModePreset(instanceDir)
            if(preset.applied){
                applied.push('graphicsPreset')
            } else {
                partial = true
                logger.warn('The Safe Mode graphics preset could not be applied.', preset.error)
            }
            if(preset.repairedState){
                logger.warn('Safe Mode state was corrupt; rebuilt it from the existing backup files.')
            }
        } catch(err) {
            partial = true
            logger.warn('Unable to apply the low-end graphics preset.', err)
        }
    }
    if(applied.length > 0 && typeof configManager.save === 'function'){
        configManager.save()
    }
    return { applied, partial }
}

exports.SAFE_MODE_PRESET = SAFE_MODE_PRESET

exports.EARLY_CRASH_WINDOW_MS = EARLY_CRASH_WINDOW_MS
