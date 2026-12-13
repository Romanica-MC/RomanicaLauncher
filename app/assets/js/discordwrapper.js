// Work in progress
const { LoggerUtil } = require('helios-core')

const logger = LoggerUtil.getLogger('DiscordWrapper')

const { Client } = require('discord-rpc-patch')

const Lang = require('./langloader')

let client
let activity

function safeSetActivity(){
    if(!client || !activity){
        return
    }
    try {
        const pending = client.setActivity(activity)
        if(pending != null && typeof pending.catch === 'function'){
            pending.catch(err => logger.info('Discord Rich Presence activity update failed: ' + (err?.message ?? err)))
        }
    } catch(err){
        logger.info('Discord Rich Presence activity update failed: ' + (err?.message ?? err))
    }
}

exports.initRPC = function(genSettings, servSettings, initialDetails = Lang.queryJS('discord.waiting')){
    client = new Client({ transport: 'ipc' })

    activity = {
        details: initialDetails,
        state: Lang.queryJS('discord.state', {shortId: servSettings.shortId}),
        largeImageKey: servSettings.largeImageKey,
        largeImageText: servSettings.largeImageText,
        smallImageKey: genSettings.smallImageKey,
        smallImageText: genSettings.smallImageText,
        startTimestamp: new Date().getTime(),
        instance: false
    }

    client.on('ready', () => {
        logger.info('Discord RPC Connected')
        safeSetActivity()
    })

    client.login({clientId: genSettings.clientId}).catch(error => {
        const message = String(error?.message ?? error)
        if(message.includes('ENOENT')) {
            logger.info('Unable to initialize Discord Rich Presence, no client detected.')
        } else {
            logger.info('Unable to initialize Discord Rich Presence: ' + message)
        }
    })
}

exports.updateDetails = function(details){
    if(!client || !activity){
        return
    }
    activity.details = details
    safeSetActivity()
}

exports.shutdownRPC = function(){
    if(!client) return
    try {
        const pending = client.clearActivity()
        if(pending != null && typeof pending.catch === 'function'){
            pending.catch(() => {})
        }
    } catch(_err){ /* shutting down anyway */ }
    client.destroy()
    client = null
    activity = null
}