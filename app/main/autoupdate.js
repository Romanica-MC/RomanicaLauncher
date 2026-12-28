/**
 * Auto-update event wiring.
 *
 * electron-updater is a process-wide singleton, while a renderer window can
 * be recreated after the previous one closed (macOS dock activate). Listeners
 * are attached once and always send to the newest window; a destroyed window
 * is skipped instead of throwing inside the updater's event emitter.
 */
exports.createAutoUpdaterBridge = function(autoUpdater){
    let sender = null
    let wired = false

    function send(arg, info, hasInfo){
        if(sender == null || (typeof sender.isDestroyed === 'function' && sender.isDestroyed())){
            return
        }
        if(hasInfo){
            sender.send('autoUpdateNotification', arg, info)
        } else {
            sender.send('autoUpdateNotification', arg)
        }
    }

    function wire(){
        if(wired){
            return
        }
        wired = true
        autoUpdater.on('update-available', (info) => send('update-available', info, true))
        autoUpdater.on('update-downloaded', (info) => send('update-downloaded', info, true))
        autoUpdater.on('update-not-available', (info) => send('update-not-available', info, true))
        autoUpdater.on('checking-for-update', () => send('checking-for-update'))
        autoUpdater.on('error', (err) => send('realerror', err, true))
    }

    return {
        init(event, data, env){
            sender = event.sender
            if(data){
                autoUpdater.allowPrerelease = true
            } else {
                // Defaults to true if application version contains prerelease components (e.g. 0.12.1-alpha.1)
                // autoUpdater.allowPrerelease = true
            }
            if(env.isDev){
                autoUpdater.autoInstallOnAppQuit = false
                autoUpdater.updateConfigPath = env.devConfigPath
            }
            if(env.platform === 'darwin'){
                autoUpdater.autoDownload = false
            }
            wire()
        }
    }
}
