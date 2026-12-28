/**
 * Core UI functions are initialized in this file. This prevents
 * unexpected errors from breaking the core features. Specifically,
 * actions in this file should not require the usage of any internal
 * modules, excluding dependencies.
 *
 * Runs in the sandboxed renderer; privileged operations go through the
 * imperative bridge (window.imperium).
 */
// Shared globals (bridge.js): $, Imperium, isDev, Lang, LoggerUtil, NewsSanitize
const loggerUICore             = LoggerUtil.getLogger('UICore')
const loggerAutoUpdater        = LoggerUtil.getLogger('AutoUpdater')

// Disable eval function.
window.eval = function () {
    throw new Error('Sorry, this app does not support window.eval().')
}

// Display warning when devtools window is opened. Raw console.log on
// purpose: the %c styling only renders in the DevTools console this
// targets, and a LoggerUtil line would also forward into the main log.
Imperium.onDevtoolsOpened(() => {
    console.log('%cThe console is dark and full of terrors.', 'color: white; -webkit-text-stroke: 4px #a02d2a; font-size: 60px; font-weight: bold')
    console.log('%cIf you\'ve been told to paste something here, you\'re being scammed.', 'font-size: 16px')
    console.log('%cUnless you know exactly what you\'re doing, close this window.', 'font-size: 16px')
})

// Initialize auto updates in production environments.
let updateCheckListener
if(!isDev){
    Imperium.onAutoUpdateNotification((arg, info) => {
        switch(arg){
            case 'checking-for-update':
                loggerAutoUpdater.info('Checking for update..')
                settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.checkingForUpdateButton'), true)
                break
            case 'update-available':
                loggerAutoUpdater.info('New update available', info.version)

                if(Imperium.env.platform === 'darwin'){
                    info.darwindownload = `https://github.com/Romanica-MC/RomanicaLauncher/releases/download/v${info.version}/Romanica-Launcher-setup-${info.version}${Imperium.env.arch === 'arm64' ? '-arm64' : '-x64'}.dmg`
                    showUpdateUI(info)
                }

                populateSettingsUpdateInformation(info)
                break
            case 'update-downloaded':
                loggerAutoUpdater.info('Update ' + info.version + ' ready to be installed.')
                settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.installNowButton'), false, () => {
                    if(!isDev){
                        Imperium.autoUpdateAction('installUpdateNow')
                    }
                })
                showUpdateUI(info)
                break
            case 'update-not-available':
                loggerAutoUpdater.info('No new update found.')
                settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.checkForUpdatesButton'))
                break
            case 'ready':
                if(updateCheckListener != null){
                    clearInterval(updateCheckListener)
                }
                updateCheckListener = setInterval(() => {
                    Imperium.autoUpdateAction('checkForUpdate')
                }, 1800000)
                Imperium.autoUpdateAction('checkForUpdate')
                break
            case 'realerror':
                if(info != null && info.code != null){
                    if(info.code === 'ERR_UPDATER_INVALID_RELEASE_FEED'){
                        loggerAutoUpdater.info('No suitable releases found.')
                    } else if(info.code === 'ERR_XML_MISSED_ELEMENT'){
                        loggerAutoUpdater.info('No releases found.')
                    } else {
                        loggerAutoUpdater.error('Error during update check..', info)
                        loggerAutoUpdater.debug('Error Code:', info.code)
                    }
                } else {
                    loggerAutoUpdater.error('Error during update check..', info)
                }
                showUpdateCheckError()
                break
            default:
                loggerAutoUpdater.info('Unknown argument', arg)
                break
        }
    })
}

/**
 * Send a notification to the main process changing the value of
 * allowPrerelease. If we are running a prerelease version, then
 * this will always be set to true, regardless of the current value
 * of val.
 *
 * @param {boolean} val The new allow prerelease value.
 */
function changeAllowPrerelease(val){
    Imperium.autoUpdateAction('allowPrereleaseChange', val)
}

/**
 * Restore the update tab after a failed update check: put the button back
 * to an enabled "Check for Updates" that retries the check, and say
 * briefly that the check failed.
 */
function showUpdateCheckError(){
    const title = document.getElementById('settingsUpdateTitle')
    const current = document.getElementById('settingsUpdateCurrentText')
    if(title != null){
        title.textContent = Lang.queryJS('uicore.autoUpdate.checkFailedTitle')
    }
    if(current != null){
        current.textContent = Lang.queryJS('uicore.autoUpdate.checkFailedLine')
    }
    settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.checkForUpdatesButton'), false, () => {
        settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.checkingForUpdateButton'), true)
        Imperium.autoUpdateAction('checkForUpdate')
    })
}

function showUpdateUI(info){
    //TODO Make this message a bit more informative `${info.version}`
    document.getElementById('image_seal_container').setAttribute('update', true)
    document.getElementById('image_seal_container').onclick = () => {
        switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
            settingsNavItemListener(document.getElementById('settingsNavUpdate'), false)
        })
    }
}

document.addEventListener('readystatechange', function () {
    if (document.readyState === 'interactive'){
        loggerUICore.info('UICore Initializing..')

        // Bind close button.
        Array.from(document.getElementsByClassName('fCb')).map((val) => {
            val.addEventListener('click', e => {
                Imperium.windowClose()
            })
        })

        // Bind restore down button.
        Array.from(document.getElementsByClassName('fRb')).map((val) => {
            val.addEventListener('click', e => {
                Imperium.windowToggleMaximize()
                document.activeElement.blur()
            })
        })

        // Bind minimize button.
        Array.from(document.getElementsByClassName('fMb')).map((val) => {
            val.addEventListener('click', e => {
                Imperium.windowMinimize()
                document.activeElement.blur()
            })
        })

        // Remove focus from social media buttons once they're clicked.
        Array.from(document.getElementsByClassName('mediaURL')).map(val => {
            val.addEventListener('click', e => {
                document.activeElement.blur()
            })
        })

    } else if(document.readyState === 'complete'){

        //266.01
        //170.8
        //53.21
        // Bind progress bar length to length of bot wrapper
        //const targetWidth = document.getElementById("launch_content").getBoundingClientRect().width
        //const targetWidth2 = document.getElementById("server_selection").getBoundingClientRect().width
        //const targetWidth3 = document.getElementById("launch_button").getBoundingClientRect().width

        document.getElementById('launch_details').style.maxWidth = 266.01
        document.getElementById('launch_progress').style.width = 170.8
        document.getElementById('launch_details_right').style.maxWidth = 170.8
        document.getElementById('launch_progress_label').style.width = 53.21

    }

}, false)

/**
 * Open web links in the user's default browser. Requests are routed to
 * the main process, which validates the URL against the external link
 * policy before anything is handed to the OS.
 */
$(document).on('click', 'a[href^="http"]', function(event) {
    event.preventDefault()
    Imperium.openExternal(this.href)
        .catch(err => loggerUICore.error('Unable to open external link.', err))
})

/**
 * Opens DevTools window if you hold (ctrl + shift + i).
 * This will crash the program if you are using multiple
 * DevTools, for example the chrome debugger in VS Code.
 */
document.addEventListener('keydown', function (e) {
    if((e.key === 'I' || e.key === 'i') && e.ctrlKey && e.shiftKey){
        Imperium.toggleDevTools()
    }
})
