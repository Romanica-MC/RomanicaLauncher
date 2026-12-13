/**
 * Module-cache stubs for loading main-process modules under plain node.
 *
 * Lives in test-helpers/, not test/: node --test discovers every .js
 * file under a test/ directory and counted this helper as a passing
 * zero-assertion test. Nothing runs at require time, so loading it
 * must not create directories or touch APPDATA.
 */
const fs     = require('fs-extra')
const Module = require('module')
const os     = require('os')
const path   = require('path')

const ROOT = path.resolve(__dirname, '..')

// Bare specifiers stubbed while their package is not installed (e.g.
// electron, a devDependency, under `npm ci --omit=dev`): request ->
// synthetic cache key. require() resolves through _resolveFilename
// before consulting the cache, so seeding the cache alone is not
// enough when resolution itself throws.
const syntheticStubs = new Map()
let resolverFallbackInstalled = false

function installResolverFallback(){
    if(resolverFallbackInstalled) return
    resolverFallbackInstalled = true
    const original = Module._resolveFilename
    Module._resolveFilename = function(request, parent, isMain, options){
        try {
            return original.call(this, request, parent, isMain, options)
        } catch(err){
            const synthetic = syntheticStubs.get(request)
            if(synthetic != null && (err.code === 'MODULE_NOT_FOUND' || err.code === 'ERR_MODULE_NOT_FOUND')){
                return synthetic
            }
            throw err
        }
    }
}

/**
 * Replace a module in the require cache.
 *
 * @param {string} request A module id or absolute path. A bare specifier
 * whose package is not installed falls back to a synthetic cache key
 * served by installResolverFallback.
 * @param {Object} exports The stub exports.
 * @returns {string} The cache key the stub was seeded under.
 */
function stubModule(request, exports){
    let resolved
    try {
        resolved = require.resolve(request, { paths: [ROOT] })
    } catch(err){
        const isBare = !request.startsWith('.') && !path.isAbsolute(request)
        if(!isBare || (err.code !== 'MODULE_NOT_FOUND' && err.code !== 'ERR_MODULE_NOT_FOUND')){
            throw err
        }
        resolved = path.join(ROOT, 'node_modules', request, 'index.js')
        syntheticStubs.set(request, resolved)
        installResolverFallback()
    }
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports }
    return resolved
}

/**
 * Point APPDATA and electron's userData at fresh temp directories and
 * stub the electron module. Must run before configmanager is required.
 *
 * @param {Object} extra Extra electron exports (ipcMain, shell, ...).
 * @returns {{ appData: string, userData: string }}
 */
function sandboxElectron(extra = {}){
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'romanica-test-'))
    const appData = path.join(base, 'appdata')
    const userData = path.join(base, 'userData')
    fs.ensureDirSync(appData)
    fs.ensureDirSync(userData)
    process.env.APPDATA = appData
    stubModule('electron', Object.assign({
        app: {
            getPath: () => userData,
            getVersion: () => '0.0.0-test',
            isPackaged: false
        },
        shell: {}
    }, extra))
    process.on('exit', () => {
        try { fs.removeSync(base) } catch(_err){ /* best effort */ }
    })
    return { appData, userData }
}

module.exports = { ROOT, stubModule, sandboxElectron }
