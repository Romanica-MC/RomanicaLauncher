const AdmZip                = require('adm-zip')
const child_process         = require('child_process')
const crypto                = require('crypto')
const fs                    = require('fs-extra')
const { LoggerUtil }        = require('helios-core')
const { getMojangOS, isLibraryCompatible, mcVersionAtLeast }  = require('helios-core/common')
const { Type }              = require('helios-distribution-types')
const os                    = require('os')
const path                  = require('path')

const ConfigManager            = require('./configmanager')
const CrashGuard               = require('../../main/crashguard')
const HighDetail               = require('./highdetail')
const PackPreferences          = require('./packpreferences')
const OptionsPreset            = require('./optionspreset')
const Tuning                   = require('./hardwaretuning')

const logger = LoggerUtil.getLogger('ProcessBuilder')

/**
 * Resolve the -Xmx/-Xms arguments for a server, clamped to the range the
 * Java tab's sliders display: [distribution minimum, this PC's spare-memory
 * ceiling]. A stored value can be out of range after the distribution raises
 * its minimum or when the data directory comes from another PC, so the JVM
 * must never get more than this PC can spare or less than the server's
 * minimum. -Xms is also kept at or below -Xmx.
 *
 * @param {Object} server The distribution server being launched.
 * @returns {Array.<string>} The heap arguments.
 */
function constructHeapArguments(server){
    const ram = server.rawServer.javaOptions?.ram
    const minGB = ConfigManager.getAbsoluteMinRAM(ram)
    const maxGB = Math.max(minGB, ConfigManager.getAbsoluteMaxRAM(ram))
    const floorMB = minGB * 1024
    const ceilingMB = maxGB * 1024

    const clamp = (value) => {
        const mb = Tuning.parseRAMMB(value)
        if(mb == null){
            return floorMB
        }
        return Math.min(ceilingMB, Math.max(floorMB, mb))
    }
    const format = (mb) => mb % 1024 === 0 ? `${mb/1024}G` : `${mb}M`

    const maxMB = clamp(ConfigManager.getMaxRAM(server.rawServer.id))
    const minMB = Math.min(maxMB, clamp(ConfigManager.getMinRAM(server.rawServer.id)))
    return ['-Xmx' + format(maxMB), '-Xms' + format(minMB)]
}


/**
 * Only forge and fabric are top level mod loaders.
 * 
 * Forge 1.13+ launch logic is similar to fabrics, for now using usingFabricLoader flag to
 * change minor details when needed.
 * 
 * Rewrite of this module may be needed in the future.
 */
class ProcessBuilder {

    constructor(distroServer, vanillaManifest, modManifest, authUser, launcherVersion, launchOptions = null){
        this.gameDir = path.join(ConfigManager.getInstanceDirectory(), distroServer.rawServer.id)
        this.commonDir = ConfigManager.getCommonDirectory()
        this.server = distroServer
        this.vanillaManifest = vanillaManifest
        this.modManifest = modManifest
        this.authUser = authUser
        this.launcherVersion = launcherVersion
        // Whether a quick-join into the server is worth attempting. The
        // caller pings the server status first (issue #2); unknown keeps the
        // historical behaviour of joining anyway.
        this.quickConnect = launchOptions == null || launchOptions.quickConnect !== false
        this.forgeModListFile = path.join(this.gameDir, 'forgeMods.list') // 1.13+
        this.fmlDir = path.join(this.gameDir, 'forgeModList.json')
        this.llDir = path.join(this.gameDir, 'liteloaderModList.json')
        this.libPath = path.join(this.commonDir, 'libraries')

        this.usingLiteLoader = false
        this.usingFabricLoader = false
        this.llPath = null
    }
    
    /**
     * Convienence method to run the functions typically used to build a process.
     */
    build(){
        fs.ensureDirSync(this.gameDir)
        const tempNativePath = path.join(os.tmpdir(), ConfigManager.getTempNativeFolder(), crypto.pseudoRandomBytes(16).toString('hex'))
        process.throwDeprecation = true
        this.setupLiteLoader()
        logger.info('Using liteloader:', this.usingLiteLoader)
        this.usingFabricLoader = this.server.modules.some(mdl => mdl.rawModule.type === Type.Fabric)
        logger.info('Using fabric loader:', this.usingFabricLoader)

        // Issue #15: sync the instance's options.txt resourcePacks entries
        // with the BASE pack (first install only) and the EFFECTS layer
        // (while High-detail textures is on). The pack files themselves are
        // already hash-verified on disk by the sync above. Never fatal.
        // Graphics preset first: it only ever writes a missing options.txt,
        // so the pack preferences below see the same "first install" state.
        this.applyFirstLaunchGraphicsPreset()
        this.applyResourcePackPreferences()

        const modObj = this.resolveLaunchMods()
        
        // Mod list below 1.13
        // Fabric only supports 1.14+
        if(!mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            this.constructJSONModList('forge', modObj.fMods, true)
            if(this.usingLiteLoader){
                this.constructJSONModList('liteloader', modObj.lMods, true)
            }
        }
        
        const uberModArr = modObj.fMods.concat(modObj.lMods)
        let args = this.constructJVMArguments(uberModArr, tempNativePath)

        if(mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            //args = args.concat(this.constructModArguments(modObj.fMods))
            args = args.concat(this.constructModList(modObj.fMods))
        }

        // Hide access token
        const loggableArgs = [...args]
        loggableArgs[loggableArgs.findIndex(x => x === this.authUser.accessToken)] = '**********'

        logger.info('Launch Arguments:', loggableArgs)

        // Smoke-mode guard (issue #5): the folder the JVM resolves LWJGL
        // natives from must contain lwjgl.dll before the game is spawned.
        // Inert outside CI smoke runs.
        this._verifySmokeNatives(args)

        const child = child_process.spawn(ConfigManager.getJavaExecutable(this.server.rawServer.id), args, {
            cwd: this.gameDir,
            detached: ConfigManager.getLaunchDetached()
        })

        if(ConfigManager.getLaunchDetached()){
            child.unref()
        }

        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')

        child.stdout.on('data', (data) => {
            data.trim().split('\n').forEach(x => logger.info(`[Minecraft] ${x}`))

        })
        child.stderr.on('data', (data) => {
            data.trim().split('\n').forEach(x => logger.error(`[Minecraft] ${x}`))
        })
        child.on('close', (code) => {
            logger.info('Exited with code', code)
            fs.remove(tempNativePath, (err) => {
                if(err){
                    logger.warn('Error while deleting temp dir', err)
                } else {
                    logger.info('Temp dir deleted successfully.')
                }
            })
        })

        // Crash screen: surface early exits and crash reports as an overlay.
        // Required lazily so this module stays loadable outside the renderer
        // (tests), where @electron/remote is not available.
        try {
            const CrashScreen = require('./crashscreen')
            CrashScreen.attach(child, this.gameDir, {
                mcVersion: this.server.rawServer.minecraftVersion,
                clientVersion: this.server.rawServer.version
            })
        } catch(err) {
            logger.error('Failed to attach crash screen.', err)
        }

        return child
    }

    /**
     * The smoke-launch guard (issue #5). Only active when the smoke driver
     * set IMPERIUM_SMOKE=1: asserts that the folder the JVM's
     * -Djava.library.path points at contains lwjgl.dll. Throwing here fails the launch before a broken pack can start
     * spawning java.
     *
     * @param {Array.<string>} args The fully resolved JVM arguments.
     */
    _verifySmokeNatives(args){
        if(process.env.IMPERIUM_SMOKE !== '1'){
            return
        }
        // Check the folder the JVM is actually told to search, not the one the
        // extraction code chose: checking the latter let issue #4 pass CI.
        const libraryPathArg = args.find(arg => typeof arg === 'string' && arg.startsWith('-Djava.library.path='))
        if(libraryPathArg == null){
            throw new Error('[SMOKE] no -Djava.library.path in the JVM arguments')
        }
        const libraryPath = libraryPathArg.substring('-Djava.library.path='.length)
        logger.info(`[SMOKE] java.library.path=${libraryPath}`)
        if(!fs.existsSync(path.join(libraryPath, 'lwjgl.dll'))){
            throw new Error(`[SMOKE] lwjgl.dll missing from java.library.path ${libraryPath} (issue #4 regression)`)
        }
        logger.info('[SMOKE] lwjgl.dll present in the resolved natives folder')
    }

    /**
     * Get the platform specific classpath separator. On windows, this is a semicolon.
     * On Unix, this is a colon.
     * 
     * @returns {string} The classpath separator for the current operating system.
     */
    static getClasspathSeparator() {
        return process.platform === 'win32' ? ';' : ':'
    }

    /**
     * Determine if an optional mod is enabled from its configuration value. If the
     * configuration value is null, the required object will be used to
     * determine if it is enabled.
     * 
     * A mod is enabled if:
     *   * The configuration is not null and one of the following:
     *     * The configuration is a boolean and true.
     *     * The configuration is an object and its 'value' property is true.
     *   * The configuration is null and one of the following:
     *     * The required object is null.
     *     * The required object's 'def' property is null or true.
     * 
     * @param {Object | boolean} modCfg The mod configuration object.
     * @param {Object} required Optional. The required object from the mod's distro declaration.
     * @returns {boolean} True if the mod is enabled, false otherwise.
     */
    static isModEnabled(modCfg, required = null){
        return modCfg != null ? ((typeof modCfg === 'boolean' && modCfg) || (typeof modCfg === 'object' && (typeof modCfg.value !== 'undefined' ? modCfg.value : true))) : required != null ? required.def : true
    }

    /**
     * Function which performs a preliminary scan of the top level
     * mods. If liteloader is present here, we setup the special liteloader
     * launch options. Note that liteloader is only allowed as a top level
     * mod. It must not be declared as a submodule.
     */
    setupLiteLoader(){
        for(let ll of this.server.modules){
            if(ll.rawModule.type === Type.LiteLoader){
                if(!ll.getRequired().value){
                    const modCfg = ConfigManager.getModConfiguration(this.server.rawServer.id).mods
                    if(ProcessBuilder.isModEnabled(modCfg[ll.getVersionlessMavenIdentifier()], ll.getRequired())){
                        if(fs.existsSync(ll.getPath())){
                            this.usingLiteLoader = true
                            this.llPath = ll.getPath()
                        }
                    }
                } else {
                    if(fs.existsSync(ll.getPath())){
                        this.usingLiteLoader = true
                        this.llPath = ll.getPath()
                    }
                }
            }
        }
    }

    /**
     * The launch path's mod resolution: the stored per-server mod toggles
     * plus the High-detail textures master switch (issue #15). Kept as its
     * own method so the exact call build() makes is unit-testable.
     *
     * @returns {{fMods: Array.<Object>, lMods: Array.<Object>}} Enabled mods.
     */
    resolveLaunchMods(){
        return this.resolveModConfiguration(
            ConfigManager.getModConfiguration(this.server.rawServer.id).mods,
            this.server.modules,
            ConfigManager.getHighDetailTextures()
        )
    }

    /**
     * Sync the instance's options.txt resourcePacks entries with the
     * distribution's resource packs and the High-detail textures setting
     * (issue #15). The BASE pack is enabled on first install only, the
     * EFFECTS pack is added above it while the setting is on and removed
     * on toggle-off — but only when the launcher itself wrote it.
     *
     * All failures are logged and skipped: a preference write must never
     * take the launch down with it.
     */
    applyResourcePackPreferences(){
        // Disabled until the packs repo publishes metadata the game
        // accepts: the 2026-10-28 smoke run proved 26.3 rejects the
        // current BASE pack from the folder-repository path, and the
        // rejected-pack churn is implicated in a client crash at the
        // title screen. The write path itself stays tested and ready.
        if(!ConfigManager.getPackOptionWritesEnabled()){
            return
        }
        try {
            const baseModule = this.server.modules.find(mdl => String(mdl.rawModule.id).startsWith(HighDetail.BASE_PACK_MODULE_PREFIX))
            if(baseModule == null){
                return // distribution ships no pack modules; nothing to manage
            }
            const effectsModule = this.server.modules.find(mdl => String(mdl.rawModule.id).startsWith(HighDetail.EFFECTS_PACK_MODULE_PREFIX))
            const result = PackPreferences.applyPackOptions(this.gameDir, {
                baseFile: path.basename(baseModule.rawModule.artifact.path),
                effectsFile: effectsModule != null ? path.basename(effectsModule.rawModule.artifact.path) : null,
                highDetail: ConfigManager.getHighDetailTextures(),
                effectsManaged: ConfigManager.getEffectsPackManaged()
            })
            if(result.wrote){
                logger.info(`Resource pack preferences applied to options.txt (base added: ${result.addBase}, effects added: ${result.addEffects}, effects removed: ${result.removeEffects}).`)
            }
            // Track ownership of the EFFECTS entry so a later toggle-off
            // removes only what the launcher wrote.
            if(result.addEffects && !ConfigManager.getEffectsPackManaged()){
                ConfigManager.setEffectsPackManaged(true)
                ConfigManager.save()
            } else if(result.removeEffects && ConfigManager.getEffectsPackManaged()){
                ConfigManager.setEffectsPackManaged(false)
                ConfigManager.save()
            }
        } catch(err){
            logger.warn('Unable to apply the resource pack preferences; the launch continues.', err)
        }
    }

    /**
     * Plan P2: on a weak PC's first launch, write the low-end graphics
     * preset (and turn shaders off) before the game starts. Only a missing
     * options.txt is ever written - an existing one is the player's file.
     * All failures are logged and skipped: a graphics default must never
     * take the launch down with it.
     */
    applyFirstLaunchGraphicsPreset(){
        try {
            const result = OptionsPreset.applyFirstLaunch(this.gameDir, {
                weak: OptionsPreset.isWeakHardware(os.totalmem(), os.cpus().length)
            })
            if(result.wroteOptions || result.wroteShaders){
                logger.info(`First-launch graphics preset applied (options: ${result.wroteOptions}, shaders: ${result.wroteShaders}).`)
            }
        } catch(err) {
            logger.warn('Unable to apply the first-launch graphics preset; the launch continues.', err)
        }
    }

    /**
     * Resolve an array of all enabled mods. These mods will be constructed into
     * a mod list format and enabled at launch.
     *
     * @param {Object} modCfg The mod configuration object.
     * @param {Array.<Object>} mdls An array of modules to parse.
     * @param {boolean} highDetail Whether the High-detail textures layer is
     * enabled (issue #15). When false, the feature mods that read the
     * EFFECTS pack are force-excluded whatever the per-mod toggles say.
     * @returns {{fMods: Array.<Object>, lMods: Array.<Object>}} An object which contains
     * a list of enabled forge mods and litemods.
     */
    resolveModConfiguration(modCfg, mdls, highDetail = true){
        let fMods = []
        let lMods = []

        for(let mdl of mdls){
            const type = mdl.rawModule.type
            if(type === Type.ForgeMod || type === Type.LiteMod || type === Type.LiteLoader || type === Type.FabricMod){
                const o = !mdl.getRequired().value
                let e = ProcessBuilder.isModEnabled(modCfg[mdl.getVersionlessMavenIdentifier()], mdl.getRequired())
                // Master switch off = the whole EFFECTS layer stays out of
                // the mod list, even when a stored per-mod toggle says on.
                if(!highDetail && o && HighDetail.HIGH_DETAIL_MOD_IDS.includes(mdl.getVersionlessMavenIdentifier())){
                    e = false
                }
                if(!o || (o && e)){
                    if(mdl.subModules.length > 0){
                        const sub = modCfg?.[mdl.getVersionlessMavenIdentifier()]
                        const v = this.resolveModConfiguration(sub?.mods ?? {}, mdl.subModules, highDetail)
                        fMods = fMods.concat(v.fMods)
                        lMods = lMods.concat(v.lMods)
                        if(type === Type.LiteLoader){
                            continue
                        }
                    }
                    if(type === Type.ForgeMod || type === Type.FabricMod){
                        fMods.push(mdl)
                    } else {
                        lMods.push(mdl)
                    }
                }
            }
        }

        return {
            fMods,
            lMods
        }
    }

    _lteMinorVersion(version) {
        return Number(this.modManifest.id.split('-')[0].split('.')[1]) <= Number(version)
    }

    /**
     * Test to see if this version of forge requires the absolute: prefix
     * on the modListFile repository field.
     */
    _requiresAbsolute(){
        try {
            if(this._lteMinorVersion(9)) {
                return false
            }
            const ver = this.modManifest.id.split('-')[2]
            const pts = ver.split('.')
            const min = [14, 23, 3, 2655]
            for(let i=0; i<pts.length; i++){
                const parsed = Number.parseInt(pts[i])
                if(parsed < min[i]){
                    return false
                } else if(parsed > min[i]){
                    return true
                }
            }
        } catch (_err) {
            // We know old forge versions follow this format.
            // Error must be caused by newer version.
        }
        
        // Equal or errored
        return true
    }

    /**
     * Construct a mod list json object.
     * 
     * @param {'forge' | 'liteloader'} type The mod list type to construct.
     * @param {Array.<Object>} mods An array of mods to add to the mod list.
     * @param {boolean} save Optional. Whether or not we should save the mod list file.
     */
    constructJSONModList(type, mods, save = false){
        const modList = {
            repositoryRoot: ((type === 'forge' && this._requiresAbsolute()) ? 'absolute:' : '') + path.join(this.commonDir, 'modstore')
        }

        const ids = []
        if(type === 'forge'){
            for(let mod of mods){
                ids.push(mod.getExtensionlessMavenIdentifier())
            }
        } else {
            for(let mod of mods){
                ids.push(mod.getMavenIdentifier())
            }
        }
        modList.modRef = ids
        
        if(save){
            const json = JSON.stringify(modList, null, 4)
            fs.writeFileSync(type === 'forge' ? this.fmlDir : this.llDir, json, 'UTF-8')
        }

        return modList
    }

    // /**
    //  * Construct the mod argument list for forge 1.13
    //  * 
    //  * @param {Array.<Object>} mods An array of mods to add to the mod list.
    //  */
    // constructModArguments(mods){
    //     const argStr = mods.map(mod => {
    //         return mod.getExtensionlessMavenIdentifier()
    //     }).join(',')

    //     if(argStr){
    //         return [
    //             '--fml.mavenRoots',
    //             path.join('..', '..', 'common', 'modstore'),
    //             '--fml.mods',
    //             argStr
    //         ]
    //     } else {
    //         return []
    //     }
        
    // }

    /**
     * Construct the mod argument list for forge 1.13 and Fabric
     * 
     * @param {Array.<Object>} mods An array of mods to add to the mod list.
     */
    constructModList(mods) {
        const writeBuffer = mods.map(mod => {
            return this.usingFabricLoader ? mod.getPath() : mod.getExtensionlessMavenIdentifier()
        }).join('\n')

        if(writeBuffer) {
            fs.writeFileSync(this.forgeModListFile, writeBuffer, 'UTF-8')
            return this.usingFabricLoader ? [
                '--fabric.addMods',
                `@${this.forgeModListFile}`
            ] : [
                '--fml.mavenRoots',
                path.join('..', '..', 'common', 'modstore'),
                '--fml.modLists',
                this.forgeModListFile
            ]
        } else {
            return []
        }

    }

    _processAutoConnectArg(args){
        // After an early crash, open the menus once instead of rejoining into the crash.
        if(CrashGuard.consumeSkip(ConfigManager)){
            logger.info('Skipping auto-connect for this launch: the last game crashed shortly after starting.')
            return
        }
        if(ConfigManager.getAutoConnect() && this.server.rawServer.autoconnect && this.quickConnect){
            if(mcVersionAtLeast('1.20', this.server.rawServer.minecraftVersion)){
                args.push('--quickPlayMultiplayer')
                args.push(`${this.server.hostname}:${this.server.port}`)
            } else {
                args.push('--server')
                args.push(this.server.hostname)
                args.push('--port')
                args.push(this.server.port)
            }
        }
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    constructJVMArguments(mods, tempNativePath){
        if(mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            return this._constructJVMArguments113(mods, tempNativePath)
        } else {
            return this._constructJVMArguments112(mods, tempNativePath)
        }
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * This function is for 1.12 and below.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    _constructJVMArguments112(mods, tempNativePath){

        let args = []

        // Classpath Argument
        args.push('-cp')
        args.push(this.classpathArg(mods, tempNativePath).join(ProcessBuilder.getClasspathSeparator()))

        // Java Arguments
        if(process.platform === 'darwin'){
            args.push('-Xdock:name=RomanicaLauncher')
            args.push('-Xdock:icon=' + path.join(__dirname, '..', 'images', 'minecraft.icns'))
        }
        args = args.concat(constructHeapArguments(this.server))
        args = args.concat(ConfigManager.getJVMOptions(this.server.rawServer.id))
        args.push('-Djava.library.path=' + tempNativePath)

        // Main Java Class
        args.push(this.modManifest.mainClass)

        // Forge Arguments
        args = args.concat(this._resolveForgeArgs())

        return args
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * This function is for 1.13+
     * 
     * Note: Required Libs https://github.com/MinecraftForge/MinecraftForge/blob/af98088d04186452cb364280340124dfd4766a5c/src/fmllauncher/java/net/minecraftforge/fml/loading/LibraryFinder.java#L82
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    _constructJVMArguments113(mods, tempNativePath){

        const argDiscovery = /\${*(.*)}/

        // JVM Arguments First
        let args = this.vanillaManifest.arguments.jvm

        // Debug securejarhandler
        // args.push('-Dbsl.debug=true')

        if(this.modManifest.arguments.jvm != null) {
            for(const argStr of this.modManifest.arguments.jvm) {
                args.push(argStr
                    .replaceAll('${library_directory}', this.libPath)
                    .replaceAll('${classpath_separator}', ProcessBuilder.getClasspathSeparator())
                    .replaceAll('${version_name}', this.modManifest.id)
                )
            }
        }

        //args.push('-Dlog4j.configurationFile=D:\\WesterosCraft\\game\\common\\assets\\log_configs\\client-1.12.xml')

        // Java Arguments
        if(process.platform === 'darwin'){
            args.push('-Xdock:name=RomanicaLauncher')
            args.push('-Xdock:icon=' + path.join(__dirname, '..', 'images', 'minecraft.icns'))
        }
        args = args.concat(constructHeapArguments(this.server))
        args = args.concat(ConfigManager.getJVMOptions(this.server.rawServer.id))

        // Main Java Class
        args.push(this.modManifest.mainClass)

        // Vanilla Arguments
        args = args.concat(this.vanillaManifest.arguments.game)

        for(let i=0; i<args.length; i++){
            if(typeof args[i] === 'object' && args[i].rules != null){
                
                let checksum = 0
                for(let rule of args[i].rules){
                    if(rule.os != null){
                        if(rule.os.name === getMojangOS()
                            && (rule.os.version == null || new RegExp(rule.os.version).test(os.release()))){
                            if(rule.action === 'allow'){
                                checksum++
                            }
                        } else {
                            if(rule.action === 'disallow'){
                                checksum++
                            }
                        }
                    } else if(rule.features != null){
                        // We don't have many 'features' in the index at the moment.
                        // This should be fine for a while.
                        if(rule.features.has_custom_resolution != null && rule.features.has_custom_resolution === true){
                            if(ConfigManager.getFullscreen()){
                                args[i].value = [
                                    '--fullscreen',
                                    'true'
                                ]
                            }
                            checksum++
                        }
                    }
                }

                // TODO splice not push
                if(checksum === args[i].rules.length){
                    if(typeof args[i].value === 'string'){
                        args[i] = args[i].value
                    } else if(typeof args[i].value === 'object'){
                        //args = args.concat(args[i].value)
                        args.splice(i, 1, ...args[i].value)
                    }

                    // Decrement i to reprocess the resolved value
                    i--
                } else {
                    args[i] = null
                }

            } else if(typeof args[i] === 'string'){
                if(argDiscovery.test(args[i])){
                    const identifier = args[i].match(argDiscovery)[1]
                    let val = null
                    switch(identifier){
                        case 'auth_player_name':
                            val = this.authUser.displayName.trim()
                            break
                        case 'version_name':
                            //val = vanillaManifest.id
                            val = this.server.rawServer.id
                            break
                        case 'game_directory':
                            val = this.gameDir
                            break
                        case 'assets_root':
                            val = path.join(this.commonDir, 'assets')
                            break
                        case 'assets_index_name':
                            val = this.vanillaManifest.assets
                            break
                        case 'auth_uuid':
                            val = this.authUser.uuid.trim()
                            break
                        case 'auth_access_token':
                            val = this.authUser.accessToken
                            break
                        case 'user_type':
                            val = this.authUser.type === 'microsoft' ? 'msa' : 'mojang'
                            break
                        case 'version_type':
                            val = this.vanillaManifest.type
                            break
                        case 'resolution_width':
                            val = ConfigManager.getGameWidth()
                            break
                        case 'resolution_height':
                            val = ConfigManager.getGameHeight()
                            break
                        case 'natives_directory':
                            val = args[i].replace(argDiscovery, tempNativePath)
                            break
                        case 'launcher_name':
                            val = args[i].replace(argDiscovery, 'Romanica-Launcher')
                            break
                        case 'launcher_version':
                            val = args[i].replace(argDiscovery, this.launcherVersion)
                            break
                        case 'classpath':
                            val = this.classpathArg(mods, tempNativePath).join(ProcessBuilder.getClasspathSeparator())
                            break
                    }
                    if(val != null){
                        args[i] = val
                    }
                }
            }
        }

        // Autoconnect
        this._processAutoConnectArg(args)
        

        // Forge Specific Arguments
        args = args.concat(this.modManifest.arguments.game)

        // Filter null values
        args = args.filter(arg => {
            return arg != null
        })

        return args
    }

    /**
     * Resolve the arguments required by forge.
     * 
     * @returns {Array.<string>} An array containing the arguments required by forge.
     */
    _resolveForgeArgs(){
        const mcArgs = this.modManifest.minecraftArguments.split(' ')
        const argDiscovery = /\${*(.*)}/

        // Replace the declared variables with their proper values.
        for(let i=0; i<mcArgs.length; ++i){
            if(argDiscovery.test(mcArgs[i])){
                const identifier = mcArgs[i].match(argDiscovery)[1]
                let val = null
                switch(identifier){
                    case 'auth_player_name':
                        val = this.authUser.displayName.trim()
                        break
                    case 'version_name':
                        //val = vanillaManifest.id
                        val = this.server.rawServer.id
                        break
                    case 'game_directory':
                        val = this.gameDir
                        break
                    case 'assets_root':
                        val = path.join(this.commonDir, 'assets')
                        break
                    case 'assets_index_name':
                        val = this.vanillaManifest.assets
                        break
                    case 'auth_uuid':
                        val = this.authUser.uuid.trim()
                        break
                    case 'auth_access_token':
                        val = this.authUser.accessToken
                        break
                    case 'user_type':
                        val = this.authUser.type === 'microsoft' ? 'msa' : 'mojang'
                        break
                    case 'user_properties': // 1.8.9 and below.
                        val = '{}'
                        break
                    case 'version_type':
                        val = this.vanillaManifest.type
                        break
                }
                if(val != null){
                    mcArgs[i] = val
                }
            }
        }

        // Autoconnect to the selected server.
        this._processAutoConnectArg(mcArgs)

        // Prepare game resolution
        if(ConfigManager.getFullscreen()){
            mcArgs.push('--fullscreen')
            mcArgs.push(true)
        } else {
            mcArgs.push('--width')
            mcArgs.push(ConfigManager.getGameWidth())
            mcArgs.push('--height')
            mcArgs.push(ConfigManager.getGameHeight())
        }
        
        // Mod List File Argument
        mcArgs.push('--modListFile')
        if(this._lteMinorVersion(9)) {
            mcArgs.push(path.basename(this.fmlDir))
        } else {
            mcArgs.push('absolute:' + this.fmlDir)
        }
        

        // LiteLoader
        if(this.usingLiteLoader){
            mcArgs.push('--modRepo')
            mcArgs.push(this.llDir)

            // Set first arg to liteloader tweak class
            mcArgs.unshift('com.mumfrey.liteloader.launch.LiteLoaderTweaker')
            mcArgs.unshift('--tweakClass')
        }

        return mcArgs
    }

    /**
     * Ensure that the classpath entries all point to jar files.
     * 
     * @param {Array.<String>} list Array of classpath entries.
     */
    _processClassPathList(list) {

        const ext = '.jar'
        const extLen = ext.length
        for(let i=0; i<list.length; i++) {
            const extIndex = list[i].indexOf(ext)
            if(extIndex > -1 && extIndex  !== list[i].length - extLen) {
                list[i] = list[i].substring(0, extIndex + extLen)
            }
        }

    }

    /**
     * Resolve the full classpath argument list for this process. This method will resolve all Mojang-declared
     * libraries as well as the libraries declared by the server. Since mods are permitted to declare libraries,
     * this method requires all enabled mods as an input
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the paths of each library required by this process.
     */
    classpathArg(mods, tempNativePath){
        let cpArgs = []

        if(!mcVersionAtLeast('1.17', this.server.rawServer.minecraftVersion) || this.usingFabricLoader) {
            // Add the version.jar to the classpath.
            // Must not be added to the classpath for Forge 1.17+.
            const version = this.vanillaManifest.id
            cpArgs.push(path.join(this.commonDir, 'versions', version, version + '.jar'))
        }
        

        if(this.usingLiteLoader){
            cpArgs.push(this.llPath)
        }

        // Resolve the Mojang declared libraries.
        const mojangLibs = this._resolveMojangLibraries(tempNativePath)

        // Resolve the server declared libraries.
        const servLibs = this._resolveServerLibraries(mods)

        // Merge libraries, server libs with the same
        // maven identifier will override the mojang ones.
        // Ex. 1.7.10 forge overrides mojang's guava with newer version.
        const finalLibs = {...mojangLibs, ...servLibs}
        cpArgs = cpArgs.concat(Object.values(finalLibs))

        this._processClassPathList(cpArgs)

        return cpArgs
    }

    /**
     * The folder every native library must be extracted into: the one the
     * manifest's -Djava.library.path names (26.x uses ${natives_directory}/java),
     * or the bare natives directory for older manifests.
     *
     * The manifest's other natives properties (SharedLibraryExtractPath,
     * jna.tmpdir, io.netty.native.workdir) are scratch folders those libraries
     * write into when they unpack natives from the classpath themselves. Nothing
     * is ever loaded from them, so extracting there leaves lwjgl.dll unfindable
     * (issue #4).
     *
     * @param {string} tempNativePath The ${natives_directory} for this launch.
     * @returns {string} The folder java.library.path resolves to.
     */
    _nativeLibraryDir(tempNativePath){
        const marker = '${natives_directory}'
        const prefix = '-Djava.library.path='
        for(const arg of this.vanillaManifest.arguments?.jvm ?? []){
            const value = typeof arg === 'string' ? arg : arg?.value
            if(typeof value === 'string' && value.startsWith(prefix + marker)){
                return path.join(tempNativePath, value.substring(prefix.length + marker.length))
            }
        }
        return tempNativePath
    }

    /**
     * Resolve the libraries defined by Mojang's version data. This method will also extract
     * native libraries and point to the correct location for its classpath.
     *
     * TODO - clean up function
     *
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {{[id: string]: string}} An object containing the paths of each library mojang declares.
     */
    _resolveMojangLibraries(tempNativePath){
        const nativesRegex = /.+:natives-([^-]+)(?:-(.+))?/
        const libs = {}

        const libArr = this.vanillaManifest.libraries
        fs.ensureDirSync(tempNativePath)
        const extractDir = this._nativeLibraryDir(tempNativePath)
        fs.ensureDirSync(extractDir)
        logger.info('Extracting natives to', extractDir)
        for(let i=0; i<libArr.length; i++){
            const lib = libArr[i]
            if(isLibraryCompatible(lib.rules, lib.natives)){

                // Pre-1.19 has a natives object.
                if(lib.natives != null) {
                    // Extract the native library.
                    const exclusionArr = lib.extract != null ? lib.extract.exclude : ['META-INF/']
                    const classifier = lib.natives[getMojangOS()]?.replace('${arch}', process.arch.replace('x', ''))
                    const artifact = classifier == null ? null : lib.downloads?.classifiers?.[classifier]
                    // Rules can let a library through while its natives object
                    // names no classifier for this OS. Nothing to extract: skip it
                    // instead of reading .path off undefined and crashing the launch.
                    if(artifact == null){
                        logger.warn(`Library ${lib.name} has no classifier for this OS in the version manifest, skipping.`)
                        continue
                    }

                    // Location of native zip.
                    const to = path.join(this.libPath, artifact.path)


                    let zip = new AdmZip(to)
                    let zipEntries = zip.getEntries()

                    // Unzip the native zip.
                    for(let i=0; i<zipEntries.length; i++){
                        const fileName = zipEntries[i].entryName

                        let shouldExclude = false

                        // Exclude noted files.
                        exclusionArr.forEach(function(exclusion){
                            if(fileName.indexOf(exclusion) > -1){
                                shouldExclude = true
                            }
                        })

                        // Extract the file. Synchronous: the JVM is spawned in
                        // this same tick, every native must already be on disk.
                        if(!shouldExclude){
                            try {
                                // Zip-slip guard: entry names are attacker-controlled if a
                                // natives jar is ever tampered — `..` segments, absolute
                                // paths, or backslashes must never reach path.join.
                                if(fileName.includes('..') || path.isAbsolute(fileName) || fileName.includes('\\')){
                                    logger.warn(`Skipping unsafe natives entry name: ${fileName}`)
                                    continue
                                }
                                const dest = path.join(extractDir, fileName)
                                fs.ensureDirSync(path.dirname(dest))
                                fs.writeFileSync(dest, zipEntries[i].getData())
                            } catch(err) {
                                logger.error('Error while extracting native library:', err)
                            }
                        }

                    }
                }
                // 1.19+ logic
                else if(lib.name.includes('natives-')) {

                    const regexTest = nativesRegex.exec(lib.name)
                    // const os = regexTest[1]
                    const arch = regexTest[2] ?? 'x64'

                    if(arch != process.arch) {
                        continue
                    }

                    // Extract the native library.
                    const exclusionArr = lib.extract != null ? lib.extract.exclude : ['META-INF/', '.git', '.sha1']
                    const artifact = lib.downloads?.artifact
                    if(artifact == null){
                        logger.warn(`Library ${lib.name} has no artifact in the version manifest, skipping.`)
                        continue
                    }

                    // Location of native zip.
                    const to = path.join(this.libPath, artifact.path)


                    let zip = new AdmZip(to)
                    let zipEntries = zip.getEntries()

                    // Unzip the native zip.
                    for(let i=0; i<zipEntries.length; i++){
                        if(zipEntries[i].isDirectory) {
                            continue
                        }

                        const fileName = zipEntries[i].entryName

                        let shouldExclude = false

                        // Exclude noted files.
                        exclusionArr.forEach(function(exclusion){
                            if(fileName.indexOf(exclusion) > -1){
                                shouldExclude = true
                            }
                        })

                        const extractName = fileName.includes('/') ? fileName.substring(fileName.lastIndexOf('/')) : fileName

                        // Extract the file. Synchronous: the JVM is spawned in
                        // this same tick, every native must already be on disk.
                        if(!shouldExclude){
                            try {
                                // Zip-slip guard: same guard as the pre-1.19 branch —
                                // entry names must never reach path.join unsanitised.
                                if(fileName.includes('..') || path.isAbsolute(fileName) || fileName.includes('\\')){
                                    logger.warn(`Skipping unsafe natives entry name: ${fileName}`)
                                    continue
                                }
                                fs.writeFileSync(path.join(extractDir, extractName), zipEntries[i].getData())
                            } catch(err) {
                                logger.error('Error while extracting native library:', err)
                            }
                        }

                    }
                }
                // No natives
                else {
                    const artifact = lib.downloads?.artifact
                    if(artifact == null){
                        logger.warn(`Library ${lib.name} has no artifact in the version manifest, skipping.`)
                        continue
                    }
                    const to = path.join(this.libPath, artifact.path)
                    const versionIndependentId = lib.name.substring(0, lib.name.lastIndexOf(':'))
                    libs[versionIndependentId] = to
                }
            }
        }

        return libs
    }

    /**
     * Resolve the libraries declared by this server in order to add them to the classpath.
     * This method will also check each enabled mod for libraries, as mods are permitted to
     * declare libraries.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @returns {{[id: string]: string}} An object containing the paths of each library this server requires.
     */
    _resolveServerLibraries(mods){
        const mdls = this.server.modules
        let libs = {}

        // Locate Forge/Fabric/Libraries
        for(let mdl of mdls){
            const type = mdl.rawModule.type
            if(type === Type.ForgeHosted || type === Type.Fabric || type === Type.Library){
                libs[mdl.getVersionlessMavenIdentifier()] = mdl.getPath()
                if(mdl.subModules.length > 0){
                    const res = this._resolveModuleLibraries(mdl)
                    libs = {...libs, ...res}
                }
            }
        }

        //Check for any libraries in our mod list.
        for(let i=0; i<mods.length; i++){
            if(mods[i].subModules != null && mods[i].subModules.length > 0){
                const res = this._resolveModuleLibraries(mods[i])
                libs = {...libs, ...res}
            }
        }

        return libs
    }

    /**
     * Recursively resolve the path of each library required by this module.
     * 
     * @param {Object} mdl A module object from the server distro index.
     * @returns {{[id: string]: string}} An object containing the paths of each library this module requires.
     */
    _resolveModuleLibraries(mdl){
        if(mdl.subModules.length === 0){
            return {}
        }
        let libs = {}
        for(let sm of mdl.subModules){
            if(sm.rawModule.type === Type.Library){

                if(sm.rawModule.classpath ?? true) {
                    libs[sm.getVersionlessMavenIdentifier()] = sm.getPath()
                }
            }
            // If this module has submodules, we need to resolve the libraries for those.
            // To avoid unnecessary recursive calls, base case is checked here.
            if(mdl.subModules.length > 0){
                const res = this._resolveModuleLibraries(sm)
                libs = {...libs, ...res}
            }
        }
        return libs
    }

}

module.exports = ProcessBuilder