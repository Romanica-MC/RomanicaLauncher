/**
 * Issue #48: the High-detail toggle must only be shown when the selected
 * server ships something it can enable (a feature mod or the EFFECTS
 * pack). A player who already turned it on keeps the preference; it just
 * has nothing to act on until the pack returns.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')

const { sandboxElectron } = require('../test-helpers/stubs')
sandboxElectron()

require('../app/assets/js/langloader').setupLanguage()
const ConfigManager = require('../app/assets/js/configmanager')
ConfigManager.load()
const HighDetail   = require('../app/assets/js/highdetail')
const launchercore = require('../app/main/launchercore')

function read(rel){
    return fs.readFileSync(path.join(__dirname, '..', rel), 'utf-8')
}

function effectsModule(id = 'net.romanica:texture-pack-effects:2.0.1'){
    return {
        rawModule: { id, name: 'EFFECTS', type: 'File' },
        getRequired: () => ({ value: false, def: false }),
        hasMavenComponents: () => true,
        getVersionlessMavenIdentifier: () => id.split(':').slice(0, 2).join(':'),
        mavenComponents: { version: '2.0.1' },
        subModules: []
    }
}

function server(modules){
    return {
        rawServer: {
            id: 'Romanica', name: 'Romanica', description: '', version: '1.0.0',
            minecraftVersion: '26.3', address: 'play.romanica.net', mainServer: true,
            icon: null, discord: null, javaOptions: {}
        },
        hostname: 'play.romanica.net',
        port: 25565,
        effectiveJavaOptions: {},
        modules
    }
}

test('nothing to enable: no effects pack and no feature mods', () => {
    assert.strictEqual(HighDetail.HIGH_DETAIL_MOD_IDS.length, 0, 'the shipped list is empty since the 2026-11-15 trim')
    assert.strictEqual(HighDetail.hasHighDetailOptions([]), false,
        'the toggle must be hidden when it can enable nothing')
})

test('the effects pack makes the toggle available', () => {
    assert.strictEqual(HighDetail.hasHighDetailOptions([effectsModule()]), true)
})

test('feature mods make the toggle available even without the pack', () => {
    const saved = HighDetail.HIGH_DETAIL_MOD_IDS
    HighDetail.HIGH_DETAIL_MOD_IDS = ['com.modrinth:polytone']
    try {
        assert.strictEqual(HighDetail.hasHighDetailOptions([]), true)
    } finally {
        HighDetail.HIGH_DETAIL_MOD_IDS = saved
    }
})

test('the distribution summary tells the renderer whether the toggle has anything to enable', () => {
    const empty = launchercore.buildSummary({ rawDistribution: {}, servers: [server([])] })
    assert.strictEqual(empty.servers[0].highDetailAvailable, false, 'no pack and no mods means hidden')

    const withPack = launchercore.buildSummary({ rawDistribution: {}, servers: [server([effectsModule()])] })
    assert.strictEqual(withPack.servers[0].highDetailAvailable, true, 'the effects pack makes it available again')
})

test('the settings UI hides the field from the summary flag', () => {
    assert.match(read('app/settings.ejs'), /id="settingsHighDetailField"/)
    const settingsJs = read('app/assets/js/scripts/settings.js')
    assert.match(settingsJs, /highDetailAvailable/)
    assert.match(settingsJs, /updateHighDetailVisibility/)
})

test('an already-on preference is preserved and ignored safely', () => {
    ConfigManager.setHighDetailTextures(true)
    ConfigManager.save()
    ConfigManager.load()
    assert.strictEqual(ConfigManager.getHighDetailTextures(), true, 'hiding the toggle must not reset the stored choice')
    assert.strictEqual(HighDetail.hasHighDetailOptions([]), false, 'and the choice has nothing to act on')
})
