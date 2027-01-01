/**
 * optionspreset.js - the shared low-end graphics preset (plan P2/W2).
 *
 * Two features write the same settings into an instance's options.txt:
 *
 *   - first launch on a weak PC (processbuilder): create options.txt only
 *     when it does not exist yet, so a player's own file is never touched;
 *   - Safe Mode (crashguard): merge the preset on top of the player's file,
 *     keeping byte-exact backups of what was there, and restore them when
 *     the player leaves Safe Mode.
 *
 * Shaders are not an options.txt key. Iris reads config/iris.properties, so
 * "shaders off" goes through DropinModUtil.setEnabledShaderpack(..., 'OFF')
 * (the same writer the Shaderpacks settings use) and is backed up/restored
 * with the options file.
 *
 * Weak-PC rule: the launcher has no GPU-class probe yet, so it uses the
 * hardware bar plan 6c already defines (16 GB+ RAM and 6+ cores = strong),
 * inverted. An 8 GB integrated-graphics PC is weak; a 16 GB iGPU laptop is
 * not detected until a GPU probe exists. Unknown figures count as weak.
 */
const fs   = require('fs-extra')
const path = require('path')

const HardwareTuning = require('./hardwaretuning')

const OPTIONS_FILE = 'options.txt'
const SHADER_CONFIG_DIR = 'config'
const SHADER_CONFIG_FILE = 'iris.properties'
const SAFE_MODE_DIR = '.romanica-safe-mode'
const SAFE_MODE_STATE = 'state.json'
const SAFE_MODE_OPTIONS_BACKUP = 'options.txt'
const SAFE_MODE_SHADER_BACKUP = 'iris.properties'

/**
 * The weak-PC graphics preset, in the order it is appended to a new file.
 *
 * Since 26.x the old graphicsMode key is gone: options.txt carries a
 * graphicsPreset name plus the individual settings it used to imply. The
 * keys and serialized values below were read from the 26.3 and 26.4 client
 * jars (net.minecraft.client.Options and GraphicsPreset); the key lists the
 * tests check them against are in test/data/mc-options/.
 *
 * graphicsPreset is "custom" on purpose: the game applies the stored preset
 * over the individual keys at startup (Minecraft's constructor calls
 * applyGraphicsPreset), and CUSTOM is the only preset whose apply() is a
 * no-op, so "custom" is what keeps these individual values from being
 * overwritten on load. Enum values are quoted strings, exactly as the game
 * writes them (graphicsPreset:"fancy", renderClouds:"true").
 *
 * The individual keys are the game's Fast-preset values, except render
 * distance, simulation distance and particles, which stay at the launcher's
 * stricter weak-PC choices. improvedFog is not written: it only exists in
 * 26.4, and the preset must stay valid on every supported version.
 */
const LOW_END_OPTIONS = Object.freeze({
    graphicsPreset: '"custom"',
    renderDistance: '6',            // int 2..32; the game's Fast uses 8
    simulationDistance: '5',        // int 5..16; 5 is the release minimum
    particles: '2',                 // 0=ALL, 1=DECREASED, 2=MINIMAL
    entityShadows: 'false',
    ao: 'false',
    biomeBlendRadius: '1',          // int 0..7
    cutoutLeaves: 'false',
    improvedTransparency: 'false',
    mipmapLevels: '2',              // int 0..4
    entityDistanceScaling: '0.75',  // 0.5..5.0
    renderClouds: '"fast"',         // "false"=off, "fast", "true"=fancy
    cloudRange: '32',               // int 2..128
    weatherRadius: '5',             // int 3..10
    maxAnisotropyBit: '1',          // int 1..3
    textureFiltering: '0',          // 0=NONE, 1=RGSS, 2=ANISOTROPIC
    prioritizeChunkUpdates: '0'     // 0=NONE, 1=PLAYER_AFFECTED, 2=NEARBY
})

/**
 * Whether this PC counts as weak for the first-launch preset. Takes bytes
 * (what os.totalmem() returns) so a caller cannot pass the wrong unit;
 * HardwareTuning works in megabytes.
 *
 * @param {number} totalBytes Total physical RAM in bytes.
 * @param {number} cpuCount Logical CPU cores.
 * @returns {boolean} True when the PC is below the plan's strong bar.
 */
function isWeakHardware(totalBytes, cpuCount){
    const totalMB = Math.floor(Number(totalBytes) / (1024 * 1024))
    return !HardwareTuning.isStrongHardware(totalMB, cpuCount)
}

/**
 * The options.txt path of an instance.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {string}
 */
function optionsPath(instanceDir){
    return path.join(instanceDir, OPTIONS_FILE)
}

/**
 * The Iris config path of an instance.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {string}
 */
function shaderConfigPath(instanceDir){
    return path.join(instanceDir, SHADER_CONFIG_DIR, SHADER_CONFIG_FILE)
}

/**
 * Whether a path is an existing regular file.
 *
 * @param {string} target The path.
 * @returns {boolean}
 */
function isFile(target){
    try {
        return fs.statSync(target).isFile()
    } catch(_err) {
        return false
    }
}

/**
 * Merge key/value entries into an options.txt body.
 *
 * Existing keys are rewritten in place, missing keys are appended, and
 * every other line keeps its position. Every occurrence of a managed key
 * is rewritten: the game reads the last one, so leaving a later duplicate
 * with the old value would silently undo the preset. The file's dominant
 * line ending and whether it ended with one are preserved; an empty body
 * gets a trailing newline. Pure, so the merge rules are unit-tested without
 * a filesystem.
 *
 * @param {string} text The current options.txt content.
 * @param {Object|Array.<Array.<string>>} entries Key/value entries.
 * @returns {string} The merged content.
 */
function mergeOptions(text, entries){
    const pairs = Array.isArray(entries) ? entries : Object.entries(entries)
    const src = text == null ? '' : String(text)
    if(pairs.length === 0){
        return src
    }
    if(src.length === 0){
        return pairs.map(([key, value]) => `${key}:${value}`).join('\n') + '\n'
    }

    // Dominant line ending: used for lines the merge replaces or appends.
    const crlfCount = (src.match(/\r\n/g) || []).length
    const lfCount = (src.match(/(?<!\r)\n/g) || []).length
    const dominant = (crlfCount > 0 && crlfCount >= lfCount) ? '\r\n' : '\n'

    // Split into lines while keeping each line's own terminator, so untouched
    // lines keep their original bytes (including mixed endings).
    const segments = []
    let current = ''
    let i = 0
    const n = src.length
    while(i < n){
        const ch = src[i]
        if(ch === '\r'){
            if(i + 1 < n && src[i + 1] === '\n'){
                segments.push({ content: current, eol: '\r\n' })
                current = ''
                i += 2
            } else {
                segments.push({ content: current, eol: '\r' })
                current = ''
                i += 1
            }
        } else if(ch === '\n'){
            segments.push({ content: current, eol: '\n' })
            current = ''
            i += 1
        } else {
            current += ch
            i += 1
        }
    }
    if(src.length > 0 && (current.length > 0 || segments.length === 0)){
        segments.push({ content: current, eol: '' })
    }

    const trailing = segments.length > 0 && segments[segments.length - 1].eol !== ''

    const remaining = new Map(pairs)
    const seen = new Set()
    const merged = []

    for(const seg of segments){
        const colon = seg.content.indexOf(':')
        if(colon > 0){
            const key = seg.content.slice(0, colon)
            if(remaining.has(key)){
                seen.add(key)
                const eol = (trailing || merged.length < segments.length - 1) ? dominant : ''
                merged.push({ content: `${key}:${remaining.get(key)}`, eol })
                continue
            }
        }
        merged.push({ content: seg.content, eol: seg.eol })
    }

    // Append missing keys.
    const missing = [...remaining.keys()].filter(key => !seen.has(key))
    if(missing.length > 0){
        // Ensure a separator before the first appended line.
        if(merged.length > 0 && merged[merged.length - 1].eol === ''){
            merged[merged.length - 1].eol = dominant
        }
        for(let idx = 0; idx < missing.length; idx++){
            const key = missing[idx]
            const isLast = idx === missing.length - 1
            const eol = (trailing || !isLast) ? dominant : ''
            merged.push({ content: `${key}:${remaining.get(key)}`, eol })
        }
    }

    return merged.map(s => s.content + s.eol).join('')
}

/**
 * Write an options.txt only when the instance has none.
 *
 * An existing file is not even read: no merge, no newline fix, no rewrite.
 *
 * @param {string} instanceDir The instance directory.
 * @param {Object|Array.<Array.<string>>} entries Key/value entries.
 * @returns {{wrote: boolean}} Whether the file was created.
 */
function writeIfMissing(instanceDir, entries = LOW_END_OPTIONS){
    const target = optionsPath(instanceDir)
    if(fs.existsSync(target)){
        return { wrote: false }
    }
    fs.ensureDirSync(instanceDir)
    fs.writeFileSync(target, mergeOptions('', entries), 'UTF-8')
    return { wrote: true }
}

/**
 * Whether Iris would load a shader for this instance. No config, an
 * explicit enableShaders=false, or an unreadable file (Windows lock,
 * permissions) means off: this runs on the crash path and must never
 * throw the overlay away.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {boolean}
 */
function shadersEnabled(instanceDir){
    const target = shaderConfigPath(instanceDir)
    if(!isFile(target)){
        return false
    }
    try {
        const text = fs.readFileSync(target, 'UTF-8')
        return !/^\s*enableShaders\s*=\s*false\s*$/m.test(text)
    } catch(_err) {
        return false
    }
}

/**
 * Turn shaders off through the existing Iris config writer.
 *
 * @param {string} instanceDir The instance directory.
 */
function setShadersOff(instanceDir){
    // Lazy: dropinmodutil requires electron, and the pure merge tests must
    // stay loadable under plain node.
    const DropinModUtil = require('./dropinmodutil')
    DropinModUtil.setEnabledShaderpack(instanceDir, 'OFF')
}

/**
 * Turn shaders off only when Iris has no config yet (first launch).
 *
 * @param {string} instanceDir The instance directory.
 * @returns {{wrote: boolean}} Whether the config was created.
 */
function disableShadersIfUnset(instanceDir){
    if(fs.existsSync(shaderConfigPath(instanceDir))){
        return { wrote: false }
    }
    setShadersOff(instanceDir)
    return { wrote: true }
}

/**
 * Apply the weak-PC preset on a first launch.
 *
 * Only runs when options.txt is missing: that is the "first launch" the
 * issue defines, and it is what keeps a returning player's file sacred.
 * The shader config is written only when it is missing too.
 *
 * @param {string} instanceDir The instance directory.
 * @param {Object} opts
 * @param {boolean} opts.weak Whether this PC counts as weak.
 * @returns {{wroteOptions: boolean, wroteShaders: boolean}}
 */
function applyFirstLaunch(instanceDir, opts = {}){
    if(opts.weak !== true || fs.existsSync(optionsPath(instanceDir))){
        return { wroteOptions: false, wroteShaders: false }
    }
    const options = writeIfMissing(instanceDir)
    const shaders = disableShadersIfUnset(instanceDir)
    return { wroteOptions: options.wrote, wroteShaders: shaders.wrote }
}

/**
 * Write a file through a temp sibling so a failed write cannot truncate the
 * original (antivirus scans are the common Windows failure).
 *
 * @param {string} target The destination path.
 * @param {string} content The new content.
 */
function writePreservingOnError(target, content){
    const tmp = `${target}.romanica-tmp`
    fs.ensureDirSync(path.dirname(target))
    fs.writeFileSync(tmp, content, 'UTF-8')
    try {
        fs.renameSync(tmp, target)
    } catch(err) {
        try { fs.removeSync(tmp) } catch(_err) { /* best effort */ }
        throw err
    }
}

/**
 * Safe Mode state directory of an instance.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {string}
 */
function safeModeDir(instanceDir){
    return path.join(instanceDir, SAFE_MODE_DIR)
}

/**
 * Read the Safe Mode marker, telling a missing marker apart from one that
 * exists but cannot be parsed. A corrupt marker (a crash or power loss
 * during the plain state write) must never read as "inactive": the next
 * apply would then back up the preset over the player's originals.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {{state: Object|null, corrupt: boolean}} The parsed state, and
 *     whether the file exists but is unusable.
 */
function readSafeModeMarker(instanceDir){
    const statePath = path.join(safeModeDir(instanceDir), SAFE_MODE_STATE)
    if(!isFile(statePath)){
        return { state: null, corrupt: false }
    }
    try {
        const state = JSON.parse(fs.readFileSync(statePath, 'UTF-8'))
        if(state != null && typeof state === 'object' && !Array.isArray(state)){
            return { state, corrupt: false }
        }
        return { state: null, corrupt: true }
    } catch(_err) {
        return { state: null, corrupt: true }
    }
}

/**
 * The state a Safe Mode directory implies when state.json is unusable.
 * An existing backup means the player's file existed. A missing one cannot
 * prove either way, so it is recorded as absent; restore only deletes a
 * file that is still exactly what Safe Mode wrote, so that guess can never
 * remove player content.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {{version: number, appliedAt: string, optionsExisted: boolean, shaderExisted: boolean}}
 */
function stateFromBackups(instanceDir){
    const dir = safeModeDir(instanceDir)
    return {
        version: 1,
        appliedAt: new Date().toISOString(),
        optionsExisted: isFile(path.join(dir, SAFE_MODE_OPTIONS_BACKUP)),
        shaderExisted: isFile(path.join(dir, SAFE_MODE_SHADER_BACKUP))
    }
}

/**
 * Whether Safe Mode has a backup waiting to be restored for an instance.
 * A corrupt marker counts as active: the preset may already be applied and
 * restore must be offered to get the player's files back.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {boolean}
 */
function isSafeModeActive(instanceDir){
    const marker = readSafeModeMarker(instanceDir)
    return marker.state != null || marker.corrupt
}

/**
 * Apply the low-end preset on top of an instance's files, backing up the
 * originals first. Calling it again while active never overwrites the
 * first backup. A state file that exists but cannot be parsed is treated
 * as active and repaired from the backups, never as a fresh apply.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {{applied: boolean, alreadyActive: boolean, shaderFailed?: boolean,
 *     error?: string, repairedState?: boolean}}
 */
function applySafeModePreset(instanceDir){
    fs.ensureDirSync(instanceDir)
    const dir = safeModeDir(instanceDir)
    const statePath = path.join(dir, SAFE_MODE_STATE)
    const marker = readSafeModeMarker(instanceDir)
    let active = marker.state != null
    let repairedState = false

    if(marker.corrupt){
        // The marker exists but cannot be parsed (a crash or power loss
        // mid-write). The backups are the only record of the player's
        // originals, so they are authoritative: repair the marker instead
        // of reading it as inactive and backing up the preset over them.
        fs.ensureDirSync(dir)
        fs.writeFileSync(statePath, JSON.stringify(stateFromBackups(instanceDir), null, 2), 'UTF-8')
        active = true
        repairedState = true
    } else if(!active){
        fs.ensureDirSync(dir)
        const optionsExisted = isFile(optionsPath(instanceDir))
        if(optionsExisted){
            fs.copyFileSync(optionsPath(instanceDir), path.join(dir, SAFE_MODE_OPTIONS_BACKUP))
        }
        const shaderExisted = isFile(shaderConfigPath(instanceDir))
        if(shaderExisted){
            fs.copyFileSync(shaderConfigPath(instanceDir), path.join(dir, SAFE_MODE_SHADER_BACKUP))
        }
        // Written before the files change: a crash mid-apply still leaves a
        // restorable state, and a later apply never backs up the preset.
        fs.writeFileSync(statePath, JSON.stringify({
            version: 1,
            appliedAt: new Date().toISOString(),
            optionsExisted,
            shaderExisted
        }, null, 2), 'UTF-8')
    }

    const current = isFile(optionsPath(instanceDir)) ? fs.readFileSync(optionsPath(instanceDir), 'UTF-8') : ''
    const merged = mergeOptions(current, LOW_END_OPTIONS)

    // Shaders first: if the Iris config cannot be written (Windows lock,
    // permissions), options.txt is still the player's file and the caller
    // is told the preset did not apply. The marker above keeps the attempt
    // restorable either way.
    try {
        setShadersOff(instanceDir)
    } catch(err) {
        return {
            applied: false,
            alreadyActive: active,
            shaderFailed: true,
            error: err && err.message ? err.message : String(err),
            ...(repairedState ? { repairedState } : {})
        }
    }

    writePreservingOnError(optionsPath(instanceDir), merged)
    return { applied: true, alreadyActive: active, ...(repairedState ? { repairedState } : {}) }
}

/**
 * Leave Safe Mode: put the backed-up files back byte-for-byte and clear the
 * marker. A file Safe Mode created is removed only when it is still exactly
 * what Safe Mode wrote: a file the game has rewritten since is the
 * player's, and is left alone.
 *
 * @param {string} instanceDir The instance directory.
 * @returns {{restored: boolean}} Whether a Safe Mode state was consumed.
 */
function restoreSafeMode(instanceDir){
    const marker = readSafeModeMarker(instanceDir)
    if(marker.state == null && !marker.corrupt){
        return { restored: false }
    }
    // A corrupt marker is repaired from the backups in memory: they are the
    // only record of the player's originals, so restore uses them first.
    const state = marker.state != null ? marker.state : stateFromBackups(instanceDir)
    const dir = safeModeDir(instanceDir)

    const optionsBackup = path.join(dir, SAFE_MODE_OPTIONS_BACKUP)
    if(isFile(optionsBackup)){
        fs.copyFileSync(optionsBackup, optionsPath(instanceDir))
    } else if(state.optionsExisted === false && isFile(optionsPath(instanceDir))
        && fs.readFileSync(optionsPath(instanceDir), 'UTF-8') === mergeOptions('', LOW_END_OPTIONS)){
        fs.removeSync(optionsPath(instanceDir))
    }

    const shaderBackup = path.join(dir, SAFE_MODE_SHADER_BACKUP)
    if(isFile(shaderBackup)){
        fs.copyFileSync(shaderBackup, shaderConfigPath(instanceDir))
    } else if(state.shaderExisted === false && isFile(shaderConfigPath(instanceDir))
        && fs.readFileSync(shaderConfigPath(instanceDir), 'UTF-8') === 'enableShaders=false\n'){
        fs.removeSync(shaderConfigPath(instanceDir))
    }

    fs.removeSync(dir)
    return { restored: true }
}

exports.LOW_END_OPTIONS = LOW_END_OPTIONS
exports.OPTIONS_FILE = OPTIONS_FILE
exports.SAFE_MODE_DIR = SAFE_MODE_DIR
exports.isWeakHardware = isWeakHardware
exports.mergeOptions = mergeOptions
exports.shadersEnabled = shadersEnabled
exports.writeIfMissing = writeIfMissing
exports.disableShadersIfUnset = disableShadersIfUnset
exports.applyFirstLaunch = applyFirstLaunch
exports.applySafeModePreset = applySafeModePreset
exports.restoreSafeMode = restoreSafeMode
exports.isSafeModeActive = isSafeModeActive
exports.optionsPath = optionsPath
exports.shaderConfigPath = shaderConfigPath
