// @ts-check
/**
 * singleinstance.js — one launcher instance per userData directory.
 *
 * Two instances race ConfigManager writes and can drive concurrent
 * launches, so the duplicate quits immediately and the holder focuses
 * its window when a second instance is launched.
 */

/**
 * @param {Object} appLike The electron app (or a test double).
 * @param {function(): void} [onSecondInstance] Called when another
 * instance tries to start while this one holds the lock.
 * @returns {boolean} True when this instance holds the lock.
 */
exports.acquireSingleInstanceLock = function(appLike, onSecondInstance){
    let gotLock = false
    try {
        gotLock = appLike.requestSingleInstanceLock()
    } catch(_err){
        gotLock = false
    }
    if(!gotLock){
        try { appLike.quit() } catch(_err){ /* nothing else to do */ }
        return false
    }
    if(typeof onSecondInstance === 'function'){
        appLike.on('second-instance', () => onSecondInstance())
    }
    return true
}
