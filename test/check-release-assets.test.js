const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const { spawnSync } = require('child_process')

const { expectedAssets, missingAssets } = require('../scripts/check-release-assets.cjs')

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-release-assets.cjs')

const FULL = [
    'latest.yml',
    'Romanica-Launcher-setup-0.3.0.exe',
    'Romanica-Launcher-setup-0.3.0.exe.blockmap',
    'latest-mac.yml',
    'Romanica-Launcher-setup-0.3.0-x64.dmg',
    'Romanica-Launcher-setup-0.3.0-x64.dmg.blockmap',
    'Romanica-Launcher-setup-0.3.0-arm64.dmg',
    'Romanica-Launcher-setup-0.3.0-arm64.dmg.blockmap',
    'latest-linux.yml',
    'Romanica-Launcher-setup-0.3.0.AppImage'
]

test('expectedAssets covers Windows, macOS (both arches) and Linux with update feeds', () => {
    const assets = expectedAssets('0.3.0')
    assert.deepStrictEqual(assets, FULL)
    assert.deepStrictEqual(expectedAssets('v0.3.0'), FULL, 'a leading v is accepted')
})

test('missingAssets reports the Windows-only v0.2.9 asset set as incomplete', () => {
    const missing = missingAssets('0.2.9', [
        'latest.yml',
        'Romanica-Launcher-setup-0.2.9.exe',
        'Romanica-Launcher-setup-0.2.9.exe.blockmap'
    ])
    assert.deepStrictEqual(missing, [
        'latest-mac.yml',
        'Romanica-Launcher-setup-0.2.9-x64.dmg',
        'Romanica-Launcher-setup-0.2.9-x64.dmg.blockmap',
        'Romanica-Launcher-setup-0.2.9-arm64.dmg',
        'Romanica-Launcher-setup-0.2.9-arm64.dmg.blockmap',
        'latest-linux.yml',
        'Romanica-Launcher-setup-0.2.9.AppImage'
    ])
})

test('missingAssets is empty when every platform asset is present', () => {
    assert.deepStrictEqual(missingAssets('0.3.0', FULL), [])
})

test('CLI fails when a platform asset is missing, naming every missing file', () => {
    const res = spawnSync(process.execPath, [SCRIPT, 'v0.3.0'], {
        input: [...FULL.filter(a => a !== 'latest-linux.yml' && a !== 'Romanica-Launcher-setup-0.3.0-arm64.dmg')].join('\n'),
        encoding: 'utf8'
    })
    assert.strictEqual(res.status, 1)
    assert.match(res.stderr, /missing latest-linux\.yml/)
    assert.match(res.stderr, /missing Romanica-Launcher-setup-0\.3\.0-arm64\.dmg/)
    assert.doesNotMatch(res.stderr, /missing latest\.yml/)
})

test('CLI succeeds and reports the count when every asset is present', () => {
    const res = spawnSync(process.execPath, [SCRIPT, '0.3.0'], {
        input: FULL.join('\n'),
        encoding: 'utf8'
    })
    assert.strictEqual(res.status, 0, res.stderr)
    assert.match(res.stdout, /release assets complete for 0\.3\.0 \(10 files\)/)
})

test('CLI rejects a missing version argument', () => {
    const res = spawnSync(process.execPath, [SCRIPT], { input: '', encoding: 'utf8' })
    assert.strictEqual(res.status, 2)
})

test('the release workflow gates both the draft finalize and the tag path on the full asset list', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8')
    assert.match(workflow, /finalize:[\s\S]*?check-release-assets\.cjs/)
    assert.match(workflow, /verify-release:[\s\S]*?check-release-assets\.cjs/)
    assert.doesNotMatch(workflow, /for want in latest\.yml/)
})
