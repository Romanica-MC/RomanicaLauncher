// Shared globals (bridge.js): $, Imperium, isDev, Lang, LoggerUtil,
// NewsSanitize, ConfigManager, DistroAPI, AuthManager, MSFT_OPCODE,
// MSFT_REPLY_TYPE, MSFT_ERROR, SHELL_OPCODE, isPrereleaseVersion,
// isDisplayableError.
//
// File system work (drop-in mods, shaderpacks) and dialogs run in the
// main process through the imperative bridge.

// Total system memory in bytes (constant for the session); used by the
// memory sliders' color thresholds.
const SETTINGS_TOTAL_MEM = Imperium.env.mem.total

const settingsState = {
    invalid: new Set()
}

function setSettingsSelectExpanded(container, expanded){
    const selectedDiv = container.getElementsByClassName('settingsSelectSelected')[0]
    const optionsDiv = container.getElementsByClassName('settingsSelectOptions')[0]
    if(selectedDiv == null || optionsDiv == null){
        return
    }
    if(expanded){
        optionsDiv.removeAttribute('hidden')
        selectedDiv.classList.add('select-arrow-active')
    } else {
        optionsDiv.setAttribute('hidden', '')
        selectedDiv.classList.remove('select-arrow-active')
    }
    selectedDiv.setAttribute('aria-expanded', expanded ? 'true' : 'false')
}

function listSettingsSelectOptions(optionsDiv){
    return Array.from(optionsDiv.childNodes ?? optionsDiv.children ?? [])
        .filter(node => node != null && typeof node.hasAttribute === 'function')
}

function focusSettingsOption(option){
    if(option != null && typeof option.focus === 'function'){
        option.focus()
    }
}

function focusSelectedSettingsOption(container){
    const optionsDiv = container.getElementsByClassName('settingsSelectOptions')[0]
    if(optionsDiv == null){
        return
    }
    const options = listSettingsSelectOptions(optionsDiv)
    focusSettingsOption(options.find(o => o.hasAttribute('selected')) ?? options[0] ?? null)
}

function toggleSettingsSelect(container, selectedDiv){
    const expanded = selectedDiv.getAttribute('aria-expanded') === 'true'
    closeSettingsSelect(selectedDiv)
    setSettingsSelectExpanded(container, !expanded)
    if(!expanded){
        focusSelectedSettingsOption(container)
    }
}

function bindSettingsSelect(){
    for(let ele of document.getElementsByClassName('settingsSelectContainer')) {
        const selectedDiv = ele.getElementsByClassName('settingsSelectSelected')[0]

        selectedDiv.onclick = (e) => {
            e.stopPropagation()
            toggleSettingsSelect(ele, selectedDiv)
        }
        selectedDiv.addEventListener('keydown', (e) => {
            if(e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar'){
                e.preventDefault()
                e.stopPropagation()
                toggleSettingsSelect(ele, selectedDiv)
            } else if(e.key === 'Escape'){
                setSettingsSelectExpanded(ele, false)
            }
        })
    }
}

function closeSettingsSelect(el){
    for(let ele of document.getElementsByClassName('settingsSelectContainer')) {
        const selectedDiv = ele.getElementsByClassName('settingsSelectSelected')[0]

        if(!(selectedDiv === el)) {
            setSettingsSelectExpanded(ele, false)
        }
    }
}

/* If the user clicks anywhere outside the select box,
then close all select boxes: */
document.addEventListener('click', closeSettingsSelect)

bindSettingsSelect()


function bindFileSelectors(){
    for(let ele of document.getElementsByClassName('settingsFileSelButton')){

        ele.onclick = async e => {
            const isJavaExecSel = ele.id === 'settingsJavaExecSel'
            const directoryDialog = ele.hasAttribute('dialogDirectory') && ele.getAttribute('dialogDirectory') == 'true'
            const properties = directoryDialog ? ['openDirectory', 'createDirectory'] : ['openFile']

            const options = {
                properties
            }

            if(ele.hasAttribute('dialogTitle')) {
                options.title = ele.getAttribute('dialogTitle')
            }

            if(isJavaExecSel && Imperium.env.platform === 'win32') {
                options.filters = [
                    { name: Lang.queryJS('settings.fileSelectors.executables'), extensions: ['exe'] },
                    { name: Lang.queryJS('settings.fileSelectors.allFiles'), extensions: ['*'] }
                ]
            }

            const res = await Imperium.showOpenDialog(options)
            if(res.ok && !res.canceled && res.filePaths.length > 0) {
                ele.previousElementSibling.value = res.filePaths[0]
                if(isJavaExecSel) {
                    await populateJavaExecDetails(ele.previousElementSibling.value)
                }
            }
        }
    }
}

bindFileSelectors()


/**
 * General Settings Functions
 */

/**
  * Bind value validators to the settings UI elements. These will
  * validate against the criteria defined in the ConfigManager (if
  * any). If the value is invalid, the UI will reflect this and saving
  * will be disabled until the value is corrected. This is an automated
  * process. More complex UI may need to be bound separately.
  */
function initSettingsValidators(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')
    Array.from(sEls).map((v, index, arr) => {
        const vFn = ConfigManager['validate' + v.getAttribute('cValue')]
        if(typeof vFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    v.addEventListener('keyup', (e) => {
                        const v = e.target
                        if(!vFn(v.value)){
                            settingsState.invalid.add(v.id)
                            v.setAttribute('error', '')
                            settingsSaveDisabled(true)
                        } else {
                            if(v.hasAttribute('error')){
                                v.removeAttribute('error')
                                settingsState.invalid.delete(v.id)
                                if(settingsState.invalid.size === 0){
                                    settingsSaveDisabled(false)
                                }
                            }
                        }
                    })
                }
            }
        }

    })
}

/**
 * Load configuration values onto the UI. This is an automated process.
 */
async function initSettingsValues(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')

    for(const v of sEls) {
        const cVal = v.getAttribute('cValue')
        const serverDependent = v.hasAttribute('serverDependent') // Means the first argument is the server id.
        const gFn = ConfigManager['get' + cVal]
        const gFnOpts = []
        if(serverDependent) {
            gFnOpts.push(ConfigManager.getSelectedServer())
        }
        if(typeof gFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    // Special Conditions
                    if(cVal === 'JavaExecutable'){
                        v.value = gFn.apply(null, gFnOpts)
                        await populateJavaExecDetails(v.value)
                    } else if (cVal === 'DataDirectory'){
                        v.value = gFn.apply(null, gFnOpts)
                    } else if (cVal === 'JVMOptions'){
                        v.value = gFn.apply(null, gFnOpts).join(' ')
                    } else {
                        v.value = gFn.apply(null, gFnOpts)
                    }
                } else if(v.type === 'checkbox'){
                    v.checked = gFn.apply(null, gFnOpts)
                }
            } else if(v.tagName === 'DIV'){
                if(v.classList.contains('rangeSlider')){
                    // Special Conditions
                    if(cVal === 'MinRAM' || cVal === 'MaxRAM'){
                        let val = gFn.apply(null, gFnOpts)
                        if(val.endsWith('M')){
                            val = Number(val.substring(0, val.length-1))/1024
                        } else {
                            val = Number.parseFloat(val)
                        }

                        v.setAttribute('value', val)
                    } else {
                        v.setAttribute('value', Number.parseFloat(gFn.apply(null, gFnOpts)))
                    }
                }
            }
        }
    }

}

/**
 * Save the settings values.
 */
function saveSettingsValues(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')
    Array.from(sEls).map((v, index, arr) => {
        const cVal = v.getAttribute('cValue')
        const serverDependent = v.hasAttribute('serverDependent') // Means the first argument is the server id.
        const sFn = ConfigManager['set' + cVal]
        const sFnOpts = []
        if(serverDependent) {
            sFnOpts.push(ConfigManager.getSelectedServer())
        }
        if(typeof sFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    // Special Conditions
                    if(cVal === 'JVMOptions'){
                        if(!v.value.trim()) {
                            sFnOpts.push([])
                            sFn.apply(null, sFnOpts)
                        } else {
                            sFnOpts.push(v.value.trim().split(/\s+/))
                            sFn.apply(null, sFnOpts)
                        }
                    } else {
                        sFnOpts.push(v.value)
                        sFn.apply(null, sFnOpts)
                    }
                } else if(v.type === 'checkbox'){
                    sFnOpts.push(v.checked)
                    sFn.apply(null, sFnOpts)
                    // Special Conditions
                    if(cVal === 'AllowPrerelease'){
                        changeAllowPrerelease(v.checked)
                    }
                }
            } else if(v.tagName === 'DIV'){
                if(v.classList.contains('rangeSlider')){
                    // Special Conditions
                    if(cVal === 'MinRAM' || cVal === 'MaxRAM'){
                        const current = Number(v.getAttribute('value'))
                        if(settingsRAMAutoClamped.get(v) === current){
                            // Only clamped for display: keep the stored setting
                            // instead of silently rewriting it.
                            return
                        }
                        let val = current
                        if(val%1 > 0){
                            val = val*1024 + 'M'
                        } else {
                            val = val + 'G'
                        }

                        sFnOpts.push(val)
                        sFn.apply(null, sFnOpts)
                    } else {
                        sFnOpts.push(v.getAttribute('value'))
                        sFn.apply(null, sFnOpts)
                    }
                }
            }
        }
    })
}

let selectedSettingsTab = 'settingsTabAccount'

/**
 * Modify the settings container UI when the scroll threshold reaches
 * a certain poin.
 *
 * @param {UIEvent} e The scroll event.
 */
function settingsTabScrollListener(e){
    if(e.target.scrollTop > Number.parseFloat(getComputedStyle(e.target.firstElementChild).marginTop)){
        document.getElementById('settingsContainer').setAttribute('scrolled', '')
    } else {
        document.getElementById('settingsContainer').removeAttribute('scrolled')
    }
}

/**
 * Bind functionality for the settings navigation items.
 */
function setupSettingsTabs(){
    Array.from(document.getElementsByClassName('settingsNavItem')).map((val) => {
        if(val.hasAttribute('rSc')){
            val.onclick = () => {
                settingsNavItemListener(val)
            }
        }
    })
}

/**
 * Safe mode preset (plan W2): one button toggling the low-end settings
 * through the existing setters (high-detail textures off, auto-connect
 * off) plus the shared graphics preset. The main process keeps a backup of
 * the instance's options, so a second click restores the player's original
 * graphics options instead of applying the preset again. The checkboxes are
 * synced to the result, so saving Settings right after writes the same
 * values instead of reverting them. Everything stays individually
 * changeable afterwards.
 */
const loggerSafeMode = LoggerUtil.getLogger('Safe Mode')
/**
 * Safe Mode state shared with the crash overlay. Every renderer script runs
 * in the same window and settings.js is loaded before the overlay scripts, so
 * the overlay mutates this object instead of a cross-file let. `onChange` is
 * set by setupSafeModeButton to re-render the Settings UI.
 */
const SafeModeState = {
    active: Imperium.env.safeModeActive === true,
    onChange: null
}
function setupSafeModeButton(){
    const button = document.getElementById('settingsSafeModeButton')
    if(button == null){
        return
    }
    const status = document.getElementById('settingsSafeModeStatus')
    const setStatus = (key) => {
        if(status != null){
            status.textContent = Lang.queryJS(key)
        }
    }
    const render = (active, statusKey) => {
        button.textContent = Lang.queryJS(active
            ? 'settings.safeModeRestoreButton'
            : 'settings.safeModeButton')
        if(statusKey != null){
            setStatus(statusKey)
        } else if(status != null){
            status.textContent = ''
        }
    }

    // Start from the state the main process reported (or the overlay updated
    // earlier in this session) instead of waiting for the first click.
    SafeModeState.onChange = render
    render(SafeModeState.active, SafeModeState.active ? 'safeModeApplied' : null)

    button.onclick = () => {
        button.disabled = true
        return Imperium.applySafeMode().then((res) => {
            const applied = res != null && Array.isArray(res.applied) ? res.applied : []
            if(applied.includes('restoreOptions')){
                for(const cVal of ['HighDetailTextures', 'AutoConnect']){
                    const box = document.querySelector(`#settingsContainer [cValue="${cVal}"]`)
                    if(box != null){
                        box.checked = cVal === 'HighDetailTextures'
                            ? ConfigManager.getHighDetailTextures()
                            : ConfigManager.getAutoConnect()
                    }
                }
                SafeModeState.active = false
                render(false, 'safeModeRestored')
            } else if(res != null && res.partial){
                for(const [cVal, key] of [['HighDetailTextures', 'highDetailTextures'], ['AutoConnect', 'autoConnect']]){
                    const box = document.querySelector(`#settingsContainer [cValue="${cVal}"]`)
                    if(box != null && applied.includes(key)){
                        box.checked = false
                    }
                }
                setStatus('safeModePartial')
                button.textContent = Lang.queryJS('settings.safeModeRestoreButton')
            } else if(res != null && res.ok){
                ConfigManager.setHighDetailTextures(false)
                ConfigManager.setAutoConnect(false)
                for(const cVal of ['HighDetailTextures', 'AutoConnect']){
                    const box = document.querySelector(`#settingsContainer [cValue="${cVal}"]`)
                    if(box != null){
                        box.checked = false
                    }
                }
                SafeModeState.active = true
                render(true, 'safeModeApplied')
            } else {
                loggerSafeMode.warn('Applying safe mode failed.', res != null ? res.error : res)
            }
            button.disabled = false
        }).catch((err) => {
            loggerSafeMode.error('Applying safe mode threw.', err)
            button.disabled = false
        })
    }
}

/**
 * Settings nav item onclick lisener. Function is exposed so that
 * other UI elements can quickly toggle to a certain tab from other views.
 *
 * @param {Element} ele The nav item which has been clicked.
 * @param {boolean} fade Optional. True to fade transition.
 */
function settingsNavItemListener(ele, fade = true){
    if(ele.hasAttribute('selected')){
        return
    }
    const navItems = document.getElementsByClassName('settingsNavItem')
    for(let i=0; i<navItems.length; i++){
        if(navItems[i].hasAttribute('selected')){
            navItems[i].removeAttribute('selected')
        }
    }
    ele.setAttribute('selected', '')
    let prevTab = selectedSettingsTab
    selectedSettingsTab = ele.getAttribute('rSc')

    document.getElementById(prevTab).onscroll = null
    document.getElementById(selectedSettingsTab).onscroll = settingsTabScrollListener

    if(fade){
        $(`#${prevTab}`).fadeOut(250, () => {
            $(`#${selectedSettingsTab}`).fadeIn({
                duration: 250,
                start: () => {
                    settingsTabScrollListener({
                        target: document.getElementById(selectedSettingsTab)
                    })
                }
            })
        })
    } else {
        $(`#${prevTab}`).hide(0, () => {
            $(`#${selectedSettingsTab}`).show({
                duration: 0,
                start: () => {
                    settingsTabScrollListener({
                        target: document.getElementById(selectedSettingsTab)
                    })
                }
            })
        })
    }
}

const settingsNavDone = document.getElementById('settingsNavDone')

/**
 * Set if the settings save (done) button is disabled.
 *
 * @param {boolean} v True to disable, false to enable.
 */
function settingsSaveDisabled(v){
    settingsNavDone.disabled = v
}

/**
 * Save every settings value and the mod/shader selections.
 *
 * @returns {Promise<boolean>} True when every save succeeded.
 */
async function fullSettingsSave() {
    saveSettingsValues()
    saveModConfiguration()
    ConfigManager.save()
    // Start both async saves before awaiting either: they read the current
    // server and UI state synchronously, which a later server switch could
    // otherwise change under them.
    const [modsSaved, shaderSaved] = await Promise.all([
        saveDropinModConfiguration(),
        saveShaderpackSettings()
    ])
    return modsSaved !== false && shaderSaved !== false
}

/* Closes the settings view and saves all data. */
settingsNavDone.onclick = async () => {
    settingsSaveDisabled(true)
    try {
        if(await fullSettingsSave()){
            switchView(getCurrentView(), VIEWS.landing)
        } else if(!isOverlayVisible()){
            showSettingsSaveFailure()
        }
    } catch(err) {
        msftLoginLogger.error('Unable to save settings.', err)
        showSettingsSaveFailure()
    } finally {
        settingsSaveDisabled(false)
    }
}

/**
 * Tell the player that their settings could not be saved. The settings view
 * stays open so nothing is lost and they can retry.
 */
function showSettingsSaveFailure(){
    if(isOverlayVisible()){
        return
    }
    setOverlayContent(
        Lang.queryJS('settings.save.failedTitle'),
        Lang.queryJS('settings.save.failedMessage'),
        Lang.queryJS('settings.save.okButton')
    )
    setOverlayHandler(null)
    toggleOverlay(true)
}

/**
 * Account Management Tab
 */

const msftLoginLogger = LoggerUtil.getLogger('Microsoft Login')
const msftLogoutLogger = LoggerUtil.getLogger('Microsoft Logout')

// Bind the add mojang account button.
document.getElementById('settingsAddMojangAccount').onclick = (e) => {
    switchView(getCurrentView(), VIEWS.login, 500, 500, () => {
        loginViewOnCancel = VIEWS.settings
        loginViewOnSuccess = VIEWS.settings
        loginCancelEnabled(true)
    })
}

// Bind the add microsoft account button.
document.getElementById('settingsAddMicrosoftAccount').onclick = (e) => {
    switchView(getCurrentView(), VIEWS.waiting, 500, 500, () => {
        Imperium.msftOpenLogin(VIEWS.settings, VIEWS.settings)
    })
}

// Bind reply for Microsoft Login.
Imperium.onMsftReplyLogin((...arguments_) => {
    if (arguments_[0] === MSFT_REPLY_TYPE.ERROR) {

        const viewOnClose = arguments_[2]
        msftLoginLogger.info('Microsoft login reply.', arguments_)
        switchView(getCurrentView(), viewOnClose, 500, 500, () => {

            if(arguments_[1] === MSFT_ERROR.NOT_FINISHED) {
                // User cancelled.
                msftLoginLogger.info('Login cancelled by user.')
                return
            }

            const notConfigured = arguments_[1] === MSFT_ERROR.NOT_CONFIGURED
            setOverlayContent(
                Lang.queryJS(notConfigured ? 'settings.msftLogin.notConfiguredTitle' : 'settings.msftLogin.errorTitle'),
                Lang.queryJS(notConfigured ? 'settings.msftLogin.notConfiguredMessage' : 'settings.msftLogin.errorMessage'),
                Lang.queryJS('settings.msftLogin.okButton')
            )
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    } else if(arguments_[0] === MSFT_REPLY_TYPE.SUCCESS) {
        const queryMap = arguments_[1]
        const viewOnClose = arguments_[2]

        // Error from request to Microsoft.
        if (Object.prototype.hasOwnProperty.call(queryMap, 'error')) {
            switchView(getCurrentView(), viewOnClose, 500, 500, () => {
                // TODO Dont know what these errors are. Just show them I guess.
                // This is probably if you messed up the app registration with Azure.
                let error = queryMap.error // Error might be 'access_denied' ?
                let errorDesc = queryMap.error_description
                msftLoginLogger.error('Error getting authCode, is Azure application registered correctly?', error, errorDesc, 'Full query map:', queryMap)
                setOverlayContent(
                    error,
                    errorDesc,
                    Lang.queryJS('settings.msftLogin.okButton')
                )
                setOverlayHandler(() => {
                    toggleOverlay(false)
                })
                toggleOverlay(true)

            })
        } else {

            msftLoginLogger.info('Acquired authCode, proceeding with authentication.')

            const authCode = queryMap.code
            AuthManager.addMicrosoftAccount(authCode).then(value => {
                updateSelectedAccount(value)
                switchView(getCurrentView(), viewOnClose, 500, 500, async () => {
                    await prepareSettings()
                })
            })
                .catch((displayableError) => {

                    let actualDisplayableError
                    if(isDisplayableError(displayableError)) {
                        msftLoginLogger.error('Error while logging in.', displayableError)
                        actualDisplayableError = displayableError
                    } else {
                        // Uh oh.
                        msftLoginLogger.error('Unhandled error during login.', displayableError)
                        actualDisplayableError = Lang.queryJS('login.error.unknown')
                    }

                    // viewOnClose is the success view; with no account the landing page would be a dead end.
                    const viewOnError = ConfigManager.getSelectedAccount() == null ? VIEWS.loginOptions : viewOnClose
                    switchView(getCurrentView(), viewOnError, 500, 500, () => {
                        setOverlayContent(actualDisplayableError.title, actualDisplayableError.desc, Lang.queryJS('login.tryAgain'))
                        setOverlayHandler(() => {
                            toggleOverlay(false)
                        })
                        toggleOverlay(true)
                    })
                })
        }
    }
})

/**
 * Bind functionality for the account selection buttons. If another account
 * is selected, the UI of the previously selected account will be updated.
 */
function bindAuthAccountSelect(){
    Array.from(document.getElementsByClassName('settingsAuthAccountSelect')).map((val) => {
        val.onclick = (e) => {
            if(val.hasAttribute('selected')){
                return
            }
            const selectBtns = document.getElementsByClassName('settingsAuthAccountSelect')
            for(let i=0; i<selectBtns.length; i++){
                if(selectBtns[i].hasAttribute('selected')){
                    selectBtns[i].removeAttribute('selected')
                    selectBtns[i].textContent = Lang.queryJS('settings.authAccountSelect.selectButton')
                }
            }
            val.setAttribute('selected', '')
            val.textContent = Lang.queryJS('settings.authAccountSelect.selectedButton')
            setSelectedAccount(val.closest('.settingsAuthAccount').getAttribute('uuid'))
        }
    })
}

/**
 * Bind functionality for the log out button. If the logged out account was
 * the selected account, another account will be selected and the UI will
 * be updated accordingly.
 */
function bindAuthAccountLogOut(){
    Array.from(document.getElementsByClassName('settingsAuthAccountLogOut')).map((val) => {
        val.onclick = (e) => {
            let isLastAccount = false
            if(Object.keys(ConfigManager.getAuthAccounts()).length === 1){
                isLastAccount = true
                setOverlayContent(
                    Lang.queryJS('settings.authAccountLogout.lastAccountWarningTitle'),
                    Lang.queryJS('settings.authAccountLogout.lastAccountWarningMessage'),
                    Lang.queryJS('settings.authAccountLogout.confirmButton'),
                    Lang.queryJS('settings.authAccountLogout.cancelButton')
                )
                setOverlayHandler(() => {
                    processLogOut(val, isLastAccount)
                    toggleOverlay(false)
                })
                setDismissHandler(() => {
                    toggleOverlay(false)
                })
                toggleOverlay(true, true)
            } else {
                processLogOut(val, isLastAccount)
            }

        }
    })
}

let msAccDomElementCache
/**
 * Process a log out.
 *
 * @param {Element} val The log out button element.
 * @param {boolean} isLastAccount If this logout is on the last added account.
 */
function processLogOut(val, isLastAccount){
    const parent = val.closest('.settingsAuthAccount')
    const uuid = parent.getAttribute('uuid')
    const prevSelAcc = ConfigManager.getSelectedAccount()
    const targetAcc = ConfigManager.getAuthAccount(uuid)
    if(targetAcc.type === 'microsoft') {
        msAccDomElementCache = parent
        switchView(getCurrentView(), VIEWS.waiting, 500, 500, () => {
            Imperium.msftOpenLogout(uuid, isLastAccount)
        })
    } else {
        // The row goes only once the account is actually removed: fading
        // it out up front hid the account even when the removal failed.
        return AuthManager.removeMojangAccount(uuid).then(() => {
            $(parent).fadeOut(250, () => {
                parent.remove()
            })
            if(!isLastAccount && prevSelAcc != null && uuid === prevSelAcc.uuid){
                const selAcc = ConfigManager.getSelectedAccount()
                if(selAcc != null){
                    refreshAuthAccountSelected(selAcc.uuid)
                    updateSelectedAccount(selAcc)
                    validateSelectedAccount()
                }
            }
            if(isLastAccount) {
                loginOptionsCancelEnabled(false)
                loginOptionsViewOnLoginSuccess = VIEWS.settings
                loginOptionsViewOnLoginCancel = VIEWS.loginOptions
                switchView(getCurrentView(), VIEWS.loginOptions)
            }
        }).catch((err) => {
            msftLogoutLogger.error('Mojang logout failed.', err)
            setOverlayContent(
                Lang.queryJS('settings.authAccountLogout.errorTitle'),
                Lang.queryJS('settings.authAccountLogout.errorMessage'),
                Lang.queryJS('settings.authAccountLogout.okButton')
            )
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    }
}

// Bind reply for Microsoft Logout.
Imperium.onMsftReplyLogout((...arguments_) => {
    if (arguments_[0] === MSFT_REPLY_TYPE.ERROR) {
        switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {

            if(arguments_.length > 1 && arguments_[1] === MSFT_ERROR.NOT_FINISHED) {
                // User cancelled.
                msftLogoutLogger.info('Logout cancelled by user.')
                return
            }

            // Unexpected error.
            setOverlayContent(
                Lang.queryJS('settings.msftLogout.errorTitle'),
                Lang.queryJS('settings.msftLogout.errorMessage'),
                Lang.queryJS('settings.msftLogout.okButton')
            )
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    } else if(arguments_[0] === MSFT_REPLY_TYPE.SUCCESS) {

        const uuid = arguments_[1]
        const isLastAccount = arguments_[2]
        const prevSelAcc = ConfigManager.getSelectedAccount()

        msftLogoutLogger.info('Logout Successful. uuid:', uuid)

        AuthManager.removeMicrosoftAccount(uuid)
            .then(() => {
                if(!isLastAccount && uuid === prevSelAcc.uuid){
                    const selAcc = ConfigManager.getSelectedAccount()
                    refreshAuthAccountSelected(selAcc.uuid)
                    updateSelectedAccount(selAcc)
                    validateSelectedAccount()
                }
                if(isLastAccount) {
                    loginOptionsCancelEnabled(false)
                    loginOptionsViewOnLoginSuccess = VIEWS.settings
                    loginOptionsViewOnLoginCancel = VIEWS.loginOptions
                    switchView(getCurrentView(), VIEWS.loginOptions)
                }
                if(msAccDomElementCache) {
                    msAccDomElementCache.remove()
                    msAccDomElementCache = null
                }
            })
            .finally(() => {
                if(!isLastAccount) {
                    switchView(getCurrentView(), VIEWS.settings, 500, 500)
                }
            })

    }
})

/**
 * Refreshes the status of the selected account on the auth account
 * elements.
 *
 * @param {string} uuid The UUID of the new selected account.
 */
function refreshAuthAccountSelected(uuid){
    Array.from(document.getElementsByClassName('settingsAuthAccount')).map((val) => {
        const selBtn = val.getElementsByClassName('settingsAuthAccountSelect')[0]
        if(uuid === val.getAttribute('uuid')){
            selBtn.setAttribute('selected', '')
            selBtn.textContent = Lang.queryJS('settings.authAccountSelect.selectedButton')
        } else {
            if(selBtn.hasAttribute('selected')){
                selBtn.removeAttribute('selected')
            }
            selBtn.textContent = Lang.queryJS('settings.authAccountSelect.selectButton')
        }
    })
}

const settingsCurrentMicrosoftAccounts = document.getElementById('settingsCurrentMicrosoftAccounts')
const settingsCurrentMojangAccounts = document.getElementById('settingsCurrentMojangAccounts')

/**
 * Add auth account elements for each one stored in the authentication database.
 */
function populateAuthAccounts(){
    const authAccounts = ConfigManager.getAuthAccounts()
    const authKeys = Object.keys(authAccounts)
    if(authKeys.length === 0){
        return
    }
    // The selected account can be gone at startup (its tokens were sealed on
    // another PC), while other accounts remain. Pick the first one and persist
    // it so the list renders and Play has an account to launch with.
    let selectedAccount = ConfigManager.getSelectedAccount()
    if(selectedAccount == null){
        selectedAccount = ConfigManager.setSelectedAccount(authKeys[0])
        ConfigManager.save()
        updateSelectedAccount(selectedAccount)
    }
    const selectedUUID = selectedAccount.uuid

    const microsoftAccounts = document.createDocumentFragment()
    const mojangAccounts = document.createDocumentFragment()

    authKeys.forEach((val) => {
        const acc = authAccounts[val]

        const selectBtn = RenderUtil.el('button', { class: 'settingsAuthAccountSelect' },
            selectedUUID === acc.uuid
                ? Lang.queryJS('settings.authAccountPopulate.selectedAccount')
                : Lang.queryJS('settings.authAccountPopulate.selectAccount')
        )
        if(selectedUUID === acc.uuid){
            selectBtn.setAttribute('selected', '')
        }

        const account = RenderUtil.el('div', { class: 'settingsAuthAccount', uuid: acc.uuid }, [
            RenderUtil.el('div', { class: 'settingsAuthAccountLeft' }, [
                RenderUtil.el('img', { class: 'settingsAuthAccountImage', alt: acc.displayName, src: `https://mc-heads.net/body/${acc.uuid}/60` })
            ]),
            RenderUtil.el('div', { class: 'settingsAuthAccountRight' }, [
                RenderUtil.el('div', { class: 'settingsAuthAccountDetails' }, [
                    RenderUtil.el('div', { class: 'settingsAuthAccountDetailPane' }, [
                        RenderUtil.el('div', { class: 'settingsAuthAccountDetailTitle' }, Lang.queryJS('settings.authAccountPopulate.username')),
                        RenderUtil.el('div', { class: 'settingsAuthAccountDetailValue' }, acc.displayName)
                    ]),
                    RenderUtil.el('div', { class: 'settingsAuthAccountDetailPane' }, [
                        RenderUtil.el('div', { class: 'settingsAuthAccountDetailTitle' }, Lang.queryJS('settings.authAccountPopulate.uuid')),
                        RenderUtil.el('div', { class: 'settingsAuthAccountDetailValue' }, acc.uuid)
                    ])
                ]),
                RenderUtil.el('div', { class: 'settingsAuthAccountActions' }, [
                    selectBtn,
                    RenderUtil.el('div', { class: 'settingsAuthAccountWrapper' }, [
                        RenderUtil.el('button', { class: 'settingsAuthAccountLogOut' }, Lang.queryJS('settings.authAccountPopulate.logout'))
                    ])
                ])
            ])
        ])

        if(acc.type === 'microsoft') {
            microsoftAccounts.appendChild(account)
        } else {
            mojangAccounts.appendChild(account)
        }

    })

    settingsCurrentMicrosoftAccounts.replaceChildren(microsoftAccounts)
    settingsCurrentMojangAccounts.replaceChildren(mojangAccounts)
}

/**
 * Prepare the accounts tab for display.
 */
function prepareAccountsTab() {
    populateAuthAccounts()
    bindAuthAccountSelect()
    bindAuthAccountLogOut()
}

/**
 * Minecraft Tab
 */

/**
  * Disable decimals, negative signs, and scientific notation.
  */
document.getElementById('settingsGameWidth').addEventListener('keydown', (e) => {
    if(/^[-.eE]$/.test(e.key)){
        e.preventDefault()
    }
})
document.getElementById('settingsGameHeight').addEventListener('keydown', (e) => {
    if(/^[-.eE]$/.test(e.key)){
        e.preventDefault()
    }
})

/**
 * Mods Tab
 */

const settingsModsContainer = document.getElementById('settingsModsContainer')

/**
 * Resolve and update the mods on the UI.
 */
async function resolveModsForUI(){
    const serv = ConfigManager.getSelectedServer()

    const distro = await DistroAPI.getDistribution()
    const servConf = ConfigManager.getModConfiguration(serv)

    const modStr = parseModulesForUI(distro.getServerById(serv).modules, false, servConf.mods)

    document.getElementById('settingsReqModsContent').replaceChildren(modStr.reqMods)
    document.getElementById('settingsOptModsContent').replaceChildren(modStr.optMods)
}

/**
 * Recursively build the mod UI elements.
 *
 * @param {Object[]} mdls An array of modules to parse.
 * @param {boolean} submodules Whether or not we are parsing submodules.
 * @param {Object} servConf The server configuration object for this module level.
 */
function parseModulesForUI(mdls, submodules, servConf){

    const reqMods = document.createDocumentFragment()
    const optMods = document.createDocumentFragment()

    for(const mdl of mdls){

        if(mdl.rawModule.type === Type.ForgeMod || mdl.rawModule.type === Type.LiteMod || mdl.rawModule.type === Type.LiteLoader || mdl.rawModule.type === Type.FabricMod){

            const versionlessId = mdl.getVersionlessMavenIdentifier()
            const modClass = `settingsBaseMod settings${submodules ? 'Sub' : ''}Mod`

            const modDetails = RenderUtil.el('div', { class: 'settingsModDetails' }, [
                RenderUtil.el('span', { class: 'settingsModName' }, mdl.rawModule.name),
                RenderUtil.el('span', { class: 'settingsModVersion' }, 'v' + mdl.mavenComponents.version)
            ])

            const toggleInput = RenderUtil.el('input', { type: 'checkbox' })
            const toggle = RenderUtil.el('label', { class: 'toggleSwitch' }, [
                toggleInput,
                RenderUtil.el('span', { class: 'toggleSwitchSlider' })
            ])

            const modContent = RenderUtil.el('div', { class: 'settingsModContent' }, [
                RenderUtil.el('div', { class: 'settingsModMainWrapper' }, [
                    RenderUtil.el('div', { class: 'settingsModStatus' }),
                    modDetails
                ]),
                toggle
            ])

            let subConf
            let mod
            if(mdl.getRequired().value){
                subConf = servConf[versionlessId]
                mod = RenderUtil.el('div', { id: versionlessId, class: modClass, enabled: '' }, [modContent])
                toggle.setAttribute('reqmod', '')
                toggleInput.setAttribute('checked', '')

            } else {

                const conf = servConf[versionlessId]
                const val = typeof conf === 'object' ? conf.value : conf
                subConf = conf != null && typeof conf === 'object' ? conf.mods : undefined

                mod = RenderUtil.el('div', { id: versionlessId, class: modClass }, [modContent])
                if(val){
                    mod.setAttribute('enabled', '')
                }
                toggleInput.setAttribute('formod', versionlessId)
                if(val){
                    toggleInput.setAttribute('checked', '')
                }

            }

            if(mdl.subModules.length > 0){
                const sub = parseModulesForUI(mdl.subModules, true, subConf)
                mod.appendChild(RenderUtil.el('div', { class: 'settingsSubModContainer' }, [
                    sub.reqMods,
                    sub.optMods
                ]))
            }

            if(mdl.getRequired().value){
                reqMods.appendChild(mod)
            } else {
                optMods.appendChild(mod)
            }
        }
    }

    return {
        reqMods,
        optMods
    }

}

/**
 * Bind functionality to mod config toggle switches. Switching the value
 * will also switch the status color on the left of the mod UI.
 */
function bindModsToggleSwitch(){
    const sEls = settingsModsContainer.querySelectorAll('[formod]')
    Array.from(sEls).map((v, index, arr) => {
        v.onchange = () => {
            if(v.checked) {
                document.getElementById(v.getAttribute('formod')).setAttribute('enabled', '')
            } else {
                document.getElementById(v.getAttribute('formod')).removeAttribute('enabled')
            }
            if(v.getAttribute('formod') === SHADER_LOADER_ID){
                resolveShaderpacksForUI(v.checked)
            }
        }
    })
}


/**
 * Save the mod configuration based on the UI values.
 */
function saveModConfiguration(){
    const serv = ConfigManager.getSelectedServer()
    const modConf = ConfigManager.getModConfiguration(serv)
    modConf.mods = _saveModConfiguration(modConf.mods)
    ConfigManager.setModConfiguration(serv, modConf)
}

/**
 * Recursively save mod config with submods.
 *
 * @param {Object} modConf Mod config object to save.
 */
function _saveModConfiguration(modConf){
    for(let m of Object.entries(modConf)){
        const tSwitch = settingsModsContainer.querySelectorAll(`[formod='${m[0]}']`)
        // An old entry can have no switch on screen (the mod left the
        // distribution, or it is a required parent): keep its stored
        // value instead of crashing the whole save. Submods are still
        // walked below in that case, they may have switches of their own.
        const hasSwitch = tSwitch.length > 0
        if(!hasSwitch || !tSwitch[0].hasAttribute('dropin')){
            if(typeof m[1] === 'boolean'){
                if(hasSwitch){
                    modConf[m[0]] = tSwitch[0].checked
                }
            } else {
                if(m[1] != null){
                    if(tSwitch.length > 0){
                        modConf[m[0]].value = tSwitch[0].checked
                    }
                    if(modConf[m[0]].mods != null){
                        modConf[m[0]].mods = _saveModConfiguration(modConf[m[0]].mods)
                    }
                }
            }
        }
    }
    return modConf
}

// Drop-in mod elements.

let CACHE_SETTINGS_MODS_DIR
let CACHE_DROPIN_MODS

/**
 * Whether a discovered drop-in mod is enabled. Purely derived from the
 * file name (.disabled suffix).
 *
 * @param {string} fullName The full name of the discovered mod.
 * @returns {boolean} True if the mod is enabled.
 */
function isDropinModEnabled(fullName){
    return !fullName.endsWith('.disabled')
}

/**
 * Format a file size for the Mods list.
 *
 * @param {?number} bytes File size in bytes.
 * @returns {string} Human-readable size, or an empty string.
 */
function formatDropinFileSize(bytes){
    if(bytes == null || !Number.isFinite(bytes) || bytes < 0){
        return ''
    }
    if(bytes < 1024){
        return `${bytes} B`
    }
    const units = ['KB', 'MB', 'GB']
    let value = bytes / 1024
    let unit = 0
    while(value >= 1024 && unit < units.length - 1){
        value /= 1024
        unit++
    }
    return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`
}

/**
 * The version and file size line shown under a drop-in mod name.
 *
 * @param {Object} dropin A scanned drop-in mod entry.
 * @returns {string} e.g. "v1.2.3 — 1.4 MB".
 */
function describeDropinModMeta(dropin){
    const parts = []
    if(dropin.version != null && String(dropin.version).length > 0){
        parts.push(`v${dropin.version}`)
    }
    const size = formatDropinFileSize(dropin.fileSize)
    if(size.length > 0){
        parts.push(size)
    }
    return parts.join(' — ')
}

/**
 * Resolve any located drop-in mods for this server and
 * populate the results onto the UI.
 */
async function resolveDropinModsForUI(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    const scan = await Imperium.modsScan(serv.rawServer.id)
    CACHE_SETTINGS_MODS_DIR = scan.modsDir
    CACHE_DROPIN_MODS = scan.mods

    const dropinMods = document.createDocumentFragment()

    for(dropin of CACHE_DROPIN_MODS){
        const toggleInput = RenderUtil.el('input', { type: 'checkbox', formod: dropin.fullName, dropin: '' })
        if(!dropin.disabled){
            toggleInput.setAttribute('checked', '')
        }
        const modDetails = [
            RenderUtil.el('span', { class: 'settingsModName' }, dropin.modName || dropin.name)
        ]
        const meta = describeDropinModMeta(dropin)
        if(meta.length > 0){
            modDetails.push(RenderUtil.el('span', { class: 'settingsModMeta' }, meta))
        }
        modDetails.push(RenderUtil.el('div', { class: 'settingsDropinRemoveWrapper' }, [
            RenderUtil.el('button', { class: 'settingsDropinRemoveButton', remmod: dropin.fullName }, Lang.queryJS('settings.dropinMods.removeButton'))
        ]))
        const dropinMod = RenderUtil.el('div', { id: dropin.fullName, class: 'settingsBaseMod settingsDropinMod' }, [
            RenderUtil.el('div', { class: 'settingsModContent' }, [
                RenderUtil.el('div', { class: 'settingsModMainWrapper' }, [
                    RenderUtil.el('div', { class: 'settingsModStatus' }),
                    RenderUtil.el('div', { class: 'settingsModDetails' }, modDetails)
                ]),
                RenderUtil.el('label', { class: 'toggleSwitch' }, [
                    toggleInput,
                    RenderUtil.el('span', { class: 'toggleSwitchSlider' })
                ])
            ])
        ])
        if(!dropin.disabled){
            dropinMod.setAttribute('enabled', '')
        }
        dropinMods.appendChild(dropinMod)
    }

    document.getElementById('settingsDropinModsContent').replaceChildren(dropinMods)
}

/**
 * Bind the remove button for each loaded drop-in mod.
 */
function bindDropinModsRemoveButton(){
    const sEls = settingsModsContainer.querySelectorAll('[remmod]')
    Array.from(sEls).map((v, index, arr) => {
        v.onclick = async () => {
            const fullName = v.getAttribute('remmod')
            const dropin = CACHE_DROPIN_MODS.find(d => d.fullName === fullName)
            const res = dropin != null
                ? await Imperium.trashItem(dropin.path)
                : { result: false, error: 'Unknown mod.' }
            if(res.result){
                document.getElementById(fullName).remove()
            } else {
                setOverlayContent(
                    Lang.queryJS('settings.dropinMods.deleteFailedTitle', { fullName }),
                    Lang.queryJS('settings.dropinMods.deleteFailedMessage'),
                    Lang.queryJS('settings.dropinMods.okButton')
                )
                setOverlayHandler(null)
                toggleOverlay(true)
            }
        }
    })
}

/**
 * Bind functionality to the file system button for the selected
 * server configuration.
 */
function bindDropinDropTarget(el){
    if(el == null){
        return
    }
    el.ondragenter = e => {
        e.dataTransfer.dropEffect = 'copy'
        el.setAttribute('drag', '')
        e.preventDefault()
    }
    el.ondragover = e => {
        e.preventDefault()
    }
    el.ondragleave = e => {
        el.removeAttribute('drag')
    }

    el.ondrop = async e => {
        el.removeAttribute('drag')
        e.preventDefault()

        await addDroppedFiles(e.dataTransfer.files, 'mod')
        await reloadDropinMods()
    }
}

function bindDropinModFileSystemButton(){
    const fsBtn = document.getElementById('settingsDropinFileSystemButton')
    fsBtn.onclick = async () => {
        const res = await Imperium.showOpenDialog({
            title: Lang.queryJS('settings.addMods'),
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: Lang.queryJS('settings.dropinMods.jarFiles'), extensions: ['jar'] }]
        })
        if(res == null || res.ok !== true || res.canceled || !Array.isArray(res.filePaths) || res.filePaths.length === 0){
            return
        }
        const files = res.filePaths.map(p => ({ name: String(p).split(/[\\/]/).pop(), path: p }))
        await addDroppedFiles(files, 'mod')
        await reloadDropinMods()
    }
    bindDropinDropTarget(fsBtn)
    bindDropinDropTarget(document.getElementById('settingsDropinModsContent'))
    const openBtn = document.getElementById('settingsOpenModsFolderButton')
    if(openBtn != null){
        openBtn.onclick = () => {
            Imperium.openPath(CACHE_SETTINGS_MODS_DIR)
                .catch(err => msftLoginLogger.error('Unable to open mods folder.', err))
        }
    }
}

/**
 * Move dropped files into the server's mods or shaderpacks folder via
 * the main process. Absolute source paths are resolved in the preload
 * (webUtils), names re-validated main-side.
 *
 * @param {FileList} files The dropped files.
 * @param {string} kind 'mod' or 'shader'.
 */
async function addDroppedFiles(files, kind){
    const names = []
    const paths = []
    for(const file of files){
        names.push(file.name)
        paths.push(typeof file.path === 'string' && file.path.length > 0 ? file.path : Imperium.pathForFile(file))
    }
    if(names.length === 0){
        return
    }
    const serverId = ConfigManager.getSelectedServer()
    const res = await Imperium.modsAdd(serverId, kind, names, paths)
    if(!res.ok){
        msftLoginLogger.error('Unable to add dropped files.', res.error)
        if(!isOverlayVisible()){
            setOverlayContent(
                res.error?.title || Lang.queryJS('settings.dropinMods.addFailedTitle'),
                res.error?.desc || Lang.queryJS('settings.dropinMods.addFailedMessage'),
                Lang.queryJS('settings.dropinMods.okButton')
            )
            setOverlayHandler(null)
            toggleOverlay(true)
        }
        return
    }
    if(Array.isArray(res.skipped) && res.skipped.length > 0 && !isOverlayVisible()){
        const lines = res.skipped.map(s => `${s.name} — ${s.reason}`)
        setOverlayContent(
            Lang.queryJS('settings.dropinMods.addSkippedTitle'),
            `${Lang.queryJS('settings.dropinMods.addSkippedMessage')}<br><br>${lines.join('<br>')}`,
            Lang.queryJS('settings.dropinMods.okButton')
        )
        setOverlayHandler(null)
        toggleOverlay(true)
    }
}

/**
 * Record a successful toggle everywhere the old file name is held: the
 * cache entry the next save compares against, and the row's id / switch
 * / remove-button attributes (all keyed by fullName).
 *
 * Without this, retrying Done after a partial failure re-toggles this
 * file under its old name: the rename fails (the file already moved),
 * and the revert for that failure would put the switch back to a state
 * the disk no longer has. The cached path feeds the remove button, so
 * it moves with the file too.
 *
 * @param {Object} dropin The cached drop-in mod ({fullName, path}).
 * @param {Element} dropinUI The mod's row element.
 * @param {boolean} enabled The state the toggle just applied.
 */
function recordSuccessfulDropinToggle(dropin, dropinUI, enabled){
    const oldFullName = dropin.fullName
    const newFullName = enabled ? oldFullName.slice(0, -'.disabled'.length) : oldFullName + '.disabled'
    dropin.fullName = newFullName
    dropin.disabled = !enabled
    if(typeof dropin.path === 'string' && dropin.path.endsWith(oldFullName)){
        dropin.path = dropin.path.slice(0, dropin.path.length - oldFullName.length) + newFullName
    }
    dropinUI.setAttribute('id', newFullName)
    dropinUI.id = newFullName
    for(const [attr, selector] of [['formod', 'formod'], ['remmod', 'remmod']]){
        const els = settingsModsContainer.querySelectorAll(`[${selector}='${oldFullName}']`)
        if(els.length > 0){
            els[0].setAttribute(attr, newFullName)
        }
    }
}

/**
 * Put one drop-in mod's switch back to the state on disk (its file name)
 * after a failed toggle, so the list never claims a state the files do
 * not have. Toggles that worked are left alone.
 *
 * @param {Object} dropin The cached drop-in mod ({fullName}).
 * @param {Element} dropinUI The mod's row element.
 */
function revertDropinModToggle(dropin, dropinUI){
    const enabled = isDropinModEnabled(dropin.fullName)
    if(enabled){
        dropinUI.setAttribute('enabled', '')
    } else {
        dropinUI.removeAttribute('enabled')
    }
    const tSwitch = settingsModsContainer.querySelectorAll(`[formod='${dropin.fullName}']`)
    if(tSwitch.length > 0){
        tSwitch[0].checked = enabled
        if(enabled){
            tSwitch[0].setAttribute('checked', '')
        } else {
            tSwitch[0].removeAttribute('checked')
        }
    }
}

/**
 * Save drop-in mod states. Enabling and disabling is just a matter
 * of adding/removing the .disabled extension.
 *
 * @returns {Promise<boolean>} True when every toggle succeeded.
 */
async function saveDropinModConfiguration(){
    const saves = []
    for(const dropin of CACHE_DROPIN_MODS){
        const dropinUI = document.getElementById(dropin.fullName)
        if(dropinUI != null){
            const dropinUIEnabled = dropinUI.hasAttribute('enabled')
            if(isDropinModEnabled(dropin.fullName) != dropinUIEnabled){
                saves.push(
                    Imperium.modsToggle(ConfigManager.getSelectedServer(), dropin.fullName, dropinUIEnabled)
                        .then(res => {
                            if(res?.ok !== true){
                                revertDropinModToggle(dropin, dropinUI)
                                if(!isOverlayVisible()){
                                    setOverlayContent(
                                        Lang.queryJS('settings.dropinMods.failedToggleTitle'),
                                        res?.error?.desc || Lang.queryJS('settings.dropinMods.okButton'),
                                        Lang.queryJS('settings.dropinMods.okButton')
                                    )
                                    setOverlayHandler(null)
                                    toggleOverlay(true)
                                }
                                return false
                            }
                            recordSuccessfulDropinToggle(dropin, dropinUI, dropinUIEnabled)
                            return true
                        })
                        .catch(err => {
                            revertDropinModToggle(dropin, dropinUI)
                            if(!isOverlayVisible()){
                                setOverlayContent(
                                    Lang.queryJS('settings.dropinMods.failedToggleTitle'),
                                    err?.message || Lang.queryJS('settings.dropinMods.okButton'),
                                    Lang.queryJS('settings.dropinMods.okButton')
                                )
                                setOverlayHandler(null)
                                toggleOverlay(true)
                            }
                            return false
                        })
                )
            }
        }
    }
    const results = await Promise.all(saves)
    return results.every(saved => saved)
}

// Refresh the drop-in mods when F5 is pressed.
// Only active on the mods tab.
document.addEventListener('keydown', async (e) => {
    if(getCurrentView() === VIEWS.settings && selectedSettingsTab === 'settingsTabMods'){
        if(e.key === 'F5'){
            await reloadDropinMods()
            saveShaderpackSettings()
            await resolveShaderpacksForUI()
        }
    }
})

async function reloadDropinMods(){
    await resolveDropinModsForUI()
    bindDropinModsRemoveButton()
    bindDropinModFileSystemButton()
    bindModsToggleSwitch()
}

// Shaderpack

let CACHE_SETTINGS_INSTANCE_DIR
let CACHE_SHADERPACKS
let CACHE_SELECTED_SHADERPACK
let CACHE_SHADER_LOADER_ACTIVE = false

// Versionless id of the shader-loader mod whose toggle governs the
// Shaderpacks section. Keep in sync with DropinModUtil.SHADER_LOADER_IDS
// (app/assets/js/dropinmodutil.js) and distribution/distribution.json.
const SHADER_LOADER_ID = 'com.modrinth:iris'

function updateShaderpacksVisibility(active){
    CACHE_SHADER_LOADER_ACTIVE = active === true
    document.getElementById('settingsShadersContainer').style.display = CACHE_SHADER_LOADER_ACTIVE ? '' : 'none'
}

/**
 * Load shaderpack information. The section is only shown while a
 * shader loader (Iris) is enabled for the selected server; without
 * one, choosing a pack would do nothing in game.
 *
 * @param {boolean} loaderActiveOverride Live toggle state when the mod
 * switch was just flipped (the saved mod config only updates on Done).
 */
async function resolveShaderpacksForUI(loaderActiveOverride){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    const scan = await Imperium.shadersScan(serv.rawServer.id)
    CACHE_SETTINGS_INSTANCE_DIR = scan.instanceDir
    CACHE_SHADERPACKS = scan.packs
    CACHE_SELECTED_SHADERPACK = scan.selected

    updateShaderpacksVisibility(typeof loaderActiveOverride === 'boolean' ? loaderActiveOverride : scan.loaderActive === true)
    setShadersOptions(CACHE_SHADERPACKS, CACHE_SELECTED_SHADERPACK)
}

function chooseSettingsOption(option){
    const optionsDiv = option.parentNode
    const selectedDiv = optionsDiv.previousElementSibling
    selectedDiv.textContent = option.textContent
    for(let sib of listSettingsSelectOptions(optionsDiv)){
        sib.removeAttribute('selected')
        sib.setAttribute('aria-selected', 'false')
    }
    option.setAttribute('selected', '')
    option.setAttribute('aria-selected', 'true')
    closeSettingsSelect()
    focusSettingsOption(selectedDiv)
}

function setShadersOptions(arr, selected){
    const cont = document.getElementById('settingsShadersOptions')
    cont.replaceChildren()
    for(let opt of arr) {
        const d = document.createElement('DIV')
        d.textContent = opt.name
        d.setAttribute('value', opt.fullName)
        d.setAttribute('role', 'option')
        d.setAttribute('tabindex', '-1')
        if(opt.fullName === selected) {
            d.setAttribute('selected', '')
            d.setAttribute('aria-selected', 'true')
            document.getElementById('settingsShadersSelected').textContent = opt.name
        } else {
            d.setAttribute('aria-selected', 'false')
        }
        d.addEventListener('click', function() {
            chooseSettingsOption(this)
        })
        d.addEventListener('keydown', function(e) {
            const optionsDiv = this.parentNode
            const options = listSettingsSelectOptions(optionsDiv)
            const idx = options.indexOf(this)
            const selectedDiv = optionsDiv.previousElementSibling
            if(e.key === 'ArrowDown'){
                e.preventDefault()
                focusSettingsOption(options[(idx + 1) % options.length])
            } else if(e.key === 'ArrowUp'){
                e.preventDefault()
                focusSettingsOption(options[(idx - 1 + options.length) % options.length])
            } else if(e.key === 'Home'){
                e.preventDefault()
                focusSettingsOption(options[0])
            } else if(e.key === 'End'){
                e.preventDefault()
                focusSettingsOption(options[options.length - 1])
            } else if(e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar'){
                e.preventDefault()
                chooseSettingsOption(this)
            } else if(e.key === 'Escape'){
                e.preventDefault()
                e.stopPropagation()
                closeSettingsSelect()
                focusSettingsOption(selectedDiv)
            } else if(e.key === 'Tab'){
                closeSettingsSelect()
            }
        })
        cont.appendChild(d)
    }
}

/**
 * Save the selected shaderpack.
 *
 * @returns {Promise<boolean>} True when there was nothing to save or it saved.
 */
async function saveShaderpackSettings(){
    // Without an active shader loader there is nothing to save, and
    // writing iris.properties could clobber keys set in game.
    if(!CACHE_SHADER_LOADER_ACTIVE){
        return true
    }
    let sel = 'OFF'
    for(let opt of document.getElementById('settingsShadersOptions').childNodes){
        if(opt.hasAttribute && opt.hasAttribute('selected')){
            sel = opt.getAttribute('value')
        }
    }
    try {
        const res = await Imperium.shaderSet(ConfigManager.getSelectedServer(), sel)
        if(res?.ok !== true){
            msftLoginLogger.error('Unable to save shaderpack settings.', res?.error)
            showShaderpackSaveFailure()
            return false
        }
        return true
    } catch(err) {
        msftLoginLogger.error('Unable to save shaderpack settings.', err)
        showShaderpackSaveFailure()
        return false
    }
}

/**
 * Tell the player that a shaderpack change was not saved. The previously
 * selected pack stays active in game, so the message says what to try next.
 */
function showShaderpackSaveFailure(){
    if(isOverlayVisible()){
        return
    }
    setOverlayContent(
        Lang.queryJS('settings.shaderpacks.saveFailedTitle'),
        Lang.queryJS('settings.shaderpacks.saveFailedMessage'),
        Lang.queryJS('settings.shaderpacks.okButton')
    )
    setOverlayHandler(null)
    toggleOverlay(true)
}

function bindShaderpackButton() {
    const spBtn = document.getElementById('settingsShaderpackButton')
    spBtn.onclick = () => {
        const p = CACHE_SETTINGS_INSTANCE_DIR + '/shaderpacks'
        Imperium.openPath(p)
            .catch(err => msftLoginLogger.error('Unable to open shaderpacks folder.', err))
    }
    spBtn.ondragenter = e => {
        e.dataTransfer.dropEffect = 'move'
        spBtn.setAttribute('drag', '')
        e.preventDefault()
    }
    spBtn.ondragover = e => {
        e.preventDefault()
    }
    spBtn.ondragleave = e => {
        spBtn.removeAttribute('drag')
    }

    spBtn.ondrop = async e => {
        spBtn.removeAttribute('drag')
        e.preventDefault()

        await addDroppedFiles(e.dataTransfer.files, 'shader')
        saveShaderpackSettings()
        await resolveShaderpacksForUI()
    }
}

// Server status bar functions.

/**
 * Load the currently selected server information onto the mods tab.
 */
async function loadSelectedServerOnModsTab(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    for(const container of document.getElementsByClassName('settingsSelServContent')) {
        container.replaceChildren(...buildServerListingChildren(serv.rawServer, Lang.queryJS('settings.serverListing.mainServer')))
    }
}

// Bind functionality for the server switch button.
Array.from(document.getElementsByClassName('settingsSwitchServerButton')).forEach(el => {
    el.addEventListener('click', async e => {
        e.target.blur()
        await toggleServerSelection(true)
    })
})

/**
 * Save mod configuration for the current selected server.
 */
function saveAllModConfigurations(){
    saveModConfiguration()
    ConfigManager.save()
    saveDropinModConfiguration()
}

/**
 * Function to refresh the current tab whenever the selected
 * server is changed.
 */
function animateSettingsTabRefresh(){
    $(`#${selectedSettingsTab}`).fadeOut(500, async () => {
        await prepareSettings()
        $(`#${selectedSettingsTab}`).fadeIn(500)
    })
}

/**
 * Prepare the Mods tab for display.
 */
async function prepareModsTab(first){
    await resolveModsForUI()
    await resolveDropinModsForUI()
    await resolveShaderpacksForUI()
    bindDropinModsRemoveButton()
    bindDropinModFileSystemButton()
    bindShaderpackButton()
    bindModsToggleSwitch()
    await loadSelectedServerOnModsTab()
}

/**
 * Java Tab
 */

// DOM Cache
const settingsMaxRAMRange     = document.getElementById('settingsMaxRAMRange')
const settingsMinRAMRange     = document.getElementById('settingsMinRAMRange')
const settingsMaxRAMLabel     = document.getElementById('settingsMaxRAMLabel')
const settingsMinRAMLabel     = document.getElementById('settingsMinRAMLabel')
const settingsMemoryTotal     = document.getElementById('settingsMemoryTotal')
const settingsRAMWarning      = document.getElementById('settingsRAMWarning')
const settingsMemoryAvail     = document.getElementById('settingsMemoryAvail')
const settingsMemoryDesc      = document.getElementById('settingsMemoryDesc')
const settingsJavaExecDetails = document.getElementById('settingsJavaExecDetails')
const settingsJavaReqDesc     = document.getElementById('settingsJavaReqDesc')
const settingsJvmOptsLink     = document.getElementById('settingsJvmOptsLink')

// Bind on change event for min memory container.
settingsMinRAMRange.onchange = (e) => {

    // Current range values
    const sMaxV = Number(settingsMaxRAMRange.getAttribute('value'))
    const sMinV = Number(settingsMinRAMRange.getAttribute('value'))

    // Get reference to range bar.
    const bar = e.target.getElementsByClassName('rangeSliderBar')[0]
    // Calculate effective total memory.
    const max = SETTINGS_TOTAL_MEM/1073741824

    // Change range bar color based on the selected value.
    if(sMinV >= max/2){
        bar.style.background = '#e86060'
    } else if(sMinV >= max/4) {
        bar.style.background = '#e8e18b'
    } else {
        bar.style.background = null
    }

    // Increase maximum memory if the minimum exceeds its value.
    if(sMaxV < sMinV){
        const sliderMeta = calculateRangeSliderMeta(settingsMaxRAMRange)
        updateRangedSlider(settingsMaxRAMRange, sMinV,
            ((sMinV-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)
        settingsMaxRAMLabel.textContent = sMinV.toFixed(1) + 'G'
    }

    // Update label
    settingsMinRAMLabel.textContent = sMinV.toFixed(1) + 'G'
}

// Bind on change event for max memory container.
settingsMaxRAMRange.onchange = (e) => {
    // Current range values
    const sMaxV = Number(settingsMaxRAMRange.getAttribute('value'))
    const sMinV = Number(settingsMinRAMRange.getAttribute('value'))

    // Get reference to range bar.
    const bar = e.target.getElementsByClassName('rangeSliderBar')[0]
    // Calculate effective total memory.
    const max = SETTINGS_TOTAL_MEM/1073741824

    // Change range bar color based on the selected value.
    if(sMaxV >= max/2){
        bar.style.background = '#e86060'
    } else if(sMaxV >= max/4) {
        bar.style.background = '#e8e18b'
    } else {
        bar.style.background = null
    }

    // Decrease the minimum memory if the maximum value is less.
    if(sMaxV < sMinV){
        const sliderMeta = calculateRangeSliderMeta(settingsMaxRAMRange)
        updateRangedSlider(settingsMinRAMRange, sMaxV,
            ((sMaxV-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)
        settingsMinRAMLabel.textContent = sMaxV.toFixed(1) + 'G'
    }
    settingsMaxRAMLabel.textContent = sMaxV.toFixed(1) + 'G'
    updateRAMWarning(sMaxV)
}

// RAM figures for the Java tab, all in GB, resolved once in bindMinMaxRam
// from the distribution's ram config and this PC's ceiling. The sliders, the
// warning and the description read these instead of hardcoded numbers.
let settingsRAMGuidance = { min: 0, max: 0, recommended: null }
let settingsCurrentServer = null
let configLoaded = false
const INITIAL_RAM_MIN_GB = 0.5

// Sliders whose stored value bindMinMaxRam had to clamp for display, mapped
// to the value it showed. Done must not write that value back: the player
// never saw or chose it. Moving the slider changes the element's value, so
// the comparison in saveSettingsValues stops skipping it.
const settingsRAMAutoClamped = new Map()

/**
 * Format a RAM figure in GB for the UI: whole gigabytes without a decimal,
 * fractional ones with a single decimal (2, 2.5, 4).
 *
 * @param {number} gb The value in gigabytes.
 * @returns {string} The formatted value.
 */
function formatRAMGB(gb){
    return Number.isInteger(gb) ? String(gb) : gb.toFixed(1)
}

/**
 * Resolve the Java tab's RAM figures from the server's declared
 * minimum/recommended and this PC's spare-memory ceiling. The slider range
 * is [minimum, ceiling] and is never inverted: a 2 GB PC's ceiling can sit
 * below the server minimum. The recommendation is kept as declared, so the
 * warning can say the PC is too small instead of asking for a value the
 * slider cannot reach.
 *
 * @param {Object} ram {ceilingGB, minimumGB, recommendedGB}
 * @returns {{min: number, max: number, recommended: number|null}}
 */
function resolveRAMGuidance({ ceilingGB, minimumGB, recommendedGB }){
    const minimum = Number.isFinite(minimumGB) ? minimumGB : 0
    const ceiling = Number.isFinite(ceilingGB) ? ceilingGB : minimum
    const maximum = Math.max(minimum, ceiling)
    const recommended = Number.isFinite(recommendedGB) ? recommendedGB : null
    return { min: minimum, max: maximum, recommended }
}

/**
 * Fill the memory description from the same figures as the sliders and the
 * warning.
 */
function updateMemoryDescription(){
    const { min, max, recommended } = settingsRAMGuidance
    if(recommended != null){
        settingsMemoryDesc.textContent = Lang.query('ejs.settings.memoryDesc', {
            minimum: formatRAMGB(min),
            recommended: formatRAMGB(recommended)
        })
    } else {
        settingsMemoryDesc.textContent = Lang.query('ejs.settings.memoryDescNoRecommendation', {
            minimum: formatRAMGB(min),
            maximum: formatRAMGB(max)
        })
    }
}

/**
 * Warn when the maximum RAM is below what the server recommends. Too little
 * memory shows up as a crash shortly after joining (field report 2026-10-25).
 * When this PC cannot even reach the recommendation, say so instead of asking
 * for a value the slider does not offer.
 *
 * @param {number} maxGB The selected maximum RAM in GB.
 */
function updateRAMWarning(maxGB){
    const { max, recommended } = settingsRAMGuidance
    if(recommended == null){
        settingsRAMWarning.style.display = 'none'
    } else if(recommended > max){
        settingsRAMWarning.textContent = Lang.queryJS('settings.java.ramTooSmall', {
            recommended: formatRAMGB(recommended),
            max: formatRAMGB(max)
        })
        settingsRAMWarning.style.display = 'block'
    } else if(maxGB < recommended){
        settingsRAMWarning.textContent = Lang.queryJS('settings.java.ramBelowRecommended', { recommended: formatRAMGB(recommended) })
        settingsRAMWarning.style.display = 'block'
    } else {
        settingsRAMWarning.style.display = 'none'
    }
}

/**
 * Calculate common values for a ranged slider.
 *
 * @param {Element} v The range slider to calculate against.
 * @returns {Object} An object with meta values for the provided ranged slider.
 */
function calculateRangeSliderMeta(v){
    const val = {
        max: Number(v.getAttribute('max')),
        min: Number(v.getAttribute('min')),
        step: Number(v.getAttribute('step')),
    }
    // A tiny PC can end up with min == max; one tick keeps the slider math
    // finite instead of dividing by zero.
    val.ticks = Math.max(1, (val.max-val.min)/val.step)
    val.inc = 100/val.ticks
    return val
}

/**
 * Binds functionality to the ranged sliders. They're more than
 * just divs now :').
 */
function bindRangeSlider(){
    Array.from(document.getElementsByClassName('rangeSlider')).map((v) => {

        // Reference the track (thumb).
        const track = v.getElementsByClassName('rangeSliderTrack')[0]

        // Set the initial slider value.
        const value = v.getAttribute('value')
        const sliderMeta = calculateRangeSliderMeta(v)

        updateRangedSlider(v, value, ((value-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)

        // Keyboard control: the slider is focusable (role=slider,
        // tabindex=0), so Arrow/Home/End go through the same update path as
        // a mouse drag and keep the change handlers, warning and clamping.
        v.onkeydown = (e) => {
            const meta = calculateRangeSliderMeta(v)
            const current = Number(v.getAttribute('value'))
            let next
            switch(e.key){
                case 'ArrowRight':
                case 'ArrowUp':
                    next = current + meta.step
                    break
                case 'ArrowLeft':
                case 'ArrowDown':
                    next = current - meta.step
                    break
                case 'Home':
                    next = meta.min
                    break
                case 'End':
                    next = meta.max
                    break
                default:
                    return
            }
            e.preventDefault()
            if(!Number.isFinite(next) || !(meta.step > 0)){
                return
            }
            next = Math.min(meta.max, Math.max(meta.min, next))
            updateRangedSlider(v, next, ((next-meta.min)/meta.step)*meta.inc)
        }

        // The magic happens when we click on the track.
        track.onmousedown = (e) => {

            // Stop moving the track on mouse up.
            document.onmouseup = (e) => {
                document.onmousemove = null
                document.onmouseup = null
            }

            // Move slider according to the mouse position.
            document.onmousemove = (e) => {

                // Distance from the beginning of the bar in pixels.
                const diff = e.pageX - v.offsetLeft - track.offsetWidth/2

                // Don't move the track off the bar.
                if(diff >= 0 && diff <= v.offsetWidth-track.offsetWidth/2){

                    // Convert the difference to a percentage.
                    const perc = (diff/v.offsetWidth)*100
                    // Calculate the percentage of the closest notch.
                    const notch = Number(perc/sliderMeta.inc).toFixed(0)*sliderMeta.inc

                    // If we're close to that notch, stick to it.
                    if(Math.abs(perc-notch) < sliderMeta.inc/2){
                        updateRangedSlider(v, sliderMeta.min+(sliderMeta.step*(notch/sliderMeta.inc)), notch)
                    }
                }
            }
        }
    })
}

/**
 * Update a ranged slider's value and position.
 *
 * @param {Element} element The ranged slider to update.
 * @param {string | number} value The new value for the ranged slider.
 * @param {number} notch The notch that the slider should now be at.
 */
function updateRangedSlider(element, value, notch){
    const oldVal = element.getAttribute('value')
    const bar = element.getElementsByClassName('rangeSliderBar')[0]
    const track = element.getElementsByClassName('rangeSliderTrack')[0]
    const sliderMeta = calculateRangeSliderMeta(element)

    // Keep the value on the slider even if a drag overshoots its ends.
    const numeric = Number(value)
    if(Number.isFinite(numeric)){
        const clamped = Math.min(sliderMeta.max, Math.max(sliderMeta.min, numeric))
        if(clamped !== numeric){
            value = clamped
            notch = ((clamped-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc
        }
    }

    element.setAttribute('value', value)

    // Keep the ARIA state on the slider in sync with the value it stores, so
    // a screen reader announces the same number a mouse drag would produce.
    if(Number.isFinite(numeric)){
        element.setAttribute('aria-valuemin', sliderMeta.min)
        element.setAttribute('aria-valuemax', sliderMeta.max)
        element.setAttribute('aria-valuenow', value)
    }

    if(notch < 0){
        notch = 0
    } else if(notch > 100) {
        notch = 100
    }

    const event = new MouseEvent('change', {
        target: element,
        type: 'change',
        bubbles: false,
        cancelable: true
    })

    let cancelled = !element.dispatchEvent(event)

    if(!cancelled){
        track.style.left = notch + '%'
        bar.style.width = notch + '%'
    } else {
        element.setAttribute('value', oldVal)
        if(oldVal != null){
            element.setAttribute('aria-valuenow', oldVal)
        } else {
            element.removeAttribute('aria-valuenow')
        }
    }
}

/**
 * Display the total and available RAM.
 */
async function populateMemoryStatus(){
    const snapshot = await Imperium.configRefresh()
    const mem = snapshot?.snapshot?.mem
    if(mem != null){
        settingsMemoryTotal.textContent = Number((mem.total-1073741824)/1073741824).toFixed(1) + 'G'
        settingsMemoryAvail.textContent = Number(mem.free/1073741824).toFixed(1) + 'G'
    }
}

/**
 * Validate the provided executable path and display the data on
 * the UI.
 *
 * @param {string} execPath The executable path to populate against.
 */
async function populateJavaExecDetails(execPath){
    const res = await Imperium.javaValidate(execPath)
    const details = res.details

    if(details != null) {
        settingsJavaExecDetails.textContent = Lang.queryJS('settings.java.selectedJava', { version: details.semverStr, vendor: details.vendor })
    } else {
        settingsJavaExecDetails.textContent = Lang.queryJS('settings.java.invalidSelection')
    }
}

function populateJavaReqDesc(server) {
    settingsJavaReqDesc.textContent = Lang.queryJS('settings.java.requiresJava', { major: server.effectiveJavaOptions.suggestedMajor })
}

function populateJvmOptsLink(server) {
    const major = server.effectiveJavaOptions.suggestedMajor
    settingsJvmOptsLink.textContent = Lang.queryJS('settings.java.availableOptions', { major: major })
    let optsUrl
    if(major >= 12) {
        optsUrl = `https://docs.oracle.com/en/java/javase/${major}/docs/specs/man/java.html#extra-options-for-java`
    }
    else if(major >= 11) {
        optsUrl = 'https://docs.oracle.com/en/java/javase/11/tools/java.html#GUID-3B1CE181-CD30-4178-9602-230B800D4FAE'
    }
    else if(major >= 9) {
        optsUrl = `https://docs.oracle.com/javase/${major}/tools/java.htm`
    }
    else {
        optsUrl = `https://docs.oracle.com/javase/${major}/docs/technotes/tools/${Imperium.env.platform === 'win32' ? 'windows' : 'unix'}/java.html`
    }
    // The major version comes from the distribution index; only a URL
    // that survives the link policy is exposed on the element.
    if(NewsSanitize.isAllowedLink(optsUrl)){
        settingsJvmOptsLink.href = optsUrl
    } else {
        settingsJvmOptsLink.removeAttribute('href')
    }
}

function bindMinMaxRam(server) {
    settingsCurrentServer = server
    const ram = server.rawServer.javaOptions?.ram
    const recommendedMB = ram?.recommended

    settingsRAMGuidance = resolveRAMGuidance({
        ceilingGB: ConfigManager.getAbsoluteMaxRAM(ram),
        minimumGB: ConfigManager.getAbsoluteMinRAM(ram),
        recommendedGB: typeof recommendedMB === 'number' ? recommendedMB / 1024 : null
    })

    // The server minimum is a floor for -Xmx, not for the initial -Xms.
    // Keep both stored selections inside their respective display ranges;
    // an untouched display clamp is never written back to the config.
    const initialMinimum = Math.min(INITIAL_RAM_MIN_GB, settingsRAMGuidance.max)
    for(const slider of [settingsMaxRAMRange, settingsMinRAMRange]){
        const minimum = slider === settingsMinRAMRange ? initialMinimum : settingsRAMGuidance.min
        slider.setAttribute('min', minimum)
        slider.setAttribute('max', settingsRAMGuidance.max)
        const stored = Number(slider.getAttribute('value'))
        const clamped = Number.isFinite(stored)
            ? Math.min(settingsRAMGuidance.max, Math.max(minimum, stored))
            : minimum
        slider.setAttribute('value', clamped)
        if(clamped !== stored){
            settingsRAMAutoClamped.set(slider, clamped)
        } else {
            settingsRAMAutoClamped.delete(slider)
        }
    }

    updateMemoryDescription()
}

/**
 * Resolve the HardwareTuning module from whatever environment exposes it.
 *
 * @returns {Object|null} The module, or null when unavailable.
 */
function getHardwareTuning(){
    if(typeof HardwareTuning !== 'undefined' && HardwareTuning != null){
        return HardwareTuning
    }
    if(typeof window !== 'undefined' && window.HardwareTuning != null){
        return window.HardwareTuning
    }
    if(typeof globalThis !== 'undefined' && globalThis.HardwareTuning != null){
        return globalThis.HardwareTuning
    }
    return null
}

/**
 * Apply the hardware-aware recommended RAM and JVM options to the Java tab.
 *
 * Updates the sliders, labels and JVM options field exactly like a manual
 * edit, recomputes the RAM warning, and persists through the ConfigManager
 * setters. Custom JVM options are never replaced without confirmation.
 *
 * @param {Object} [server] The server to tune for; defaults to the last
 *     server bound to the Java tab.
 * @returns {boolean} Whether the recommendation was applied.
 */
function useRecommended(server){
    server = server || settingsCurrentServer
    const HT = getHardwareTuning()
    if(HT == null || server == null){
        return false
    }
    const ram = server.rawServer?.javaOptions?.ram || {}
    const recommendedMB = typeof ram.recommended === 'number' ? ram.recommended : null
    const minimumMB = typeof ram.minimum === 'number' ? ram.minimum : null

    const totalBytes = (typeof Imperium !== 'undefined' && Imperium?.env?.mem?.total != null)
        ? Imperium.env.mem.total
        : (typeof SETTINGS_TOTAL_MEM !== 'undefined' ? SETTINGS_TOTAL_MEM : 0)
    const freeBytes = (typeof Imperium !== 'undefined' && Imperium?.env?.mem?.free != null)
        ? Imperium.env.mem.free : null
    const totalMB = totalBytes ? Math.floor(Number(totalBytes) / (1024 * 1024)) : 0
    const freeMB = freeBytes ? Math.floor(Number(freeBytes) / (1024 * 1024)) : null

    const cpuCount = (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number')
        ? navigator.hardwareConcurrency : 0
    const major = server.effectiveJavaOptions?.suggestedMajor
        ?? server.rawServer?.javaOptions?.suggestedMajor
        ?? 17

    const heapMB = HT.resolveDefaultRAMMB({
        recommendedMB,
        minimumMB,
        totalMB,
        freeMB
    })
    const heapGB = heapMB / 1024
    const opts = HT.jvmOptionsFor(heapMB, { totalMB, cpuCount, major })

    // Confirmation before replacing custom JVM options.
    const jvmInput = document.getElementById('settingsJVMOptsVal')
    const currentOpts = jvmInput != null ? String(jvmInput.value || '').trim() : ''
    if(currentOpts.length > 0){
        const msg = 'Replace current JVM options with: ' + opts.join(' ') + '?'
        let confirmed = true
        if(typeof confirm === 'function'){
            confirmed = confirm(msg)
        } else if(typeof window !== 'undefined' && typeof window.confirm === 'function'){
            confirmed = window.confirm(msg)
        }
        if(!confirmed){
            return false
        }
    }

    // Update sliders.
    const maxSlider = settingsMaxRAMRange
    const minSlider = settingsMinRAMRange
    const maxRangeMin = Number(maxSlider.getAttribute('min'))
    const maxRangeMax = Number(maxSlider.getAttribute('max'))
    const clampedHeap = Math.min(maxRangeMax, Math.max(maxRangeMin, heapGB))
    maxSlider.setAttribute('value', clampedHeap)
    settingsMaxRAMLabel.textContent = (Number.isInteger(clampedHeap) ? String(clampedHeap) : clampedHeap.toFixed(1)) + 'G'

    // Min slider: modern Java keeps a 512M floor; Java 8 mirrors the heap.
    let minVal = (major <= 8) ? clampedHeap : Math.min(INITIAL_RAM_MIN_GB, clampedHeap)
    const minRangeMin = Number(minSlider.getAttribute('min'))
    const minRangeMax = Number(minSlider.getAttribute('max'))
    minVal = Math.min(minRangeMax, Math.max(minRangeMin, minVal))
    minSlider.setAttribute('value', minVal)
    settingsMinRAMLabel.textContent = (Number.isInteger(minVal) ? String(minVal) : minVal.toFixed(1)) + 'G'

    // JVM options field.
    if(jvmInput != null){
        jvmInput.value = opts.join(' ')
    }

    // Persist through ConfigManager setters.
    let serverId = null
    if(typeof ConfigManager.getSelectedServer === 'function'){
        serverId = ConfigManager.getSelectedServer()
    }
    if(serverId == null && server != null){
        serverId = server.id || server.rawServer?.id || 'Romanica'
    }
    if(serverId == null){
        serverId = 'Romanica'
    }
    if(typeof ConfigManager.load === 'function' && (configLoaded !== true)){
        try { ConfigManager.load(); configLoaded = true } catch(_e){ /* ignore */ }
    }
    if(serverId != null){
        if(typeof ConfigManager.ensureJavaConfig === 'function'){
            try { ConfigManager.ensureJavaConfig(serverId, server.effectiveJavaOptions || { suggestedMajor: major }, ram) } catch(_e){ /* ignore */ }
        }
        const minRamStr = (minVal % 1 > 0) ? (minVal * 1024 + 'M') : (minVal + 'G')
        const maxRamStr = (clampedHeap % 1 > 0) ? (clampedHeap * 1024 + 'M') : (clampedHeap + 'G')
        if(typeof ConfigManager.setMinRAM === 'function') ConfigManager.setMinRAM(serverId, minRamStr)
        if(typeof ConfigManager.setMaxRAM === 'function') ConfigManager.setMaxRAM(serverId, maxRamStr)
        if(typeof ConfigManager.setJVMOptions === 'function') ConfigManager.setJVMOptions(serverId, opts)
    }

    // Recompute RAM warning.
    if(typeof updateRAMWarning === 'function'){
        updateRAMWarning(clampedHeap)
    }

    return true
}

// Aliases for the recommended control.
const useRecommendedSettings = useRecommended
const applyRecommended = useRecommended
const applyRecommendedSettings = useRecommended
const resetToRecommended = useRecommended
const useRecommendedJavaSettings = useRecommended
const applyRecommendedJavaSettings = useRecommended
const resetToRecommendedSettings = useRecommended

/**
 * Prepare the Java tab for display.
 */
async function prepareJavaTab(){
    const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    bindMinMaxRam(server)
    bindRangeSlider(server)
    updateRAMWarning(Number(settingsMaxRAMRange.getAttribute('value')))
    populateMemoryStatus()
    populateJavaReqDesc(server)
    populateJvmOptsLink(server)
    bindRecommendedButtons()
}

/**
 * About Tab
 */

const settingsTabAbout             = document.getElementById('settingsTabAbout')
const settingsAboutChangelogTitle  = settingsTabAbout.getElementsByClassName('settingsChangelogTitle')[0]
const settingsAboutChangelogText   = settingsTabAbout.getElementsByClassName('settingsChangelogText')[0]
const settingsAboutChangelogButton = settingsTabAbout.getElementsByClassName('settingsChangelogButton')[0]

// Bind the devtools toggle button.
document.getElementById('settingsAboutDevToolsButton').onclick = (e) => {
    Imperium.toggleDevTools()
}

/**
 * Return whether or not the provided version is a prerelease.
 *
 * @param {string} version The semver version to test.
 * @returns {boolean} True if the version is a prerelease, otherwise false.
 */
function isPrerelease(version){
    return isPrereleaseVersion(version)
}

/**
 * Utility method to display version information on the
 * About and Update settings tabs.
 *
 * @param {string} version The semver version to display.
 * @param {Element} valueElement The value element.
 * @param {Element} titleElement The title element.
 * @param {Element} checkElement The check mark element.
 */
function populateVersionInformation(version, valueElement, titleElement, checkElement){
    valueElement.textContent = version
    if(isPrerelease(version)){
        titleElement.textContent = Lang.queryJS('settings.about.preReleaseTitle')
        titleElement.style.color = '#ff886d'
        checkElement.style.background = '#ff886d'
    } else {
        titleElement.textContent = Lang.queryJS('settings.about.stableReleaseTitle')
        titleElement.style.color = null
        checkElement.style.background = null
    }
}

/**
 * Retrieve the version information and display it on the UI.
 */
function populateAboutVersionInformation(){
    populateVersionInformation(Imperium.appVersion(), document.getElementById('settingsAboutCurrentVersionValue'), document.getElementById('settingsAboutCurrentVersionTitle'), document.getElementById('settingsAboutCurrentVersionCheck'))
}

/**
 * Fetches the GitHub atom release feed and parses it for the release notes
 * of the current version. This value is displayed on the UI.
 */
function populateReleaseNotes(){
    $.ajax({
        url: 'https://github.com/Romanica-MC/RomanicaLauncher/releases.atom',
        success: (data) => {
            const version = 'v' + Imperium.appVersion()
            const entries = $(data).find('entry')

            for(let i=0; i<entries.length; i++){
                const entry = $(entries[i])
                let id = entry.find('id').text()
                id = id.substring(id.lastIndexOf('/')+1)

                if(id === version){
                    settingsAboutChangelogTitle.textContent = entry.find('title').text()
                    NewsSanitize.setSanitizedHtml(settingsAboutChangelogText, entry.find('content').text())
                    const releaseUrl = entry.find('link').attr('href')
                    if(NewsSanitize.isAllowedLink(releaseUrl)){
                        settingsAboutChangelogButton.href = releaseUrl
                    }
                }
            }

        },
        timeout: 2500
    }).catch(err => {
        settingsAboutChangelogText.textContent = Lang.queryJS('settings.about.releaseNotesFailed')
    })
}

/**
 * Prepare account tab for display.
 */
function prepareAboutTab(){
    populateAboutVersionInformation()
    populateReleaseNotes()
}

/**
 * Update Tab
 */

const settingsTabUpdate            = document.getElementById('settingsTabUpdate')
const settingsUpdateTitle          = document.getElementById('settingsUpdateTitle')
const settingsUpdateVersionCheck   = document.getElementById('settingsUpdateVersionCheck')
const settingsUpdateVersionTitle   = document.getElementById('settingsUpdateVersionTitle')
const settingsUpdateVersionValue   = document.getElementById('settingsUpdateVersionValue')
const settingsUpdateCurrentText    = document.getElementById('settingsUpdateCurrentText')
const settingsUpdateChangelogTitle = settingsTabUpdate.getElementsByClassName('settingsChangelogTitle')[0]
const settingsUpdateChangelogText  = settingsTabUpdate.getElementsByClassName('settingsChangelogText')[0]
const settingsUpdateChangelogCont  = settingsTabUpdate.getElementsByClassName('settingsChangelogContainer')[0]
const settingsUpdateActionButton   = document.getElementById('settingsUpdateActionButton')

/**
 * Update the properties of the update action button.
 *
 * @param {string} text The new button text.
 * @param {boolean} disabled Optional. Disable or enable the button
 * @param {function} handler Optional. New button event handler.
 */
function settingsUpdateButtonStatus(text, disabled = false, handler = null){
    settingsUpdateActionButton.innerHTML = text
    settingsUpdateActionButton.disabled = disabled
    if(handler != null){
        settingsUpdateActionButton.onclick = handler
    }
}

// Single source of truth for the update tab. Every state transition
// rewrites the whole tab (title, version block, release notes, action
// button) so nothing from a previous state can linger (issue #235).
const updateTabState = {
    status: 'up-to-date',
    data: null
}

/**
 * Write the whole update tab from the current updateTabState.
 */
function renderUpdateTab(){
    if(updateTabState.status === 'available' || updateTabState.status === 'downloaded'){
        const data = updateTabState.data
        if(data != null){
            settingsUpdateTitle.textContent = isPrerelease(data.version) ? Lang.queryJS('settings.updates.newPreReleaseTitle') : Lang.queryJS('settings.updates.newReleaseTitle')
            settingsUpdateChangelogCont.style.display = null
            settingsUpdateChangelogTitle.textContent = data.releaseName
            NewsSanitize.setSanitizedHtml(settingsUpdateChangelogText, data.releaseNotes)
            populateVersionInformation(data.version, settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)
            // Version-check line: current launcher against the available release.
            settingsUpdateCurrentText.textContent = Lang.queryJS('settings.updates.updateAvailableLine', {
                current: Imperium.appVersion(),
                available: data.version
            })

            if(updateTabState.status === 'downloaded'){
                settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.installNowButton'), false, () => {
                    if(!isDev){
                        Imperium.autoUpdateAction('installUpdateNow')
                    }
                })
            } else if(Imperium.env.platform === 'darwin'){
                settingsUpdateButtonStatus(Lang.queryJS('settings.updates.downloadButton'), false, () => {
                    Imperium.openExternal(data.darwindownload)
                        .catch(err => msftLoginLogger.error('Unable to open download page.', err))
                })
            } else {
                settingsUpdateButtonStatus(Lang.queryJS('settings.updates.downloadingButton'), true)
            }
            return
        }
    }

    // Up-to-date and failed states show the running version only: release
    // notes from an earlier "update available" must not linger.
    settingsUpdateChangelogCont.style.display = 'none'
    settingsUpdateChangelogTitle.textContent = ''
    settingsUpdateChangelogText.textContent = ''
    populateVersionInformation(Imperium.appVersion(), settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)

    if(updateTabState.status === 'failed'){
        settingsUpdateTitle.textContent = Lang.queryJS('uicore.autoUpdate.checkFailedTitle')
        settingsUpdateCurrentText.textContent = Lang.queryJS('uicore.autoUpdate.checkFailedLine')
        settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.checkForUpdatesButton'), false, () => {
            if(!isDev){
                settingsUpdateButtonStatus(Lang.queryJS('uicore.autoUpdate.checkingForUpdateButton'), true)
                Imperium.autoUpdateAction('checkForUpdate')
            }
        })
    } else {
        settingsUpdateTitle.textContent = Lang.queryJS('settings.updates.latestVersionTitle')
        settingsUpdateCurrentText.textContent = Lang.queryJS('settings.updates.upToDateLine', {
            current: Imperium.appVersion()
        })
        settingsUpdateButtonStatus(Lang.queryJS('settings.updates.checkForUpdatesButton'), false, () => {
            if(!isDev){
                Imperium.autoUpdateAction('checkForUpdate')
                settingsUpdateButtonStatus(Lang.queryJS('settings.updates.checkingForUpdatesButton'), true)
            }
        })
    }
}

/**
 * Populate the update tab with relevant information.
 *
 * @param {Object} data The update data, or null when no update is available.
 */
function populateSettingsUpdateInformation(data){
    updateTabState.status = data != null ? 'available' : 'up-to-date'
    updateTabState.data = data ?? null
    renderUpdateTab()
}

/**
 * Show the failed-update-check state on the update tab.
 */
function populateSettingsUpdateError(){
    updateTabState.status = 'failed'
    updateTabState.data = null
    renderUpdateTab()
}

/**
 * Show the update-ready (downloaded, waiting to install) state on the tab.
 *
 * @param {Object} data The update data.
 */
function populateSettingsUpdateReady(data){
    updateTabState.status = 'downloaded'
    updateTabState.data = data ?? null
    renderUpdateTab()
}

/**
 * Prepare update tab for display. Re-derives the tab from the current
 * state so reopening Settings never shows a stale write.
 */
function prepareUpdateTab(){
    renderUpdateTab()
}

/**
 * Settings preparation functions.
 */

/**
 * Explain the High-detail toggle's state. The toggle always stays visible
 * (owner decision 2026-12-13, reversing #48/#58): when the selected server
 * ships nothing it can enable (no feature mods and no EFFECTS pack) the
 * note says so. The stored preference is left untouched: the launch path
 * ignores it while there is nothing to enable, and it applies again if the
 * pack returns.
 */
async function updateHighDetailState(){
    const note = document.getElementById('settingsHighDetailUnavailable')
    if(note == null){
        return
    }
    let available = false
    try {
        const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
        available = serv != null && serv.highDetailAvailable === true
    } catch(_err){
        // No distribution: nothing can be enabled.
    }
    note.style.display = available ? 'none' : ''
}

/**
  * Prepare the entire settings UI.
  *
  * @param {boolean} first Whether or not it is the first load.
  */
async function prepareSettings(first = false) {
    if(first){
        setupSettingsTabs()
        setupSafeModeButton()
        initSettingsValidators()
    } else {
        await prepareModsTab()
    }
    prepareUpdateTab()
    await updateHighDetailState()
    await initSettingsValues()
    prepareAccountsTab()
    await prepareJavaTab()
    prepareAboutTab()
}

// Prepare the settings UI on startup.
//prepareSettings(true)


// Wire any "Use recommended" controls in the Java tab.
const RECOMMENDED_BUTTON_IDS = [
    'settingsUseRecommendedButton',
    'settingsRecommendedButton',
    'settingsJavaRecommendedButton',
    'settingsResetToRecommendedButton',
    'settingsUseRecommended'
]
function bindRecommendedButtons(){
    for(const id of RECOMMENDED_BUTTON_IDS){
        const btn = document.getElementById(id)
        if(btn != null){
            btn.onclick = () => useRecommended()
        }
    }
}
bindRecommendedButtons()
