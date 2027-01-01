const fs        = require('fs-extra')
const path      = require('path')
const { shell } = require('electron')
const ModJar    = require('./modjar')

// Group #1: File Name (without .disabled, if any)
// Group #2: File Extension (jar, zip, or litemod)
// Group #3: If it is disabled (if string 'disabled' is present)
const MOD_REGEX = /^(.+(jar|zip|litemod))(?:\.(disabled))?$/
const DISABLED_EXT = '.disabled'

const SHADER_REGEX = /^(.+)\.zip$/
const SHADER_DIR = 'shaderpacks'
// Iris (the shader loader in the pack) reads config/iris.properties, not
// the root-level text file the OptiFine loader used.
const SHADER_CONFIG_DIR = 'config'
const SHADER_CONFIG = 'iris.properties'

/**
 * Versionless maven ids of mods that can load shaderpacks. When none of
 * these is enabled the Shaderpacks settings section is hidden: picking a
 * pack would have no effect in game.
 */
exports.SHADER_LOADER_IDS = ['com.modrinth:iris']

function shaderConfigPath(instanceDir){
    return path.join(instanceDir, SHADER_CONFIG_DIR, SHADER_CONFIG)
}

function readShaderConfigEntries(instanceDir){
    const entries = new Map()
    const configPath = shaderConfigPath(instanceDir)
    if(fs.existsSync(configPath)){
        for(const line of fs.readFileSync(configPath, {encoding: 'utf-8'}).split(/\r?\n/)){
            const eq = line.indexOf('=')
            if(eq > 0){
                entries.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim())
            }
        }
    }
    return entries
}

/**
 * Whether any shader-loader mod is enabled for a server.
 *
 * A loader counts as active when it is required, when the player's mod
 * configuration enables it, or (with no stored preference) when its
 * distribution default enables it. Mirrors the checked state the Mods
 * tab renders in parseModulesForUI.
 *
 * @param {Object[]} modules Helios/hydrated module objects (recursive via subModules).
 * @param {Object} modMods The server's stored mod preferences, keyed by versionless id.
 * @returns {boolean} True when a shader loader will be loaded by the game.
 */
exports.isShaderLoaderActive = function(modules, modMods){
    if(!Array.isArray(modules)){
        return false
    }
    for(const mdl of modules){
        if(mdl == null){
            continue
        }
        let versionlessId = null
        if(typeof mdl.getVersionlessMavenIdentifier === 'function'){
            versionlessId = mdl.getVersionlessMavenIdentifier()
        } else if(typeof mdl.versionlessId === 'string'){
            versionlessId = mdl.versionlessId
        } else if(mdl.rawModule != null && typeof mdl.rawModule.id === 'string'){
            versionlessId = mdl.rawModule.id.split(':').slice(0, 2).join(':')
        }
        const required = typeof mdl.getRequired === 'function' ? mdl.getRequired() : mdl.required
        const conf = modMods != null && versionlessId != null ? modMods[versionlessId] : undefined

        if(versionlessId != null && exports.SHADER_LOADER_IDS.includes(versionlessId)){
            if(required != null && required.value === true){
                return true
            }
            const val = conf != null && typeof conf === 'object' ? conf.value : conf
            if(val === true){
                return true
            }
            if(conf === undefined && required != null && required.def === true){
                return true
            }
        }

        const childMods = conf != null && typeof conf === 'object' ? conf.mods : undefined
        if(exports.isShaderLoaderActive(mdl.subModules, childMods)){
            return true
        }
    }
    return false
}

/**
 * Validate that the given directory exists. If not, it is
 * created.
 * 
 * @param {string} modsDir The path to the mods directory.
 */
exports.validateDir = function(dir) {
    fs.ensureDirSync(dir)
}

/**
 * Scan for drop-in mods in both the mods folder and version
 * safe mods folder.
 * 
 * @param {string} modsDir The path to the mods directory.
 * @param {string} version The minecraft version of the server configuration.
 * 
 * @returns {{fullName: string, name: string, ext: string, disabled: boolean}[]}
 * An array of objects storing metadata about each discovered mod.
 */
exports.scanForDropinMods = function(modsDir, version) {
    const modsDiscovered = []
    if(fs.existsSync(modsDir)){
        let modCandidates = fs.readdirSync(modsDir)
        let verCandidates = []
        const versionDir = path.join(modsDir, version)
        if(fs.existsSync(versionDir)){
            verCandidates = fs.readdirSync(versionDir)
        }
        for(let file of modCandidates){
            const match = MOD_REGEX.exec(file)
            const modPath = path.join(modsDir, file)
            if(match != null && isRegularFile(modPath)){
                modsDiscovered.push(describeDropinMod(modPath, {
                    fullName: match[0],
                    name: match[1],
                    ext: match[2],
                    disabled: match[3] != null
                }))
            }
        }
        for(let file of verCandidates){
            const match = MOD_REGEX.exec(file)
            const modPath = path.join(versionDir, file)
            if(match != null && isRegularFile(modPath)){
                modsDiscovered.push(describeDropinMod(modPath, {
                    fullName: path.join(version, match[0]),
                    name: match[1],
                    ext: match[2],
                    disabled: match[3] != null
                }))
            }
        }
    }
    return modsDiscovered
}

function isRegularFile(filePath){
    try {
        return fs.statSync(filePath).isFile()
    } catch(_err){
        return false
    }
}

/**
 * Add file size and, for jars, the metadata the Mods list shows
 * (display name and version). Unreadable or metadata-less jars still
 * appear in the list; only adding them performs strict validation.
 *
 * @param {string} modPath Full path of the file in the mods folder.
 * @param {Object} base The scan entry built from the file name.
 * @returns {Object} The enriched entry.
 */
function describeDropinMod(modPath, base){
    const entry = Object.assign({}, base)
    try {
        entry.fileSize = fs.statSync(modPath).size
    } catch(_err){
        entry.fileSize = null
    }
    entry.modName = null
    entry.version = null
    entry.loader = null
    if(base.ext === 'jar'){
        const meta = ModJar.readJarMetadata(modPath)
        if(meta.ok){
            entry.modName = meta.name || null
            entry.version = meta.version || null
            entry.loader = meta.loader || null
        }
    }
    return entry
}

function sourceIsNotFile(srcPath){
    try {
        return !fs.statSync(srcPath).isFile()
    } catch(_err){
        // Missing sources fall through to the copy attempt, which
        // reports its own per-file error.
        return false
    }
}

/**
 * Copy dropped-in files into a destination directory, one file at a
 * time. Player-owned originals are never moved or deleted, an existing
 * destination file is never overwritten, and one bad file does not
 * abort the rest of the batch.
 *
 * @param {string[]} srcPaths Absolute paths of the files to add.
 * @param {string[]} names The file names matching each source path.
 * @param {string} destDir The destination directory.
 * @param {RegExp} nameRegex Extension filter for acceptable names.
 *
 * @returns {{added: {name: string, srcPath: string, destPath: string}[], skipped: {name: string, srcPath: string, destPath: string, reason: string}[]}}
 * Per-file outcome: files copied and files skipped with a reason.
 */
function copyDropinFiles(srcPaths, names, destDir, nameRegex, validate) {

    exports.validateDir(destDir)

    const added = []
    const skipped = []

    for(let i = 0; i < srcPaths.length; i++) {
        const srcPath = srcPaths[i]
        const name = names[i]
        const destPath = typeof name === 'string' ? path.join(destDir, name) : null
        const refusal = nameRegex.exec(name) == null || destPath == null || fs.existsSync(destPath) || sourceIsNotFile(srcPath)
            ? null
            : (typeof validate === 'function' ? validate(srcPath, name) : null)
        if(nameRegex.exec(name) == null) {
            skipped.push({ name, srcPath, destPath, reason: 'Unsupported file type.' })
        } else if(destPath != null && fs.existsSync(destPath)) {
            skipped.push({ name, srcPath, destPath, reason: 'A file with this name already exists.' })
        } else if(sourceIsNotFile(srcPath)) {
            skipped.push({ name, srcPath, destPath, reason: 'Source is not a file.' })
        } else if(refusal != null) {
            skipped.push({ name, srcPath, destPath, reason: refusal })
        } else {
            try {
                fs.copySync(srcPath, destPath, { overwrite: false })
                added.push({ name, srcPath, destPath })
            } catch(err) {
                skipped.push({ name, srcPath, destPath, reason: err.message })
            }
        }
    }

    return { added, skipped }

}

/**
 * Add dropin mods.
 *
 * Runs in the main process; the renderer hands over the absolute source
 * paths it resolved for the dropped files (webUtils.getPathForFile).
 * Files are copied, never moved, so the player's originals stay put.
 * Each jar is validated against the profile's loader and game version
 * before it is copied; an incompatible jar is skipped with a readable
 * reason and never lands in the mods folder.
 *
 * @param {string[]} srcPaths Absolute paths of the files to add.
 * @param {string[]} names The file names matching each source path.
 * @param {string} modsDir The path to the mods directory.
 * @param {{loader?: string, minecraftVersion?: string}} [options] Profile facts used for validation.
 *
 * @returns {{added: {name: string, srcPath: string, destPath: string}[], skipped: {name: string, srcPath: string, destPath: string, reason: string}[]}}
 * Per-file outcome: mods copied and mods skipped with a reason.
 */
exports.addDropinMods = function(srcPaths, names, modsdir, options = {}) {
    const target = {
        loader: options.loader || 'fabric',
        minecraftVersion: options.minecraftVersion
    }
    return copyDropinFiles(srcPaths, names, modsdir, MOD_REGEX, (srcPath) => {
        const verdict = ModJar.checkJarCompatibility(srcPath, target)
        return verdict.ok ? null : `Incompatible mod: ${verdict.reason}`
    })
}

/**
 * Delete a drop-in mod from the file system.
 *
 * @param {string} modsDir The path to the mods directory.
 * @param {string} fullName The fullName of the discovered mod to delete.
 *
 * @returns {Promise.<boolean>} True if the mod was deleted, otherwise false.
 */
exports.deleteDropinMod = async function(modsDir, fullName){

    try {
        await shell.trashItem(path.join(modsDir, fullName))
        return true
    } catch (error) {
        shell.beep()
        console.error('Error deleting drop-in mod.', error)
        return false
    }

}

/**
 * Toggle a discovered mod on or off. This is achieved by either 
 * adding or disabling the .disabled extension to the local file.
 * 
 * @param {string} modsDir The path to the mods directory.
 * @param {string} fullName The fullName of the discovered mod to toggle.
 * @param {boolean} enable Whether to toggle on or off the mod.
 * 
 * @returns {Promise.<void>} A promise which resolves when the mod has
 * been toggled. If an IO error occurs the promise will be rejected.
 */
exports.toggleDropinMod = function(modsDir, fullName, enable){
    return new Promise((resolve, reject) => {
        const disabled = fullName.endsWith(DISABLED_EXT)
        if(enable === !disabled){
            reject(new Error(`${fullName} is already ${enable ? 'enabled' : 'disabled'}.`))
            return
        }
        const oldPath = path.join(modsDir, fullName)
        const newPath = path.join(modsDir, enable ? fullName.slice(0, -DISABLED_EXT.length) : fullName + DISABLED_EXT)

        if(fs.existsSync(newPath)){
            reject(new Error(`${path.basename(newPath)} already exists.`))
            return
        }

        fs.rename(oldPath, newPath, (err) => {
            if(err){
                reject(err)
            } else {
                resolve()
            }
        })
    })
}

/**
 * Check if a drop-in mod is enabled.
 * 
 * @param {string} fullName The fullName of the discovered mod to toggle.
 * @returns {boolean} True if the mod is enabled, otherwise false.
 */
exports.isDropinModEnabled = function(fullName){
    return !fullName.endsWith(DISABLED_EXT)
}

/**
 * Scan for shaderpacks inside the shaderpacks folder.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * 
 * @returns {{fullName: string, name: string}[]}
 * An array of objects storing metadata about each discovered shaderpack.
 */
exports.scanForShaderpacks = function(instanceDir){
    const shaderDir = path.join(instanceDir, SHADER_DIR)
    const packsDiscovered = [{
        fullName: 'OFF',
        name: 'Off (Default)'
    }]
    if(fs.existsSync(shaderDir)){
        let modCandidates = fs.readdirSync(shaderDir)
        for(let file of modCandidates){
            const match = SHADER_REGEX.exec(file)
            if(match != null && isRegularFile(path.join(shaderDir, file))){
                packsDiscovered.push({
                    fullName: match[0],
                    name: match[1]
                })
            }
        }
    }
    return packsDiscovered
}

/**
 * Read config/iris.properties to locate the current enabled pack.
 * Shaders disabled in the file (or no file at all) means OFF.
 *
 * @param {string} instanceDir The path to the server instance directory.
 *
 * @returns {string} The file name of the enabled shaderpack, or 'OFF'.
 */
exports.getEnabledShaderpack = function(instanceDir){
    exports.validateDir(instanceDir)

    const entries = readShaderConfigEntries(instanceDir)
    if(entries.get('enableShaders') === 'false'){
        return 'OFF'
    }
    const pack = entries.get('shaderPack')
    return pack != null && pack.length > 0 ? pack : 'OFF'
}

/**
 * Set the enabled shaderpack in config/iris.properties, preserving
 * every other key the file already holds. 'OFF' only disables shaders
 * (enableShaders=false); the chosen pack name stays in the file so
 * re-enabling restores it. Player shaderpack files are never touched.
 *
 * @param {string} instanceDir The path to the server instance directory.
 * @param {string} pack the file name of the shaderpack, or 'OFF'.
 */
exports.setEnabledShaderpack = function(instanceDir, pack){
    exports.validateDir(instanceDir)
    const configDir = path.join(instanceDir, SHADER_CONFIG_DIR)
    exports.validateDir(configDir)
    const configPath = shaderConfigPath(instanceDir)

    const updates = new Map()
    updates.set('enableShaders', pack === 'OFF' ? 'false' : 'true')
    if(pack !== 'OFF'){
        updates.set('shaderPack', pack)
    }

    let eol = '\n'
    let lines = []
    if(fs.existsSync(configPath)){
        const buf = fs.readFileSync(configPath, {encoding: 'utf-8'})
        eol = buf.includes('\r\n') ? '\r\n' : '\n'
        lines = buf.split(/\r?\n/)
        // A trailing newline shows up as a final empty entry; dropping
        // it here and re-adding below keeps exactly one terminator.
        if(lines.length > 0 && lines[lines.length - 1] === ''){
            lines.pop()
        }
    }

    const seen = new Set()
    lines = lines.map(line => {
        const eq = line.indexOf('=')
        const key = eq > 0 ? line.slice(0, eq).trim() : null
        if(key != null && updates.has(key)){
            seen.add(key)
            return `${key}=${updates.get(key)}`
        }
        return line
    })
    for(const [key, value] of updates){
        if(!seen.has(key)){
            lines.push(`${key}=${value}`)
        }
    }

    const tmpPath = configPath + '.tmp'
    try {
        fs.writeFileSync(tmpPath, lines.join(eol) + eol, {encoding: 'utf-8'})
        try {
            fs.renameSync(tmpPath, configPath)
        } catch(_err){
            // Windows refuses the rename while another process (often an
            // antivirus scan) holds iris.properties open. A direct write
            // still beats losing the change.
            fs.writeFileSync(configPath, lines.join(eol) + eol, {encoding: 'utf-8'})
            try { fs.removeSync(tmpPath) } catch(_e){ /* best effort */ }
        }
    } finally {
        if(fs.existsSync(tmpPath)){
            try { fs.removeSync(tmpPath) } catch(_e){ /* best effort */ }
        }
    }
}

/**
 * Add shaderpacks.
 *
 * Runs in the main process; see addDropinMods for the source-path contract.
 * Files are copied, never moved, so the player's originals stay put.
 *
 * @param {string[]} srcPaths Absolute paths of the files to add.
 * @param {string[]} names The file names matching each source path.
 * @param {string} instanceDir The path to the server instance directory.
 *
 * @returns {{added: {name: string, srcPath: string, destPath: string}[], skipped: {name: string, srcPath: string, destPath: string, reason: string}[]}}
 * Per-file outcome: shaderpacks copied and shaderpacks skipped with a reason.
 */
exports.addShaderpacks = function(srcPaths, names, instanceDir) {
    return copyDropinFiles(srcPaths, names, path.join(instanceDir, SHADER_DIR), SHADER_REGEX)
}