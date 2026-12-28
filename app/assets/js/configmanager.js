const fs   = require('fs-extra')
const { LoggerUtil } = require('helios-core')
const os   = require('os')
const path = require('path')

// Loaded in the main process; the electron app object provides the same
// userData path @electron/remote used to expose to the renderer.
const electron = require('electron')
const { app } = electron

const logger = LoggerUtil.getLogger('ConfigManager')

const sysRoot = process.env.APPDATA || (process.platform == 'darwin' ? process.env.HOME + '/Library/Application Support' : process.env.HOME)

// Kept from before the Romanica rename (as is package.json "name", which
// electron-builder and the updater key on): moving either strands every
// player's installed game files and settings.
const dataPath = path.join(sysRoot, '.imperiumlauncher')

const launcherDir = app.getPath('userData')

/**
 * Retrieve the absolute path of the launcher directory.
 * 
 * @returns {string} The absolute path of the launcher directory.
 */
exports.getLauncherDirectory = function(){
    return launcherDir
}

/**
 * Get the launcher's data directory. This is where all files related
 * to game launch are installed (common, instances, java, etc).
 * 
 * @returns {string} The absolute path of the launcher's data directory.
 */
exports.getDataDirectory = function(def = false){
    return !def ? config.settings.launcher.dataDirectory : DEFAULT_CONFIG.settings.launcher.dataDirectory
}

/**
 * Set the new data directory.
 * 
 * @param {string} dataDirectory The new data directory.
 */
exports.setDataDirectory = function(dataDirectory){
    config.settings.launcher.dataDirectory = dataDirectory
}

const configPath = path.join(exports.getLauncherDirectory(), 'config.json')
const configPathLEGACY = path.join(dataPath, 'config.json')
const firstLaunch = !fs.existsSync(configPath) && !fs.existsSync(configPathLEGACY)

exports.getAbsoluteMinRAM = function(ram){
    if(ram?.minimum != null) {
        return ram.minimum/1024
    } else {
        // Legacy behavior
        const mem = os.totalmem()
        return mem >= (6*1073741824) ? 3 : 2
    }
}

exports.getAbsoluteMaxRAM = function(_ram){
    const mem = os.totalmem()
    const gT16 = mem-(16*1073741824)
    return Math.floor((mem-(gT16 > 0 ? (Number.parseInt(gT16/8) + (16*1073741824)/4) : mem/4))/1073741824)
}

exports._resolveSelectedRAM = resolveSelectedRAM
function resolveSelectedRAM(ram) {
    if(ram?.recommended != null) {
        // Never default above what this PC can spare (getAbsoluteMaxRAM): on a
        // 4 GB PC the 4 GB recommendation would starve Windows and crash the game.
        const ceiling = exports.getAbsoluteMaxRAM(ram) * 1024
        const floor = ram.minimum != null ? ram.minimum : 0
        return `${Math.max(floor, Math.min(ram.recommended, ceiling))}M`
    } else {
        // Legacy behavior
        const mem = os.totalmem()
        return mem >= (8*1073741824) ? '4G' : (mem >= (6*1073741824) ? '3G' : '2G')
    }
}

/**
 * Three types of values:
 * Static = Explicitly declared.
 * Dynamic = Calculated by a private function.
 * Resolved = Resolved externally, defaults to null.
 */
const DEFAULT_CONFIG = {
    settings: {
        game: {
            resWidth: 1280,
            resHeight: 720,
            fullscreen: false,
            autoConnect: true,
            // Set by crashguard after an early crash: the next launch skips auto-connect once.
            skipAutoConnectOnce: false,
            launchDetached: true,
            // Issue #15: OptiFine-feature mods + EFFECTS pack layer, off by
            // default because of the memory/FPS cost. effectsPackManaged
            // records that the resourcePacks entry in options.txt was
            // written by the launcher, so toggle-off removes only our own
            // write, never a pack the player enabled in-game.
            highDetailTextures: false,
            effectsPackManaged: false,
            // Whether the launcher manages the instance's options.txt
            // resourcePacks entries at all. Ships disabled: the smoke run
            // of 2026-10-28 (40663424467) proved the packs repo's current
            // metadata is rejected by 26.3's folder-repository path
            // ("Removed resource pack ... no longer compatible"), and the
            // rejected-pack churn is implicated in a client crash at the
            // title screen. Flipped on once the packs repo publishes
            // metadata the game accepts (issue #15, packs-repo item 1).
            packOptionWritesEnabled: false
        },
        launcher: {
            allowPrerelease: false,
            dataDirectory: dataPath
        }
    },
    newsCache: {
        date: null,
        content: null,
        dismissed: false
    },
    clientToken: null,
    selectedServer: null, // Resolved
    selectedAccount: null,
    authenticationDatabase: {},
    modConfigurations: [],
    javaConfig: {}
}

let config = null

// Sign-in token sealing

// Stored sign-in tokens give access to the player's Minecraft and Microsoft
// account, and token stealers read exactly this file. Each token is sealed
// with Electron safeStorage (DPAPI on Windows, Keychain on macOS) and stored
// as "safe:v1:<base64>". Without safeStorage the value is stored as before.
const SEALED_PREFIX = 'safe:v1:'
const TOKEN_PATHS = [['accessToken'], ['microsoft', 'access_token'], ['microsoft', 'refresh_token']]

// safeStorage only works after the app's ready event, while the config loads
// before it: tokens stay sealed in memory until openSealedTokens() runs.
let tokensOpen = false

function tokenVault(){
    try {
        const store = electron.safeStorage
        return store != null && store.isEncryptionAvailable() ? store : null
    } catch(_err){
        return null
    }
}

function eachToken(account, fn){
    for(const tokenPath of TOKEN_PATHS){
        let holder = account
        for(let i = 0; i < tokenPath.length - 1 && holder != null; i++){
            holder = holder[tokenPath[i]]
        }
        const key = tokenPath[tokenPath.length - 1]
        if(holder != null && typeof holder[key] === 'string' && holder[key].length > 0){
            fn(holder, key)
        }
    }
}

function isSealed(value){
    return typeof value === 'string' && value.startsWith(SEALED_PREFIX)
}

/**
 * A copy of the config with every stored sign-in token sealed, for writing to disk.
 */
function sealedForDisk(cfg){
    const vault = tokensOpen ? tokenVault() : null
    if(vault == null || cfg == null || cfg.authenticationDatabase == null){
        return cfg
    }
    const copy = Object.assign({}, cfg, { authenticationDatabase: JSON.parse(JSON.stringify(cfg.authenticationDatabase)) })
    for(const account of Object.values(copy.authenticationDatabase)){
        eachToken(account, (holder, key) => {
            if(!isSealed(holder[key])){
                holder[key] = SEALED_PREFIX + vault.encryptString(holder[key]).toString('base64')
            }
        })
    }
    return copy
}

/**
 * Open the sealed sign-in tokens in memory. Call once the app is ready.
 * An account whose tokens can't be opened here (another Windows user or PC)
 * is removed so the player is asked to sign in again.
 *
 * @returns {number} How many accounts were removed.
 */
exports.openSealedTokens = function(){
    tokensOpen = true
    if(config == null || config.authenticationDatabase == null){
        return 0
    }
    const vault = tokenVault()
    if(vault == null){
        // A locked keyring or a transient DPAPI failure is not proof that the
        // tokens are unreadable: keep every account sealed and try next start.
        logger.warn('safeStorage is unavailable; keeping saved sign-ins sealed for the next start.')
        return 0
    }
    const undecryptable = []
    for(const [uuid, account] of Object.entries(config.authenticationDatabase)){
        let ok = true
        eachToken(account, (holder, key) => {
            if(!isSealed(holder[key])){
                return
            }
            try {
                holder[key] = vault.decryptString(Buffer.from(holder[key].substring(SEALED_PREFIX.length), 'base64'))
            } catch(_err){
                ok = false
            }
        })
        if(!ok){
            undecryptable.push(uuid)
        }
    }
    if(undecryptable.length > 0){
        // Keep the sealed account around: deletion is only right when the
        // token really belongs to another PC or user, and a copy costs nothing.
        const backupPath = `${configPath}.undecryptable-${Date.now()}`
        try {
            fs.copySync(configPath, backupPath)
            logger.warn(`Kept a copy of the configuration at ${backupPath}.`)
        } catch(err){
            logger.warn('Unable to keep a copy of the configuration.', err)
        }
        for(const uuid of undecryptable){
            delete config.authenticationDatabase[uuid]
        }
        if(config.selectedAccount == null || config.authenticationDatabase[config.selectedAccount] == null){
            const keys = Object.keys(config.authenticationDatabase)
            config.selectedAccount = keys.length > 0 ? keys[0] : null
            if(keys.length === 0){
                config.clientToken = null
            }
        }
        logger.warn(`Removed ${undecryptable.length} saved account(s) whose sign-in can't be decrypted on this PC; sign in again to add them back.`)
    }
    // Re-save so tokens written by an older launcher are sealed from now on.
    exports.save()
    return undecryptable.length
}

// Persistance Utility Functions

/**
 * Save the current configuration to a file.
 */
exports.save = function(){
    // Write-then-rename so a crash mid-write never truncates the only copy
    // of the stored accounts.
    const tmpPath = configPath + '.tmp'
    const data = JSON.stringify(sealedForDisk(config), null, 4)
    fs.writeFileSync(tmpPath, data, 'UTF-8')
    try {
        fs.renameSync(tmpPath, configPath)
    } catch(err){
        // Windows refuses the rename while another process (often an
        // antivirus scan) holds config.json open. A direct write still beats
        // losing the change.
        logger.warn('Atomic config save failed, writing in place.', err)
        fs.writeFileSync(configPath, data, 'UTF-8')
        fs.removeSync(tmpPath)
    }
}

function freshDefaults(){
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG))
}

const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
const isNullableString = (v) => v === null || typeof v === 'string'

// Losing these logs the player out or resets their Java setup, so they are
// recovered from a corrupt file when they still parse on their own.
const SALVAGE_KEYS = {
    clientToken: isNullableString,
    selectedAccount: isNullableString,
    authenticationDatabase: isPlainObject,
    javaConfig: isPlainObject
}

/**
 * Read one top-level value out of a config file that no longer parses as
 * a whole. save() writes 4-space indented JSON, so top-level keys sit at
 * exactly that indent.
 *
 * @param {string} text The corrupt file contents.
 * @param {string} key The top-level key.
 * @returns {*} The parsed value, or undefined when it cannot be recovered.
 */
function salvageKey(text, key){
    const marker = new RegExp(`(?:^|\\n) {4}"${key}": `).exec(text)
    if(marker == null){
        return undefined
    }
    const start = marker.index + marker[0].length
    let depth = 0
    let inString = false
    let end = -1
    for(let i = start; i < text.length && end < 0; i++){
        const c = text[i]
        if(inString){
            if(c === '\\'){
                i++
            } else if(c === '"'){
                inString = false
            }
        } else if(c === '"'){
            inString = true
        } else if(c === '{' || c === '['){
            depth++
        } else if(c === '}' || c === ']'){
            depth--
            if(depth === 0){
                end = i + 1
            }
        } else if(depth === 0 && (c === ',' || c === '\n')){
            end = i
        }
    }
    if(end < 0){
        return undefined
    }
    try {
        return JSON.parse(text.slice(start, end))
    } catch(_err){
        return undefined
    }
}

/**
 * Move a corrupt config aside and rebuild a default config, carrying over
 * whatever stored accounts and Java settings can still be read.
 *
 * @param {string|null} raw The corrupt file contents, if they were readable.
 */
function recoverCorruptConfig(raw){
    const backupPath = `${configPath}.corrupt-${Date.now()}`
    try {
        fs.renameSync(configPath, backupPath)
        logger.warn(`Kept the corrupt configuration at ${backupPath}.`)
    } catch(err){
        logger.error('Unable to keep a copy of the corrupt configuration.', err)
    }
    config = freshDefaults()
    if(raw == null){
        return
    }
    for(const [key, valid] of Object.entries(SALVAGE_KEYS)){
        const value = salvageKey(raw, key)
        if(value !== undefined && valid(value)){
            config[key] = value
            logger.info(`Recovered ${key} from the corrupt configuration.`)
        }
    }
}

/**
 * Load the configuration into memory. If a configuration file exists,
 * that will be read and saved. Otherwise, a default configuration will
 * be generated. Note that "resolved" values default to null and will
 * need to be externally assigned.
 */
exports.load = function(){
    let doLoad = true

    if(!fs.existsSync(configPath)){
        // Create all parent directories.
        fs.ensureDirSync(path.join(configPath, '..'))
        if(fs.existsSync(configPathLEGACY)){
            fs.moveSync(configPathLEGACY, configPath)
        } else {
            doLoad = false
            config = freshDefaults()
            exports.save()
        }
    }
    if(doLoad){
        let doValidate = false
        let raw = null
        try {
            raw = fs.readFileSync(configPath, 'UTF-8')
            config = JSON.parse(raw)
            doValidate = true
        } catch (err){
            logger.error(err)
            logger.info('Configuration file contains malformed JSON or is corrupt.')
            logger.info('Generating a new configuration file.')
            fs.ensureDirSync(path.join(configPath, '..'))
            recoverCorruptConfig(raw)
            exports.save()
        }
        if(doValidate){
            config = validateKeySet(freshDefaults(), config)
            exports.save()
        }
    }
    logger.info('Successfully Loaded')
}

/**
 * @returns {boolean} Whether or not the manager has been loaded.
 */
exports.isLoaded = function(){
    return config != null
}

/**
 * Validate that the destination object has at least every field
 * present in the source object. Assign a default value otherwise.
 * 
 * @param {Object} srcObj The source object to reference against.
 * @param {Object} destObj The destination object.
 * @returns {Object} A validated destination object.
 */
function validateKeySet(srcObj, destObj){
    if(srcObj == null){
        srcObj = {}
    }
    const validationBlacklist = ['authenticationDatabase', 'javaConfig']
    const keys = Object.keys(srcObj)
    for(let i=0; i<keys.length; i++){
        if(typeof destObj[keys[i]] === 'undefined'){
            destObj[keys[i]] = srcObj[keys[i]]
        } else if(typeof srcObj[keys[i]] === 'object' && srcObj[keys[i]] != null && !(srcObj[keys[i]] instanceof Array) && validationBlacklist.indexOf(keys[i]) === -1){
            destObj[keys[i]] = validateKeySet(srcObj[keys[i]], destObj[keys[i]])
        }
    }
    return destObj
}

/**
 * Check to see if this is the first time the user has launched the
 * application. This is determined by the existance of the data path.
 * 
 * @returns {boolean} True if this is the first launch, otherwise false.
 */
exports.isFirstLaunch = function(){
    return firstLaunch
}

/**
 * Returns the name of the folder in the OS temp directory which we
 * will use to extract and store native dependencies for game launch.
 * 
 * @returns {string} The name of the folder.
 */
exports.getTempNativeFolder = function(){
    return 'WCNatives'
}

// System Settings (Unconfigurable on UI)

/**
 * Retrieve the news cache to determine
 * whether or not there is newer news.
 * 
 * @returns {Object} The news cache object.
 */
exports.getNewsCache = function(){
    return config.newsCache
}

/**
 * Set the new news cache object.
 * 
 * @param {Object} newsCache The new news cache object.
 */
exports.setNewsCache = function(newsCache){
    config.newsCache = newsCache
}

/**
 * Set whether or not the news has been dismissed (checked)
 * 
 * @param {boolean} dismissed Whether or not the news has been dismissed (checked).
 */
exports.setNewsCacheDismissed = function(dismissed){
    config.newsCache.dismissed = dismissed
}

/**
 * Retrieve the common directory for shared
 * game files (assets, libraries, etc).
 * 
 * @returns {string} The launcher's common directory.
 */
exports.getCommonDirectory = function(){
    return path.join(exports.getDataDirectory(), 'common')
}

/**
 * Retrieve the instance directory for the per
 * server game directories.
 * 
 * @returns {string} The launcher's instance directory.
 */
exports.getInstanceDirectory = function(){
    return path.join(exports.getDataDirectory(), 'instances')
}

/**
 * Retrieve the launcher's Client Token.
 * There is no default client token.
 * 
 * @returns {string} The launcher's Client Token.
 */
exports.getClientToken = function(){
    return config.clientToken
}

/**
 * Set the launcher's Client Token.
 * 
 * @param {string} clientToken The launcher's new Client Token.
 */
exports.setClientToken = function(clientToken){
    config.clientToken = clientToken
}

/**
 * Retrieve the ID of the selected serverpack.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {string} The ID of the selected serverpack.
 */
exports.getSelectedServer = function(def = false){
    return !def ? config.selectedServer : DEFAULT_CONFIG.selectedServer
}

/**
 * Set the ID of the selected serverpack.
 * 
 * @param {string} serverID The ID of the new selected serverpack.
 */
exports.setSelectedServer = function(serverID){
    config.selectedServer = serverID
}

/**
 * Get an array of each account currently authenticated by the launcher.
 * 
 * @returns {Array.<Object>} An array of each stored authenticated account.
 */
exports.getAuthAccounts = function(){
    return config.authenticationDatabase
}

/**
 * Returns the authenticated account with the given uuid. Value may
 * be null.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @returns {Object} The authenticated account with the given uuid.
 */
exports.getAuthAccount = function(uuid){
    return config.authenticationDatabase[uuid]
}

/**
 * Update the access token of an authenticated mojang account.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The new Access Token.
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.updateMojangAuthAccount = function(uuid, accessToken){
    config.authenticationDatabase[uuid].accessToken = accessToken
    config.authenticationDatabase[uuid].type = 'mojang' // For gradual conversion.
    return config.authenticationDatabase[uuid]
}

/**
 * Adds an authenticated mojang account to the database to be stored.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The accessToken of the authenticated account.
 * @param {string} username The username (usually email) of the authenticated account.
 * @param {string} displayName The in game name of the authenticated account.
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.addMojangAuthAccount = function(uuid, accessToken, username, displayName){
    config.selectedAccount = uuid
    config.authenticationDatabase[uuid] = {
        type: 'mojang',
        accessToken,
        username: username.trim(),
        uuid: uuid.trim(),
        displayName: displayName.trim()
    }
    return config.authenticationDatabase[uuid]
}

/**
 * Update the tokens of an authenticated microsoft account.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The new Access Token.
 * @param {string} msAccessToken The new Microsoft Access Token
 * @param {string} msRefreshToken The new Microsoft Refresh Token
 * @param {date} msExpires The date when the microsoft access token expires
 * @param {date} mcExpires The date when the mojang access token expires
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.updateMicrosoftAuthAccount = function(uuid, accessToken, msAccessToken, msRefreshToken, msExpires, mcExpires) {
    config.authenticationDatabase[uuid].accessToken = accessToken
    config.authenticationDatabase[uuid].expiresAt = mcExpires
    config.authenticationDatabase[uuid].microsoft.access_token = msAccessToken
    config.authenticationDatabase[uuid].microsoft.refresh_token = msRefreshToken
    config.authenticationDatabase[uuid].microsoft.expires_at = msExpires
    return config.authenticationDatabase[uuid]
}

/**
 * Adds an authenticated microsoft account to the database to be stored.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The accessToken of the authenticated account.
 * @param {string} name The in game name of the authenticated account.
 * @param {date} mcExpires The date when the mojang access token expires
 * @param {string} msAccessToken The microsoft access token
 * @param {string} msRefreshToken The microsoft refresh token
 * @param {date} msExpires The date when the microsoft access token expires
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.addMicrosoftAuthAccount = function(uuid, accessToken, name, mcExpires, msAccessToken, msRefreshToken, msExpires) {
    config.selectedAccount = uuid
    config.authenticationDatabase[uuid] = {
        type: 'microsoft',
        accessToken,
        username: name.trim(),
        uuid: uuid.trim(),
        displayName: name.trim(),
        expiresAt: mcExpires,
        microsoft: {
            access_token: msAccessToken,
            refresh_token: msRefreshToken,
            expires_at: msExpires
        }
    }
    return config.authenticationDatabase[uuid]
}

/**
 * Remove an authenticated account from the database. If the account
 * was also the selected account, a new one will be selected. If there
 * are no accounts, the selected account will be null.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * 
 * @returns {boolean} True if the account was removed, false if it never existed.
 */
exports.removeAuthAccount = function(uuid){
    if(config.authenticationDatabase[uuid] != null){
        delete config.authenticationDatabase[uuid]
        if(config.selectedAccount === uuid){
            const keys = Object.keys(config.authenticationDatabase)
            if(keys.length > 0){
                config.selectedAccount = keys[0]
            } else {
                config.selectedAccount = null
                config.clientToken = null
            }
        }
        return true
    }
    return false
}

/**
 * Get the currently selected authenticated account.
 * 
 * @returns {Object} The selected authenticated account.
 */
exports.getSelectedAccount = function(){
    return config.authenticationDatabase[config.selectedAccount]
}

/**
 * Set the selected authenticated account.
 * 
 * @param {string} uuid The UUID of the account which is to be set
 * as the selected account.
 * 
 * @returns {Object} The selected authenticated account.
 */
exports.setSelectedAccount = function(uuid){
    const authAcc = config.authenticationDatabase[uuid]
    if(authAcc != null) {
        config.selectedAccount = uuid
    }
    return authAcc
}

/**
 * Get an array of each mod configuration currently stored.
 * 
 * @returns {Array.<Object>} An array of each stored mod configuration.
 */
exports.getModConfigurations = function(){
    return config.modConfigurations
}

/**
 * Set the array of stored mod configurations.
 * 
 * @param {Array.<Object>} configurations An array of mod configurations.
 */
exports.setModConfigurations = function(configurations){
    config.modConfigurations = configurations
}

/**
 * Get the mod configuration for a specific server.
 * 
 * @param {string} serverid The id of the server.
 * @returns {Object} The mod configuration for the given server.
 */
exports.getModConfiguration = function(serverid){
    const cfgs = config.modConfigurations
    for(let i=0; i<cfgs.length; i++){
        if(cfgs[i].id === serverid){
            return cfgs[i]
        }
    }
    return null
}

/**
 * Set the mod configuration for a specific server. This overrides any existing value.
 * 
 * @param {string} serverid The id of the server for the given mod configuration.
 * @param {Object} configuration The mod configuration for the given server.
 */
exports.setModConfiguration = function(serverid, configuration){
    const cfgs = config.modConfigurations
    for(let i=0; i<cfgs.length; i++){
        if(cfgs[i].id === serverid){
            cfgs[i] = configuration
            return
        }
    }
    cfgs.push(configuration)
}

// User Configurable Settings

// Java Settings

function defaultJavaConfig(effectiveJavaOptions, ram) {
    if(effectiveJavaOptions.suggestedMajor > 8) {
        return defaultJavaConfig17(ram)
    } else {
        return defaultJavaConfig8(ram)
    }
}

function defaultJavaConfig8(ram) {
    return {
        minRAM: resolveSelectedRAM(ram),
        maxRAM: resolveSelectedRAM(ram),
        executable: null,
        jvmOptions: [
            '-XX:+UseConcMarkSweepGC',
            '-XX:+CMSIncrementalMode',
            '-XX:-UseAdaptiveSizePolicy',
            '-Xmn128M'
        ],
    }
}

function defaultJavaConfig17(ram) {
    return {
        // ZGC can grow the heap as needed; do not reserve the maximum up front.
        minRAM: '512M',
        maxRAM: resolveSelectedRAM(ram),
        executable: null,
        // Generational ZGC is the only ZGC mode on Java 25 (issue #2), and
        // it keeps pauses sub-millisecond regardless of heap size.
        jvmOptions: [
            '-XX:+UseZGC'
        ],
    }
}

/**
 * Ensure a java config property is set for the given server.
 * 
 * @param {string} serverid The server id.
 * @param {*} mcVersion The minecraft version of the server.
 */
exports.ensureJavaConfig = function(serverid, effectiveJavaOptions, ram) {
    if(!Object.prototype.hasOwnProperty.call(config.javaConfig, serverid)) {
        config.javaConfig[serverid] = defaultJavaConfig(effectiveJavaOptions, ram)
    } else if(effectiveJavaOptions.suggestedMajor > 8
        && config.javaConfig[serverid].minRAM === resolveSelectedRAM(ram)) {
        // Migrate only the old default minimum. maxRAM is never changed,
        // including when the player customized it.
        config.javaConfig[serverid].minRAM = '512M'
    }
}

/**
 * Retrieve the minimum amount of memory for JVM initialization. This value
 * contains the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The minimum amount of memory for JVM initialization.
 */
exports.getMinRAM = function(serverid){
    return config.javaConfig[serverid].minRAM
}

/**
 * Set the minimum amount of memory for JVM initialization. This value should
 * contain the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @param {string} minRAM The new minimum amount of memory for JVM initialization.
 */
exports.setMinRAM = function(serverid, minRAM){
    config.javaConfig[serverid].minRAM = minRAM
}

/**
 * Retrieve the maximum amount of memory for JVM initialization. This value
 * contains the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The maximum amount of memory for JVM initialization.
 */
exports.getMaxRAM = function(serverid){
    return config.javaConfig[serverid].maxRAM
}

/**
 * Set the maximum amount of memory for JVM initialization. This value should
 * contain the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @param {string} maxRAM The new maximum amount of memory for JVM initialization.
 */
exports.setMaxRAM = function(serverid, maxRAM){
    config.javaConfig[serverid].maxRAM = maxRAM
}

/**
 * Retrieve the path of the Java Executable.
 * 
 * This is a resolved configuration value and defaults to null until externally assigned.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The path of the Java Executable.
 */
exports.getJavaExecutable = function(serverid){
    return config.javaConfig[serverid].executable
}

/**
 * Set the path of the Java Executable.
 * 
 * @param {string} serverid The server id.
 * @param {string} executable The new path of the Java Executable.
 */
exports.setJavaExecutable = function(serverid, executable){
    config.javaConfig[serverid].executable = executable
}

/**
 * Set the additional arguments for JVM initialization. Required arguments,
 * such as memory allocation, will be dynamically resolved and will not be included
 * in this value.
 *
 * @param {string} serverid The id of the server.
 * @returns {Array.<string>} An array of the additional arguments for JVM initialization.
 */
exports.getJVMOptions = function(serverid){
    return config.javaConfig[serverid].jvmOptions
}

/**
 * Retrieve the raw per-server java configuration map. Main-process only;
 * used to build the renderer's config mirror.
 *
 * @returns {Object} The javaConfig object.
 */
exports.getJavaConfigs = function(){
    return config.javaConfig
}

/**
 * Set the additional arguments for JVM initialization. Required arguments,
 * such as memory allocation, will be dynamically resolved and should not be
 * included in this value.
 * 
 * @param {string} serverid The server id.
 * @param {Array.<string>} jvmOptions An array of the new additional arguments for JVM 
 * initialization.
 */
exports.setJVMOptions = function(serverid, jvmOptions){
    config.javaConfig[serverid].jvmOptions = jvmOptions
}

// Game Settings

/**
 * Retrieve the width of the game window.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {number} The width of the game window.
 */
exports.getGameWidth = function(def = false){
    return !def ? config.settings.game.resWidth : DEFAULT_CONFIG.settings.game.resWidth
}

/**
 * Set the width of the game window.
 * 
 * @param {number} resWidth The new width of the game window.
 */
exports.setGameWidth = function(resWidth){
    config.settings.game.resWidth = Number.parseInt(resWidth)
}

/**
 * Validate a potential new width value.
 * 
 * @param {number} resWidth The width value to validate.
 * @returns {boolean} Whether or not the value is valid.
 */
exports.validateGameWidth = function(resWidth){
    const nVal = Number.parseInt(resWidth)
    return Number.isInteger(nVal) && nVal >= 0
}

/**
 * Retrieve the height of the game window.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {number} The height of the game window.
 */
exports.getGameHeight = function(def = false){
    return !def ? config.settings.game.resHeight : DEFAULT_CONFIG.settings.game.resHeight
}

/**
 * Set the height of the game window.
 * 
 * @param {number} resHeight The new height of the game window.
 */
exports.setGameHeight = function(resHeight){
    config.settings.game.resHeight = Number.parseInt(resHeight)
}

/**
 * Validate a potential new height value.
 * 
 * @param {number} resHeight The height value to validate.
 * @returns {boolean} Whether or not the value is valid.
 */
exports.validateGameHeight = function(resHeight){
    const nVal = Number.parseInt(resHeight)
    return Number.isInteger(nVal) && nVal >= 0
}

/**
 * Check if the game should be launched in fullscreen mode.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game is set to launch in fullscreen mode.
 */
exports.getFullscreen = function(def = false){
    return !def ? config.settings.game.fullscreen : DEFAULT_CONFIG.settings.game.fullscreen
}

/**
 * Change the status of if the game should be launched in fullscreen mode.
 * 
 * @param {boolean} fullscreen Whether or not the game should launch in fullscreen mode.
 */
exports.setFullscreen = function(fullscreen){
    config.settings.game.fullscreen = fullscreen
}

/**
 * Check if the game should auto connect to servers.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game should auto connect to servers.
 */
exports.getAutoConnect = function(def = false){
    return !def ? config.settings.game.autoConnect : DEFAULT_CONFIG.settings.game.autoConnect
}

/**
 * Change the status of whether or not the game should auto connect to servers.
 * 
 * @param {boolean} autoConnect Whether or not the game should auto connect to servers.
 */
exports.setAutoConnect = function(autoConnect){
    config.settings.game.autoConnect = autoConnect
}

/**
 * Check if the next launch must skip auto-connect (set after an early crash).
 *
 * @returns {boolean} Whether auto-connect is suspended for the next launch.
 */
exports.getSkipAutoConnectOnce = function(){
    return config.settings.game.skipAutoConnectOnce === true
}

/**
 * Suspend (or clear the suspension of) auto-connect for the next launch.
 *
 * @param {boolean} skip Whether the next launch should skip auto-connect.
 */
exports.setSkipAutoConnectOnce = function(skip){
    config.settings.game.skipAutoConnectOnce = skip
}

/**
 * Check if the game should launch as a detached process.
 *
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game will launch as a detached process.
 */
exports.getLaunchDetached = function(def = false){
    return !def ? config.settings.game.launchDetached : DEFAULT_CONFIG.settings.game.launchDetached
}

/**
 * Change the status of whether or not the game should launch as a detached process.
 *
 * @param {boolean} launchDetached Whether or not the game should launch as a detached process.
 */
exports.setLaunchDetached = function(launchDetached){
    config.settings.game.launchDetached = launchDetached
}

/**
 * Check if the High-detail textures layer (OptiFine-feature mods plus the
 * EFFECTS pack) is enabled (issue #15). Off by default: it costs memory
 * and FPS.
 *
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether High-detail textures are enabled.
 */
exports.getHighDetailTextures = function(def = false){
    return !def ? config.settings.game.highDetailTextures === true : DEFAULT_CONFIG.settings.game.highDetailTextures
}

/**
 * Change the status of the High-detail textures layer.
 *
 * @param {boolean} enabled Whether High-detail textures are enabled.
 */
exports.setHighDetailTextures = function(enabled){
    config.settings.game.highDetailTextures = enabled === true
}

/**
 * Check whether the EFFECTS pack entry in the instance's options.txt was
 * written by the launcher (and so may be removed by toggle-off).
 *
 * @returns {boolean} Whether the launcher manages the EFFECTS entry.
 */
exports.getEffectsPackManaged = function(){
    return config.settings.game.effectsPackManaged === true
}

/**
 * Set whether the launcher manages the EFFECTS pack entry in options.txt.
 *
 * @param {boolean} managed Whether the launcher owns the entry.
 */
exports.setEffectsPackManaged = function(managed){
    config.settings.game.effectsPackManaged = managed === true
}

/**
 * Check whether the launcher may write resourcePacks entries into the
 * instance's options.txt at launch (BASE first-install + EFFECTS layer).
 * Disabled until the packs repo publishes metadata the game accepts.
 *
 * @returns {boolean} Whether pack option writes are enabled.
 */
exports.getPackOptionWritesEnabled = function(){
    return config.settings.game.packOptionWritesEnabled === true
}

/**
 * Enable or disable the launcher's options.txt pack entry management.
 *
 * @param {boolean} enabled Whether pack option writes are enabled.
 */
exports.setPackOptionWritesEnabled = function(enabled){
    config.settings.game.packOptionWritesEnabled = enabled === true
}

// Launcher Settings

/**
 * Check if the launcher should download prerelease versions.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the launcher should download prerelease versions.
 */
exports.getAllowPrerelease = function(def = false){
    return !def ? config.settings.launcher.allowPrerelease : DEFAULT_CONFIG.settings.launcher.allowPrerelease
}

/**
 * Change the status of Whether or not the launcher should download prerelease versions.
 * 
 * @param {boolean} launchDetached Whether or not the launcher should download prerelease versions.
 */
exports.setAllowPrerelease = function(allowPrerelease){
    config.settings.launcher.allowPrerelease = allowPrerelease
}