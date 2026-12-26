/**
 * crashui.js — renderer half of the crash screen.
 *
 * The main process detects game crashes (crashscreen.js), builds the
 * summary and the clipboard report, and forwards a plain payload. This
 * script owns the overlay DOM: every value from the game log is attached
 * as text, and the clipboard / open-folder actions go through the
 * validated bridge.
 */
const loggerCrashUi = LoggerUtil.getLogger('CrashScreen')

Imperium.onCrashReport((payload) => {
    try {
        showCrashOverlay(payload)
    } catch(err){
        loggerCrashUi.error('Failed to display crash overlay.', err)
    }
})

/**
 * Copy text through the bridge and update the button label only once the
 * write has actually completed. The bridge promise can reject (clipboard
 * unavailable or locked) or resolve with {ok: false}, so the label may
 * never claim success before that: a failed write shows the failure label
 * instead, and the rejection is always handled.
 *
 * @param {Object} button The button that triggered the copy.
 * @param {string} text Text to write to the clipboard.
 * @param {string} successKey Lang key for the success label.
 * @param {string} restoreKey Lang key for the button's normal label.
 */
async function copyToClipboard(button, text, successKey, restoreKey){
    let failed = false
    try {
        const res = await Imperium.clipboardWriteText(text)
        if(res != null && res.ok === false){
            failed = true
            loggerCrashUi.warn('Copying to the clipboard failed.', res.error)
        } else {
            button.textContent = Lang.queryJS(successKey)
        }
    } catch(err){
        failed = true
        loggerCrashUi.warn('Copying to the clipboard failed.', err)
    }
    if(failed){
        button.textContent = Lang.queryJS('landing.crash.copyFailed')
    }
    setTimeout(() => {
        button.textContent = Lang.queryJS(restoreKey)
    }, 2000)
}

/**
 * Populate and show the crash overlay.
 *
 * @param {Object} payload {summary, modLine, reportText, gameDir, upload}
 */
function showCrashOverlay(payload){
    document.getElementById('crashTitle').textContent = Lang.queryJS('landing.crash.title')
    document.getElementById('crashCause').textContent = payload.summary

    const modLine = document.getElementById('crashMod')
    if(payload.modLine != null){
        modLine.hidden = false
        modLine.textContent = payload.modLine
    } else {
        modLine.hidden = true
    }

    const copyButton = document.getElementById('crashCopyReport')
    copyButton.textContent = Lang.queryJS('landing.crash.copyReport')
    copyButton.onclick = () => copyToClipboard(copyButton, payload.reportText,
        'landing.crash.copied', 'landing.crash.copyReport')

    // Last log lines, shown in the dialog and copied by Copy Logs. Text
    // only: log content is never interpreted as HTML.
    const dialogLogTail = payload.dialogLogTail != null ? payload.dialogLogTail : ''
    document.getElementById('crashLogTail').textContent = dialogLogTail

    const copyLogsButton = document.getElementById('crashCopyLogs')
    copyLogsButton.textContent = Lang.queryJS('landing.crash.copyLogs')
    copyLogsButton.onclick = () => copyToClipboard(copyLogsButton, dialogLogTail,
        'landing.crash.copied', 'landing.crash.copyLogs')
    setupSafeMode(payload)

    setupSendReport(payload.upload)

    document.getElementById('crashOpenLogs').textContent = Lang.queryJS('landing.crash.openLogs')
    document.getElementById('crashOpenLogs').onclick = async () => {
        // The logs folder when it exists, the game directory otherwise;
        // both are resolved main-side.
        const res = await Imperium.openPath(payload.logsDir != null ? payload.logsDir : payload.gameDir)
        if(!res.ok){
            loggerCrashUi.error('Failed to open the game folder.', res.error)
        }
    }

    const openReportButton = document.getElementById('crashOpenReport')
    openReportButton.textContent = Lang.queryJS('landing.crash.openCrashReport')
    // Many crashes (early Java/lwjgl failures) write no report file, and
    // the crash-reports folder may not even exist yet — offering the
    // button then would do nothing useful (issue #42).
    const hasCrashReport = payload.crashReportPath != null
    openReportButton.hidden = !hasCrashReport
    openReportButton.disabled = !hasCrashReport
    openReportButton.onclick = async () => {
        if(payload.crashReportPath == null){
            return
        }
        // The crash-reports folder itself, resolved main-side; the newest
        // crash-*.txt in it is the report for this crash.
        const res = await Imperium.openPath(payload.crashReportsDir)
        if(!res.ok){
            loggerCrashUi.error('Failed to open the crash reports folder.', res.error)
        }
    }

    document.getElementById('crashClose').textContent = Lang.queryJS('landing.crash.close')
    document.getElementById('crashClose').onclick = () => {
        toggleOverlay(false)
    }

    if(typeof toggleLaunchArea === 'function'){
        toggleLaunchArea(false)
    }
    toggleOverlay(true, true, 'crashReportContent')
}

/**
 * Reflect a Safe Mode result on the Settings page, which shares this
 * window. The main process applied the preset to its own config copy,
 * but the renderer mirror and the checkboxes still hold the old values:
 * without this, the next Settings Save writes the old values back and
 * undoes Safe Mode. Mirrors what the Settings Safe Mode button does
 * with its own result (keys in `applied`, or both preset keys for a
 * plain { ok: true } with no key list).
 *
 * @param {Object} res The applySafeMode() result.
 */
function syncSettingsSafeMode(res){
    const applied = res != null && Array.isArray(res.applied) ? res.applied : []
    const preset = [
        ['HighDetailTextures', 'highDetailTextures'],
        ['AutoConnect', 'autoConnect']
    ]
    for(const [cVal, key] of preset){
        const wasApplied = applied.length > 0 ? applied.includes(key) : res != null && res.ok === true
        if(!wasApplied){
            continue
        }
        if(typeof ConfigManager !== 'undefined'){
            const setter = cVal === 'HighDetailTextures' ? ConfigManager.setHighDetailTextures : ConfigManager.setAutoConnect
            if(typeof setter === 'function'){
                setter.call(ConfigManager, false)
            }
        }
        const box = typeof document.querySelector === 'function'
            ? document.querySelector(`#settingsContainer [cValue="${cVal}"]`)
            : null
        if(box != null){
            box.checked = false
        }
    }
}

/**
 * Wire the safe-mode offer (plan W2). Shown only when the main process
 * decided this exit qualifies (payload.offerSafeMode), and not while Safe
 * Mode is already on (payload.safeModeActive): a second apply would toggle
 * it back off, which is the opposite of what the crash overlay is for.
 * Applying the preset runs main-side through the bridge and persists via
 * the existing settings setters, so the player can undo it in Settings.
 *
 * @param {Object} payload The crash payload from the main process.
 */
function setupSafeMode(payload){
    const safeModeButton = document.getElementById('crashSafeMode')
    const visible = payload.offerSafeMode === true && payload.safeModeActive !== true
    safeModeButton.hidden = !visible
    if(!visible){
        return
    }
    const offerLabel = Lang.queryJS('landing.crash.safeMode')
    safeModeButton.disabled = false
    safeModeButton.textContent = offerLabel
    safeModeButton.onclick = () => {
        safeModeButton.disabled = true
        Imperium.applySafeMode().then((res) => {
            if(res != null && res.partial){
                loggerCrashUi.warn('Safe mode was only partly applied.', res.applied)
                syncSettingsSafeMode(res)
                safeModeButton.textContent = Lang.queryJS('landing.crash.safeModePartial')
            } else if(res != null && res.ok){
                syncSettingsSafeMode(res)
                safeModeButton.textContent = Lang.queryJS('landing.crash.safeModeApplied')
                // Settings shares this window: keep its button in step with
                // the preset the overlay just applied.
                if(typeof SafeModeState !== 'undefined'){
                    SafeModeState.active = true
                    if(typeof SafeModeState.onChange === 'function'){
                        SafeModeState.onChange(true, 'safeModeApplied')
                    }
                }
            } else {
                loggerCrashUi.warn('Applying safe mode failed.', res != null ? res.error : res)
                safeModeButton.disabled = false
                safeModeButton.textContent = offerLabel
            }
        }).catch((err) => {
            loggerCrashUi.error('Applying safe mode threw.', err)
            safeModeButton.disabled = false
            safeModeButton.textContent = offerLabel
        })
    }
}

/**
 * Wire the Send Report action. The POST itself happens in the main
 * process (the renderer is sandboxed); this only passes the parsed
 * fields through the bridge and renders the result. The overlay's Close
 * button stays independent of this flow, so a slow or failed upload can
 * never trap the player.
 *
 * @param {Object} upload The already-parsed endpoint fields
 * {cause, mod, mcVersion, clientVersion, logTail, crashReport}.
 */
function setupSendReport(upload){
    const sendButton = document.getElementById('crashSendReport')
    const sendStatus = document.getElementById('crashSendStatus')
    const copyLinkButton = document.getElementById('crashCopyLink')
    const sendLabel = Lang.queryJS('landing.crash.sendReport')

    sendStatus.hidden = true
    sendStatus.textContent = ''
    copyLinkButton.hidden = true
    copyLinkButton.textContent = Lang.queryJS('landing.crash.copyLink')
    copyLinkButton.onclick = () => copyToClipboard(copyLinkButton, sendStatus.textContent,
        'landing.crash.linkCopied', 'landing.crash.copyLink')

    sendButton.hidden = false
    sendButton.disabled = false
    sendButton.textContent = sendLabel
    sendButton.onclick = () => {
        sendButton.disabled = true
        sendButton.textContent = Lang.queryJS('landing.crash.sending')
        sendStatus.hidden = true
        sendStatus.textContent = ''

        Imperium.crashReportUpload(upload).then((res) => {
            if(res != null && res.ok){
                // Plain text (the staff view path), selectable so it can
                // also be copied by hand.
                sendStatus.textContent = res.url
                sendStatus.hidden = false
                sendButton.hidden = true
                copyLinkButton.hidden = false
            } else {
                loggerCrashUi.warn('Crash report upload failed.', res != null ? res.error : res)
                sendStatus.textContent = Lang.queryJS('landing.crash.sendFailed')
                sendStatus.hidden = false
                // Keep the button available for a retry.
                sendButton.disabled = false
                sendButton.textContent = sendLabel
            }
        }).catch((err) => {
            loggerCrashUi.error('Crash report upload threw.', err)
            sendStatus.textContent = Lang.queryJS('landing.crash.sendFailed')
            sendStatus.hidden = false
            sendButton.disabled = false
            sendButton.textContent = sendLabel
        })
    }
}
