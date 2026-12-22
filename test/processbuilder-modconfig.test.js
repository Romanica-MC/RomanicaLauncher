const test   = require('node:test')
const assert = require('node:assert')
const path   = require('path')

const { stubModule } = require('../test-helpers/stubs')

// processbuilder requires configmanager at load time; this suite only
// exercises resolveModConfiguration, which reads the passed-in mod map.
stubModule(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'configmanager.js'), {
    getHighDetailTextures: () => true
})

const ProcessBuilder = require('../app/assets/js/processbuilder')

/**
 * A minimal stand-in for a helios HeliosModule.
 */
function module_(id, type, required){
    const groupArtifact = id.split(':').slice(0, 2).join(':')
    return {
        rawModule: { id, type, required, artifact: {} },
        getRequired(){ return this.rawModule.required },
        getVersionlessMavenIdentifier(){ return groupArtifact },
        getPath(){ return `/mock/${id.replace(/:/g, '/')}.jar` },
        subModules: []
    }
}

// An optional parent (required.value false, default on) that ships
// submodules: a required one and an optional one that defaults on.
function parentWithSubmodules(){
    const parent = module_('com.modrinth:parent:1.0.0', 'FabricMod', { value: false, def: true })
    parent.subModules = [
        module_('com.modrinth:child-required:1.0.0', 'FabricMod', { value: true, def: true }),
        module_('com.modrinth:child-optional:1.0.0', 'FabricMod', { value: false, def: true })
    ]
    return parent
}

function resolve(modCfg){
    return ProcessBuilder.prototype.resolveModConfiguration.call(
        { resolveModConfiguration: ProcessBuilder.prototype.resolveModConfiguration },
        modCfg, [parentWithSubmodules()]
    )
}

function assertDefaultsLaunch(modCfg){
    const ids = resolve(modCfg).fMods.map(m => m.rawModule.id)
    assert.ok(ids.includes('com.modrinth:parent:1.0.0'), 'the required-by-default parent launches')
    assert.ok(ids.includes('com.modrinth:child-required:1.0.0'), 'the required submodule launches')
    assert.ok(ids.includes('com.modrinth:child-optional:1.0.0'), 'the default-enabled submodule launches')
}

test('a parent with submodules and no stored entry launches its defaults', () => {
    assertDefaultsLaunch({})
})

test('a parent entry stored as a bare boolean launches its defaults', () => {
    assertDefaultsLaunch({ 'com.modrinth:parent': true })
})

test('a parent entry stored as {value:true} launches its defaults', () => {
    assertDefaultsLaunch({ 'com.modrinth:parent': { value: true } })
})

test('explicit submodule toggles in a stored entry are still respected', () => {
    const ids = resolve({
        'com.modrinth:parent': { mods: { 'com.modrinth:child-optional': false } }
    }).fMods.map(m => m.rawModule.id)
    assert.ok(ids.includes('com.modrinth:child-required:1.0.0'))
    assert.ok(!ids.includes('com.modrinth:child-optional:1.0.0'), 'a player-disabled submodule stays off')
})
