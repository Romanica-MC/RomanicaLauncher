const test   = require('node:test')
const assert = require('node:assert')
const os     = require('os')
const path   = require('path')

const { getMojangOS } = require('helios-core/common')
const { stubModule } = require('../test-helpers/stubs')

stubModule(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'configmanager.js'), {
    getMaxRAM: () => '4G',
    getMinRAM: () => '2G',
    getJVMOptions: () => [],
    getFullscreen: () => false
})

const ProcessBuilder = require('../app/assets/js/processbuilder')

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function jvmArgsFor(rule){
    const fakeThis = {
        vanillaManifest: {
            arguments: {
                jvm: [{ rules: [rule], value: '-Dromanica.rule=matched' }],
                game: []
            }
        },
        modManifest: { arguments: { jvm: null, game: [] }, mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient' },
        server: { rawServer: { id: 'Romanica' } },
        _processAutoConnectArg: () => {}
    }
    return ProcessBuilder.prototype._constructJVMArguments113.call(fakeThis, [], 'natives')
}

test('an os.version rule is matched against the running OS release', () => {
    const args = jvmArgsFor({
        action: 'allow',
        os: { name: getMojangOS(), version: `^${escapeRegex(os.release())}$` }
    })
    assert.ok(args.includes('-Dromanica.rule=matched'), 'rule for this exact OS release must apply')
})

test('libraries declared by enabled mods are merged into the classpath', () => {
    const { Type } = require('helios-distribution-types')
    const lib = {
        rawModule: { type: Type.Library },
        subModules: [],
        getVersionlessMavenIdentifier: () => 'com.example:lib',
        getPath: () => path.join('libs', 'lib.jar')
    }
    const mod = {
        rawModule: { type: Type.FabricMod },
        subModules: [lib],
        getVersionlessMavenIdentifier: () => 'com.example:mod',
        getPath: () => path.join('mods', 'mod.jar')
    }
    const fakeThis = Object.assign(Object.create(ProcessBuilder.prototype), { server: { modules: [] } })
    const libs = fakeThis._resolveServerLibraries([mod])
    assert.deepStrictEqual(libs, { 'com.example:lib': path.join('libs', 'lib.jar') })
})

test('an os.version rule for another release does not apply', () => {
    const args = jvmArgsFor({
        action: 'allow',
        os: { name: getMojangOS(), version: '^0\\.0\\.0-never$' }
    })
    assert.ok(!args.includes('-Dromanica.rule=matched'))
})
