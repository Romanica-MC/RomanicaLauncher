const AdmZip = require('adm-zip')

/**
 * Build a minimal Fabric mod jar in memory.
 *
 * @param {Object} [opts] Metadata overrides.
 * @param {string} [opts.id] Mod id.
 * @param {string} [opts.name] Display name.
 * @param {string} [opts.version] Mod version.
 * @param {string|string[]|null} [opts.minecraft] Minecraft version predicate; null omits it.
 * @returns {Buffer} Jar bytes.
 */
function fabricJar(opts = {}){
    const id = opts.id || 'examplemod'
    const meta = {
        schemaVersion: 1,
        id,
        name: opts.name || 'Example Mod',
        version: opts.version || '1.2.3',
        depends: {}
    }
    if(opts.minecraft !== null){
        meta.depends.minecraft = opts.minecraft != null ? opts.minecraft : '>=26.3'
    }
    const zip = new AdmZip()
    zip.addFile('fabric.mod.json', Buffer.from(JSON.stringify(meta), 'utf8'))
    return zip.toBuffer()
}

/**
 * Build a minimal Forge/NeoForge mod jar in memory.
 *
 * @param {Object} [opts] Metadata overrides.
 * @param {string} [opts.loader] 'forge' or 'neoforge'.
 * @param {string} [opts.minecraftRange] Minecraft version range.
 * @returns {Buffer} Jar bytes.
 */
function forgeJar(opts = {}){
    const loader = opts.loader || 'forge'
    const entry = loader === 'neoforge' ? 'META-INF/neoforge.mods.toml' : 'META-INF/mods.toml'
    const range = opts.minecraftRange || '[1.20.1]'
    const toml = [
        `modLoader="${loader === 'neoforge' ? 'javafml' : 'javafml'}"`,
        '[[mods]]',
        'modId="exampleforge"',
        'displayName="Example Forge Mod"',
        'version="1.0.0"',
        '[[dependencies.exampleforge]]',
        'modId="minecraft"',
        `versionRange="${range}"`,
        ''
    ].join('\n')
    const zip = new AdmZip()
    zip.addFile(entry, Buffer.from(toml, 'utf8'))
    return zip.toBuffer()
}

/**
 * Build a jar with no mod metadata at all.
 *
 * @returns {Buffer} Jar bytes.
 */
function emptyJar(){
    const zip = new AdmZip()
    zip.addFile('META-INF/MANIFEST.MF', Buffer.from('Manifest-Version: 1.0\n', 'utf8'))
    return zip.toBuffer()
}

module.exports = { fabricJar, forgeJar, emptyJar }
