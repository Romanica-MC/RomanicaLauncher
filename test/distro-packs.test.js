const test   = require('node:test')
const assert = require('node:assert')
const path   = require('path')

/**
 * The distribution index's half of issue #15/#153: the launcher's
 * "High-detail textures" toggle owns an exactly-known feature-mod set, and
 * the BASE texture pack module ships in the live index now that v2.0.11
 * (26.3-compatible metadata) is served. EFFECTS stays staged/gated out until
 * a 26.3-compatible release exists. Catches drift between the index, the
 * toggle's exclusion list and the pack wiring.
 */
const distro = require('../distribution/distribution.json')
const HighDetail = require('../app/assets/js/highdetail')

const server = distro.servers[0]
const modules = server.modules
const byVersionless = new Map(modules.map(m => [m.id.split(':').slice(0, 2).join(':'), m]))

test('BASE pack module is in the live index (v2.0.11) while EFFECTS stays gated out', () => {
    // Issue #153: RomanicaPlugin#185 repointed the server to BASE v2.0.11
    // (26.3-compatible, SHA-1 c638fcf6217ec1202590dd120c6048ad61880b00).
    // BASE ships as a managed File module; EFFECTS remains incompatible
    // (format 88 vs 26.3 format 97) until a 26.3-compatible release exists.
    const basePacks = modules.filter(m => m.id.startsWith(HighDetail.BASE_PACK_MODULE_PREFIX))
    const effectsPacks = modules.filter(m => m.id.startsWith(HighDetail.EFFECTS_PACK_MODULE_PREFIX))

    assert.strictEqual(basePacks.length, 1, 'exactly one BASE pack module must ship')
    assert.strictEqual(effectsPacks.length, 0, 'EFFECTS pack must stay out until a 26.3-compatible release exists')

    const base = basePacks[0]
    assert.strictEqual(base.id, 'net.romanica:texture-pack-base:2.0.11')
    assert.strictEqual(base.name, 'Romanica Textures v2.0.11 (BASE)')
    assert.strictEqual(base.type, 'File')
    assert.deepStrictEqual(base.required, { value: true, def: true })
    assert.strictEqual(base.artifact.path, 'resourcepacks/Romanica_TexturePack_v2.0.11_26.3_BASE.zip')
    assert.strictEqual(base.artifact.size, 45970081)
    assert.strictEqual(base.artifact.MD5, 'eec3b1865477eb41fd61ea89e4f22355')
    assert.strictEqual(base.artifact.sha256, '73541a94f854daa33b65db45d26be31de3cddd808bc8a21d85e15fce58d02b46')
    assert.strictEqual(base.artifact.url,
        'https://github.com/Romanica-MC/romanica-resourcepack/releases/download/v2.0.11/Romanica_TexturePack_v2.0.11_26.3_BASE.zip')
})

test('the pack gate is one switch: runtime writes on AND BASE pack present in the index', () => {
    // Lifting the gate (issue #153, RomanicaPlugin#185) is a single
    // deliberate change: flip packOptionWritesEnabled in configmanager.js
    // AND regenerate the index so the BASE File module comes back. Either
    // half alone is a bug -- writes on with no packs ships options.txt
    // entries for files that were never downloaded; packs in the index
    // with writes off downloads a pack players cannot enable.
    const configmanager = require('fs').readFileSync(
        path.join(__dirname, '..', 'app', 'assets', 'js', 'configmanager.js'), 'utf8')
    assert.match(configmanager, /packOptionWritesEnabled: true/,
        'configmanager default must be true now that BASE v2.0.11 is served')
    const basePacks = modules.filter(m => m.id.startsWith(HighDetail.BASE_PACK_MODULE_PREFIX))
    const effectsPacks = modules.filter(m => m.id.startsWith(HighDetail.EFFECTS_PACK_MODULE_PREFIX))
    assert.strictEqual(basePacks.length, 1, 'live index must carry the BASE pack module while the gate is on')
    assert.strictEqual(effectsPacks.length, 0, 'EFFECTS must stay out until 26.3-compatible')
})

test('the generator carries the v2.0.11 BASE pack and gates incompatible EFFECTS out of the index', () => {
    const generator = require('fs').readFileSync(
        path.join(__dirname, '..', 'scripts', 'generate-distro.cjs'), 'utf8')
    assert.ok(/Romanica_TexturePack_v2\.0\.11_26\.3_BASE\.zip/.test(generator), 'BASE v2.0.11 pack declaration missing from the generator')
    assert.ok(/MINARECRAFTORVM_v2\.0\.1_26\.2_EFFECTS\.zip/.test(generator), 'EFFECTS pack declaration missing from the generator')
    assert.match(generator, /net\.romanica:texture-pack-base:2\.0\.11/, 'BASE module id missing from the generator')
    assert.match(generator, /net\.romanica:texture-pack-effects:/, 'EFFECTS module id missing from the generator')
    assert.match(generator, /includeInIndex\s*:\s*false/, 'EFFECTS must be explicitly gated out of index generation until 26.3-compatible')
})

test('the high-detail toggle set and the distribution index agree exactly', () => {
    for(const id of HighDetail.HIGH_DETAIL_MOD_IDS){
        const module_ = byVersionless.get(id)
        assert.ok(module_ != null, `${id} must be present in the distribution index`)
        assert.deepStrictEqual(module_.required, { value: false, def: false },
            `${id} must be optional and default OFF (the toggle owns its default)`)
    }
    // No drift in the other direction: a def:false FabricMod that reads
    // EFFECTS features must be named in the toggle set.
    const toggled = new Set(HighDetail.HIGH_DETAIL_MOD_IDS)
    for(const module_ of modules){
        if(module_.type !== 'FabricMod' || module_.required == null || module_.required.def !== false){
            continue
        }
        const versionless = module_.id.split(':').slice(0, 2).join(':')
        if(path.basename(module_.artifact.url).match(/entitytexturefeatures|entity_model_features|polytone|skyboxify|yet_another_config_lib/)){
            assert.ok(toggled.has(versionless),
                `${versionless} ships def:false but is missing from highdetail.js HIGH_DETAIL_MOD_IDS`)
        }
    }
})

test('the pack ships exactly the owner-approved mod list (2026-11-15) plus No Chat Reports (issue #2 item 5)', () => {
    const fabricMods = modules.filter(m => m.type === 'FabricMod')
    const ids = id => id.split(':').slice(0, 2).join(':').replace('com.modrinth:', '')
    const required = fabricMods.filter(m => m.required == null || m.required.value === true).map(m => ids(m.id)).sort()
    const onByDefault = fabricMods.filter(m => m.required && m.required.value === false && m.required.def === true).map(m => ids(m.id)).sort()
    const offByDefault = fabricMods.filter(m => m.required && m.required.value === false && m.required.def === false).map(m => ids(m.id)).sort()
    assert.deepStrictEqual(required, ['fabric-api', 'fabric-language-kotlin', 'net.imperiummc:imperium-client'].sort())
    assert.deepStrictEqual(onByDefault, ['sodium', 'lithium', 'immediatelyfast', 'entityculling', 'moreculling',
        'ferrite-core', 'dynamic-fps', 'modmenu', 'cloth-config', 'placeholder-api'].sort())
    assert.deepStrictEqual(offByDefault, ['iris', 'no-chat-reports', 'sodium-extra', 'reeses-sodium-options', 'distanthorizons'].sort())
})

test('server.version is the pack version declared by the generator, not the launcher version', () => {
    const generator = require('fs').readFileSync(
        path.join(__dirname, '..', 'scripts', 'generate-distro.cjs'), 'utf8')
    const declared = /const PACK_VERSION = '([^']+)'/.exec(generator)
    assert.ok(declared != null, 'generator must declare PACK_VERSION')
    assert.strictEqual(server.version, declared[1],
        'server.version comes from PACK_VERSION in generate-distro.cjs (decoupled from package.json)')
    assert.ok(!/require\(['"]\.\.\/package\.json['"]\)\.version/.test(generator),
        'the generator must not tie the pack version to the launcher package.json version')
})

test('no shipped URL references the retired ImperiumClient repo path', () => {
    for(const module_ of modules){
        assert.ok(!module_.artifact.url.includes('/ImperiumClient/'),
            `${module_.id} still points at the renamed ImperiumClient repo`)
    }
})
