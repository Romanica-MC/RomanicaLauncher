const AdmZip = require('adm-zip')
const toml   = require('toml')

const LOADER_LABELS = {
    fabric: 'Fabric',
    quilt: 'Quilt',
    forge: 'Forge',
    neoforge: 'NeoForge'
}

function loaderLabel(loader){
    return LOADER_LABELS[loader] || loader || 'Unknown'
}

/**
 * Parse a version string like "26.3" or "v1.20.1".
 *
 * @param {string} value The version string.
 * @returns {?number[]} Numeric parts, or null when unparseable.
 */
function parseVersion(value){
    const match = String(value == null ? '' : value).trim().match(/^v?(\d+(?:\.\d+)*)/)
    return match ? match[1].split('.').map(Number) : null
}

function compareVersions(a, b){
    const n = Math.max(a.length, b.length)
    for(let i = 0; i < n; i++){
        const diff = (a[i] || 0) - (b[i] || 0)
        if(diff !== 0){
            return Math.sign(diff)
        }
    }
    return 0
}

/**
 * Check a Forge/NeoForge Maven version range (for example "[1.20.1]",
 * "[1.20,1.21)" or "[1.16,1.17),[1.18,1.19)") against a version.
 *
 * @param {number[]} version The installed version parts.
 * @param {string} raw The Maven range.
 * @returns {?boolean} True/false when the range parsed, null when it is not a
 * Maven range or could not be parsed.
 */
function satisfiesMavenRange(version, raw){
    const trimmed = String(raw).trim()
    if(!/^[[(]/.test(trimmed)){
        return null
    }
    const clauses = trimmed.match(/[[(][^[\]()]*[\])]/g)
    if(clauses == null || clauses.join('') !== trimmed.replace(/\s+/g, '')){
        return null
    }
    let parsedAny = false
    for(const clause of clauses){
        const lowerInclusive = clause[0] === '['
        const upperInclusive = clause[clause.length - 1] === ']'
        const inner = clause.slice(1, -1).trim()
        const parts = inner.split(',')
        if(parts.length > 2){
            return null
        }
        let lower = null
        let upper = null
        if(parts.length === 1){
            const exact = parseVersion(parts[0])
            if(exact == null){
                return null
            }
            lower = exact
            upper = exact
        } else {
            if(parts[0].trim().length > 0){
                lower = parseVersion(parts[0])
                if(lower == null){
                    return null
                }
            }
            if(parts[1].trim().length > 0){
                upper = parseVersion(parts[1])
                if(upper == null){
                    return null
                }
            }
        }
        parsedAny = true
        let ok = true
        if(lower != null){
            const cmp = compareVersions(version, lower)
            if(lowerInclusive ? cmp < 0 : cmp <= 0){
                ok = false
            }
        }
        if(upper != null){
            const cmp = compareVersions(version, upper)
            if(upperInclusive ? cmp > 0 : cmp >= 0){
                ok = false
            }
        }
        if(ok){
            return true
        }
    }
    return parsedAny ? false : null
}

/**
 * Check one fabric.mod.json style version predicate against a version.
 * Supports >=, <=, >, <, =, ==, ~, ^, wildcards and bare versions.
 *
 * @param {number[]} version The installed version parts.
 * @param {string} raw The predicate.
 * @returns {boolean} True when the version matches.
 */
function satisfiesConstraint(version, raw){
    const c = String(raw).trim()
    if(c.length === 0 || c === '*'){
        return true
    }
    const match = c.match(/^(>=|<=|==|=|>|<|~|\^)?\s*(.+)$/)
    const op = match[1] || ''
    let rhs = match[2].trim()
    const wildcard = /(^|\.)([xX]|\*)(\.|$)/.test(rhs)
    if(wildcard){
        rhs = rhs.replace(/(^|\.)([xX]|\*)(\.|$)/g, (_all, pre, _w, post) => (post ? pre : '')).replace(/\.$/, '')
    }
    const rv = parseVersion(rhs)
    if(rv == null){
        // An unparseable predicate on the mod's side is treated as "any"
        // instead of hiding a mod the loader itself may accept.
        return true
    }
    const prefix = wildcard || (!op && rv.length < version.length)
    switch(op){
        case '>=': return compareVersions(version, rv) >= 0
        case '<=': return compareVersions(version, rv) <= 0
        case '>': return compareVersions(version, rv) > 0
        case '<': return compareVersions(version, rv) < 0
        case '~': {
            const depth = rv.length > 1 ? 2 : 1
            return compareVersions(version.slice(0, depth), rv.slice(0, depth)) === 0 && compareVersions(version, rv) >= 0
        }
        case '^': return version[0] === rv[0] && compareVersions(version, rv) >= 0
        default:
            if(prefix){
                return compareVersions(version.slice(0, rv.length), rv) === 0
            }
            return compareVersions(version, rv) === 0
    }
}

/**
 * Check a version predicate (string or array of alternatives) against a
 * concrete version. Multiple space-separated parts are ANDed; "||" separates
 * alternatives, matching fabric.mod.json and mods.toml conventions.
 *
 * @param {string} version The version to test.
 * @param {string|string[]} range The predicate.
 * @returns {boolean} True when the version satisfies the predicate.
 */
function satisfiesVersion(version, range){
    if(Array.isArray(range)){
        return range.some(entry => satisfiesVersion(version, entry))
    }
    if(range == null || typeof range !== 'string'){
        return true
    }
    const parsed = parseVersion(version)
    if(parsed == null || String(range).trim().length === 0){
        return true
    }
    const maven = satisfiesMavenRange(parsed, range)
    if(maven != null){
        return maven
    }
    return String(range).split('||').some(alt =>
        alt.split(/\s+/).filter(Boolean).every(part => satisfiesConstraint(parsed, part))
    )
}

function describeRange(range){
    if(Array.isArray(range)){
        return range.join(' or ')
    }
    return String(range)
}

function entryData(zip, name){
    let entry = null
    try {
        entry = zip.getEntry(name)
    } catch(_err){
        entry = null
    }
    if(entry == null){
        return null
    }
    try {
        return entry.getData()
    } catch(_err){
        return null
    }
}

function parseFabricMeta(zip){
    const data = entryData(zip, 'fabric.mod.json')
    if(data == null){
        return null
    }
    const json = JSON.parse(data.toString('utf8'))
    const depends = json.depends != null && typeof json.depends === 'object' ? json.depends : {}
    return {
        loader: 'fabric',
        id: typeof json.id === 'string' ? json.id : null,
        name: typeof json.name === 'string' && json.name.length > 0 ? json.name : (typeof json.id === 'string' ? json.id : null),
        version: typeof json.version === 'string' ? json.version : null,
        minecraft: depends.minecraft != null ? depends.minecraft : null,
        loaderRange: depends.fabricloader != null ? depends.fabricloader : null
    }
}

function parseQuiltMeta(zip){
    const data = entryData(zip, 'quilt.mod.json')
    if(data == null){
        return null
    }
    const json = JSON.parse(data.toString('utf8'))
    const ql = json.quilt_loader != null && typeof json.quilt_loader === 'object' ? json.quilt_loader : {}
    let minecraft = null
    let loaderRange = null
    if(Array.isArray(ql.depends)){
        for(const dep of ql.depends){
            if(dep == null || typeof dep !== 'object'){
                continue
            }
            if(dep.id === 'minecraft'){
                minecraft = dep.versions
            } else if(dep.id === 'quilt_loader'){
                loaderRange = dep.versions
            }
        }
    } else if(ql.depends != null && typeof ql.depends === 'object'){
        minecraft = ql.depends.minecraft != null ? ql.depends.minecraft : null
        loaderRange = ql.depends.quilt_loader != null ? ql.depends.quilt_loader : null
    }
    const meta = ql.metadata != null && typeof ql.metadata === 'object' ? ql.metadata : {}
    return {
        loader: 'quilt',
        id: typeof ql.id === 'string' ? ql.id : null,
        name: typeof meta.name === 'string' && meta.name.length > 0 ? meta.name : (typeof ql.id === 'string' ? ql.id : null),
        version: typeof ql.version === 'string' ? ql.version : null,
        minecraft,
        loaderRange
    }
}

function parseForgeMeta(zip, entryName, loader){
    const data = entryData(zip, entryName)
    if(data == null){
        return null
    }
    const parsed = toml.parse(data.toString('utf8'))
    const mods = Array.isArray(parsed.mods) ? parsed.mods : []
    const first = mods.length > 0 && mods[0] != null && typeof mods[0] === 'object' ? mods[0] : {}
    let minecraft = null
    let loaderRange = null
    const deps = parsed.dependencies != null && typeof parsed.dependencies === 'object' ? parsed.dependencies : {}
    for(const list of Object.values(deps)){
        if(!Array.isArray(list)){
            continue
        }
        for(const dep of list){
            if(dep == null || typeof dep !== 'object'){
                continue
            }
            if(dep.modId === 'minecraft'){
                minecraft = dep.versionRange != null ? String(dep.versionRange) : null
            } else if(dep.modId === 'forge' || dep.modId === 'neoforge'){
                loaderRange = dep.versionRange != null ? String(dep.versionRange) : null
            }
        }
    }
    const version = typeof first.version === 'string' && !first.version.includes('${') ? first.version : null
    const name = typeof first.displayName === 'string' && first.displayName.length > 0
        ? first.displayName
        : (typeof first.modId === 'string' ? first.modId : null)
    return {
        loader,
        id: typeof first.modId === 'string' ? first.modId : null,
        name,
        version,
        minecraft,
        loaderRange
    }
}

function parseLegacyForgeMeta(zip){
    const data = entryData(zip, 'mcmod.info')
    if(data == null){
        return null
    }
    const parsed = JSON.parse(data.toString('utf8'))
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.modList) ? parsed.modList : [])
    const first = list.length > 0 && list[0] != null && typeof list[0] === 'object' ? list[0] : {}
    return {
        loader: 'forge',
        id: typeof first.modid === 'string' ? first.modid : null,
        name: typeof first.name === 'string' && first.name.length > 0 ? first.name : null,
        version: typeof first.version === 'string' ? first.version : null,
        minecraft: first.mcversion != null ? String(first.mcversion) : null,
        loaderRange: null
    }
}

/**
 * Read loader, name, version and game-version requirement from a mod jar.
 *
 * @param {string} jarPath Path to the jar file.
 * @returns {{ok: true, loader: string, id: ?string, name: ?string, version: ?string, minecraft: (string|string[]|null), loaderRange: ?string}|{ok: false, reason: string}}
 */
function readJarMetadata(jarPath){
    let zip
    try {
        zip = new AdmZip(jarPath)
    } catch(_err){
        return { ok: false, reason: 'The file is not a readable jar file.' }
    }
    try {
        const fabric = parseFabricMeta(zip)
        if(fabric != null){
            return Object.assign({ ok: true }, fabric)
        }
        const quilt = parseQuiltMeta(zip)
        if(quilt != null){
            return Object.assign({ ok: true }, quilt)
        }
        const neo = parseForgeMeta(zip, 'META-INF/neoforge.mods.toml', 'neoforge')
        if(neo != null){
            return Object.assign({ ok: true }, neo)
        }
        const forge = parseForgeMeta(zip, 'META-INF/mods.toml', 'forge')
        if(forge != null){
            return Object.assign({ ok: true }, forge)
        }
        const legacy = parseLegacyForgeMeta(zip)
        if(legacy != null){
            return Object.assign({ ok: true }, legacy)
        }
    } catch(_err){
        return { ok: false, reason: 'The mod metadata in this jar could not be read.' }
    }
    return { ok: false, reason: 'No mod metadata was found in this jar (expected fabric.mod.json).' }
}

/**
 * Decide whether a mod jar can load in a profile.
 *
 * @param {string} jarPath Path to the jar file.
 * @param {{loader?: string, minecraftVersion?: string}} target The profile.
 * @returns {{ok: true, meta: Object}|{ok: false, reason: string}}
 */
function checkJarCompatibility(jarPath, target = {}){
    const meta = readJarMetadata(jarPath)
    if(!meta.ok){
        return { ok: false, reason: meta.reason }
    }
    const targetLoader = target.loader || 'fabric'
    if(meta.loader !== targetLoader){
        return {
            ok: false,
            reason: `This mod is for ${loaderLabel(meta.loader)}, but this profile uses ${loaderLabel(targetLoader)}.`
        }
    }
    const mcVersion = target.minecraftVersion != null ? String(target.minecraftVersion) : ''
    if(mcVersion.length > 0 && meta.minecraft != null && !satisfiesVersion(mcVersion, meta.minecraft)){
        return {
            ok: false,
            reason: `This mod needs Minecraft ${describeRange(meta.minecraft)}, but this profile uses ${mcVersion}.`
        }
    }
    return { ok: true, meta }
}

/**
 * Find which mod loader a server profile uses from its distribution modules.
 *
 * @param {Object[]} modules Hydrated or raw server modules.
 * @returns {string} Loader id: fabric, quilt, forge or neoforge.
 */
function detectLoader(modules){
    let found = null
    function walk(list){
        if(!Array.isArray(list) || found != null){
            return
        }
        for(const mdl of list){
            if(mdl == null || found != null){
                continue
            }
            let id = ''
            if(typeof mdl.getVersionlessMavenIdentifier === 'function'){
                id = mdl.getVersionlessMavenIdentifier()
            } else if(typeof mdl.versionlessId === 'string'){
                id = mdl.versionlessId
            } else if(mdl.rawModule != null && typeof mdl.rawModule.id === 'string'){
                id = mdl.rawModule.id
            }
            const low = String(id).toLowerCase()
            if(low.includes('fabric-loader')){
                found = 'fabric'
            } else if(low.includes('quilt-loader')){
                found = 'quilt'
            } else if(low.includes('neoforge')){
                found = 'neoforge'
            } else if(low.includes('forge')){
                found = 'forge'
            }
            walk(mdl.subModules)
        }
    }
    walk(modules)
    return found || 'fabric'
}

module.exports = {
    readJarMetadata,
    checkJarCompatibility,
    satisfiesVersion,
    detectLoader
}
