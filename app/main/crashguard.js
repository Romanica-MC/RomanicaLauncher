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
 * cleared again when an exit is observed (recordExit). A pending marker
 * nobody cleared - the launcher died first - is consumed by the next launch
 * only while it is still inside the early-crash window; older than that, a
 * long healthy detached session is the likelier explanation, so it expires.
 * An early crash that WAS observed (confirmed) keeps the original behaviour:
 * it skips auto-connect on the next launch whenever that happens.
 */

const fs   = require('fs')
const path = require('path')

// A crash this soon after launch counts as "early": long enough to cover
// startup, the join and the first minutes of loading on a slow PC.
const EARLY_CRASH_WINDOW_MS = 10 * 60 * 1000

// The persisted skip flag is a boolean, so it carries no age. The spawn time
// (and whether an early crash was confirmed) is kept beside the config in
// this small state file, best effort: without it, expiry can only use the
// in-memory copy, and a marker of unknown age is treated as fresh.
const PENDING_STATE_FILE = 'crashguard-pending-launch.json'

// {since: number, confirmed: boolean} | null - the config is a singleton.
let pendingLaunch = null

function pendingStatePath(configManager){
    try {
        if(configManager != null && typeof configManager.getLauncherDirectory === 'function'){
            const dir = configManager.getLauncherDirectory()
            if(dir){
                return path.join(dir, PENDING_STATE_FILE)
            }
        }
    } catch(_err){
        // A config without a usable launcher directory just uses in-memory state.
    }
    return null
}

function persistPendingLaunch(configManager){
    const statePath = pendingStatePath(configManager)
    if(statePath == null){
        return
    }
    try {
        if(pendingLaunch == null){
            fs.rmSync(statePath, { force: true })
        } else {
            fs.writeFileSync(statePath, JSON.stringify(pendingLaunch), 'UTF-8')
        }
    } catch(_err){
        // Best effort: the persisted skip flag still carries the guard across restarts.
    }
}

function loadPendingLaunch(configManager){
    if(pendingLaunch != null){
        return pendingLaunch
    }
    const statePath = pendingStatePath(configManager)
    if(statePath == null){
        return null
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(statePath, 'UTF-8'))
        if(parsed != null && typeof parsed.since === 'number'){
            pendingLaunch = { since: parsed.since, confirmed: parsed.confirmed === true }
            return pendingLaunch
        }
    } catch(_err){
        // Missing or unreadable state: unknown age, treated as fresh by consumeSkip.
    }
    return null
}

function rememberPendingLaunch(configManager, since, confirmed){
    pendingLaunch = { since, confirmed }
    persistPendingLaunch(configManager)
}

function forgetPendingLaunch(configManager){
    pendingLaunch = null
    persistPendingLaunch(configManager)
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
 * the next launch. recordExit, clearPendingLaunch or consumeSkip expiry
 * clears it again when the exit is known.
 *
 * @param {Object} configManager The launcher ConfigManager.
 * @param {number} [now] Spawn time in ms (injectable for tests).
 */
exports.beginLaunch = function(configManager, now = Date.now()){
    rememberPendingLaunch(configManager, now, false)
    configManager.setSkipAutoConnectOnce(true)
    configManager.save()
}

/**
 * Clear the pending marker without consuming it: the game never started.
 *
 * @param {Object} configManager The launcher ConfigManager.
 */
exports.clearPendingLaunch = function(configManager){
    forgetPendingLaunch(configManager)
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
 * @param {number} [now] Exit time in ms (injectable for tests).
 * @returns {boolean} True when auto-connect was suspended.
 */
exports.recordExit = function(configManager, code, runtimeMs, now = Date.now()){
    if(!exports.isEarlyCrash(code, runtimeMs)){
        exports.clearPendingLaunch(configManager)
        return false
    }
    rememberPendingLaunch(configManager, now, true)
    configManager.setSkipAutoConnectOnce(true)
    configManager.save()
    return true
}

/**
 * Consume the one-launch suspension. Returns true when this launch must not
 * auto-connect, and clears the flag so the launch after it behaves normally.
 *
 * A pending (unconfirmed) marker whose spawn is at least the early-crash
 * window ago has expired - its exit was presumably a long healthy detached
 * session nobody observed - so it is cleared without suspending. A marker
 * of unknown age (no readable state, e.g. set by an older launcher) and a
 * confirmed early crash both still suspend, as before.
 *
 * @param {Object} configManager The launcher ConfigManager.
 * @param {number} [now] Current time in ms (injectable for tests).
 * @returns {boolean} True when auto-connect is suspended for this launch.
 */
exports.consumeSkip = function(configManager, now = Date.now()){
    if(!configManager.getSkipAutoConnectOnce()){
        forgetPendingLaunch(configManager)
        return false
    }
    const pending = loadPendingLaunch(configManager)
    forgetPendingLaunch(configManager)
    configManager.setSkipAutoConnectOnce(false)
    configManager.save()
    if(pending != null && !pending.confirmed && now - pending.since >= EARLY_CRASH_WINDOW_MS){
        return false
    }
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
 * Whether the crash overlay should offer safe mode for this exit.
 * Offered after an early crash (the same rule that suspends auto-connect)
 * when safe mode would actually change something: high-detail textures on,
 * or auto-connect on. A config manager without the getters (tests, or a
 * mirror that has not loaded) falls back to the crash-only rule.
 *
 * @param {Object|null} configManager The launcher ConfigManager, or null.
 * @param {number|null} code The game's exit code (null when killed).
 * @param {number} runtimeMs How long the game ran.
 * @returns {boolean} True when the offer should be shown.
 */
exports.shouldOfferSafeMode = function(configManager, code, runtimeMs){
    if(!exports.isEarlyCrash(code, runtimeMs)){
        return false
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
 * Apply the safe-mode preset through the existing setters and persist.
 * Missing setters are skipped (reported in the returned list's absence),
 * never fatal: the offer button must not become a new failure path.
 *
 * @param {Object} configManager The launcher ConfigManager.
 * @returns {Array.<string>} Preset keys actually applied.
 */
exports.applySafeMode = function(configManager){
    const applied = []
    if(typeof configManager?.setHighDetailTextures === 'function'){
        configManager.setHighDetailTextures(SAFE_MODE_PRESET.highDetailTextures)
        applied.push('highDetailTextures')
    }
    if(typeof configManager?.setAutoConnect === 'function'){
        configManager.setAutoConnect(SAFE_MODE_PRESET.autoConnect)
        applied.push('autoConnect')
    }
    if(applied.length > 0 && typeof configManager.save === 'function'){
        configManager.save()
    }
    return applied
}

exports.SAFE_MODE_PRESET = SAFE_MODE_PRESET

exports.EARLY_CRASH_WINDOW_MS = EARLY_CRASH_WINDOW_MS
