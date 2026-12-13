// @ts-check
/**
 * processguard.js — main-process crash handling.
 *
 * Without handlers, an uncaught exception or unhandled rejection in
 * main surfaces as Electron's default dialog and never reaches the
 * launcher log. Rejections are logged and the process carries on;
 * after an uncaught exception main-process state is unknown, so the
 * app quits (once) instead of limping on half-broken.
 */

/**
 * @param {Object} procLike The process object (or a test double).
 * @param {Object} handlers
 * @param {function(string, *): void} handlers.logError Log sink receiving (kind, error).
 * @param {function(): void} handlers.quit Quit callback for fatal errors.
 * @returns {boolean} True when handlers were installed by this call.
 */
exports.installProcessGuards = function(procLike, handlers){
    if(procLike.__romanicaProcessGuards){
        return false
    }
    procLike.__romanicaProcessGuards = true
    let fatalQuit = false

    procLike.on('unhandledRejection', (err) => {
        handlers.logError('unhandledRejection', err)
    })
    procLike.on('uncaughtException', (err) => {
        handlers.logError('uncaughtException', err)
        if(!fatalQuit){
            fatalQuit = true
            handlers.quit()
        }
    })
    return true
}
