const fs        = require('fs-extra')
const path      = require('path')
const { shell } = require('electron')

// Group #1: File Name (without .disabled, if any)
// Group #2: File Extension (jar, zip, or litemod)
// Group #3: If it is disabled (if string 'disabled' is present)
const MOD_REGEX = /^(.+(jar|zip|litemod))(?:\.(disabled))?$/
const DISABLED_EXT = '.disabled'

const SHADER_REGEX = /^(.+)\.zip$/
const SHADER_OPTION = /shaderPack=(.+)/
const SHADER_DIR = 'shaderpacks'
const SHADER_CONFIG = 'optionsshaders.txt'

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
            if(match != null){
                modsDiscovered.push({
                    fullName: match[0],
                    name: match[1],
                    ext: match[2],
                    disabled: match[3] != null
                })
            }
        }
        for(let file of verCandidates){
            const match = MOD_REGEX.exec(file)
            if(match != null){
                modsDiscovered.push({
                    fullName: path.join(version, match[0]),
                    name: match[1],
                    ext: match[2],
                    disabled: match[3] != null
                })
            }
        }
    }
    return modsDiscovered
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
function copyDropinFiles(srcPaths, names, destDir, nameRegex) {

    exports.validateDir(destDir)

    const added = []
    const skipped = []

    for(let i = 0; i < srcPaths.length; i++) {
        const srcPath = srcPaths[i]
        const name = names[i]
        const destPath = typeof name === 'string' ? path.join(destDir, name) : null
        if(nameRegex.exec(name) == null) {
            skipped.push({ name, srcPath, destPath, reason: 'Unsupported file type.' })
        } else if(destPath != null && fs.existsSync(destPath)) {
            skipped.push({ name, srcPath, destPath, reason: 'A file with this name already exists.' })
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
 *
 * @param {string[]} srcPaths Absolute paths of the files to add.
 * @param {string[]} names The file names matching each source path.
 * @param {string} modsDir The path to the mods directory.
 *
 * @returns {{added: {name: string, srcPath: string, destPath: string}[], skipped: {name: string, srcPath: string, destPath: string, reason: string}[]}}
 * Per-file outcome: mods copied and mods skipped with a reason.
 */
exports.addDropinMods = function(srcPaths, names, modsdir) {
    return copyDropinFiles(srcPaths, names, modsdir, MOD_REGEX)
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
            if(match != null){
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
 * Read the optionsshaders.txt file to locate the current
 * enabled pack. If the file does not exist, OFF is returned.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * 
 * @returns {string} The file name of the enabled shaderpack.
 */
exports.getEnabledShaderpack = function(instanceDir){
    exports.validateDir(instanceDir)

    const optionsShaders = path.join(instanceDir, SHADER_CONFIG)
    if(fs.existsSync(optionsShaders)){
        const buf = fs.readFileSync(optionsShaders, {encoding: 'utf-8'})
        const match = SHADER_OPTION.exec(buf)
        if(match != null){
            return match[1]
        } else {
            console.warn('WARNING: Shaderpack regex failed.')
        }
    }
    return 'OFF'
}

/**
 * Set the enabled shaderpack.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * @param {string} pack the file name of the shaderpack.
 */
exports.setEnabledShaderpack = function(instanceDir, pack){
    exports.validateDir(instanceDir)

    const optionsShaders = path.join(instanceDir, SHADER_CONFIG)
    let buf
    if(fs.existsSync(optionsShaders)){
        buf = fs.readFileSync(optionsShaders, {encoding: 'utf-8'})
        buf = buf.replace(SHADER_OPTION, `shaderPack=${pack}`)
    } else {
        buf = `shaderPack=${pack}`
    }
    fs.writeFileSync(optionsShaders, buf, {encoding: 'utf-8'})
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