const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')

const {
    PINNED_TEMURIN_MAJOR,
    PINNED_TEMURIN_VERSION,
    pinnedAssetKey,
    pinnedTemurinAsset
} = require('../app/main/jdkpin')

test('the pin matches the Temurin release pinned in smoke.yml', () => {
    const smoke = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'smoke.yml'), 'utf-8')
    // smoke.yml downloads jdk-25.0.4.1%2B1 with a pinned sha256; the player
    // pin must name that exact release or CI is testing a different JVM
    // than players install.
    assert.ok(smoke.includes('jdk-25.0.4.1%2B1'), 'smoke.yml pin not found (test stale?)')
    assert.strictEqual(PINNED_TEMURIN_MAJOR, 25)
    assert.strictEqual(PINNED_TEMURIN_VERSION, '25.0.4.1+1')
})

test('pinned assets carry the Adoptium-published sha256 for every shipped platform', () => {
    // Checksums/sizes from the adoptium/temurin25-binaries jdk-25.0.4.1+1
    // release .sha256.txt sidecars (cross-checked 2026-12-13; the windows
    // JRE sidecar reproduces smoke.yml's TEMURIN_SHA256 exactly).
    const expected = {
        'windows-x64':   ['OpenJDK25U-jdk_x64_windows_hotspot_25.0.4.1_1.zip',      141167264, '00c847d804f4a78e9f04f2683faf14fed898535b177b7fc704486cb0284e9283'],
        'linux-x64':     ['OpenJDK25U-jdk_x64_linux_hotspot_25.0.4.1_1.tar.gz',     141329719, 'dbb698396d478e7fa2b1e50f4103324b2a99b90569ee27c33f2261f9215cf41e'],
        'linux-aarch64': ['OpenJDK25U-jdk_aarch64_linux_hotspot_25.0.4.1_1.tar.gz', 140137820, '69df11a02cfa3ef7d7ca645e03edce6778ec090e100f6ae2b42097865730ac52'],
        'mac-x64':       ['OpenJDK25U-jdk_x64_mac_hotspot_25.0.4.1_1.tar.gz',       120256199, 'e6229d9504f7922053ab31821b9e6bee8761daf7b026a3476d1a027563009880'],
        'mac-aarch64':   ['OpenJDK25U-jdk_aarch64_mac_hotspot_25.0.4.1_1.tar.gz',   136355078, '61979887f7506a24a57439ff99adb8b3a7fc89977d9cfe3b8984f58a981b7b9d']
    }
    for(const [key, [name, size, sha256]] of Object.entries(expected)){
        const [platform, arch] = key.split('-')
        const nodePlatform = platform === 'mac' ? 'darwin' : platform
        const nodeArch = arch === 'aarch64' ? 'arm64' : arch
        assert.strictEqual(pinnedAssetKey(nodePlatform, nodeArch), key)
        const asset = pinnedTemurinAsset(25, '/data', nodePlatform, nodeArch)
        assert.ok(asset != null, `missing pinned asset for ${key}`)
        assert.strictEqual(asset.id, name)
        assert.strictEqual(asset.size, size)
        assert.strictEqual(asset.hash, sha256)
        assert.strictEqual(asset.algo, 'sha256')
        assert.strictEqual(asset.url,
            `https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.4.1%2B1/${name}`)
        assert.strictEqual(asset.path, path.join('/data', 'runtime', nodearchName(nodeArch), name))
    }
})

function nodearchName(arch){
    return arch
}

test('non-pinned majors and unsupported platforms get no pinned asset', () => {
    assert.strictEqual(pinnedTemurinAsset(21, '/data', 'win32', 'x64'), null)
    assert.strictEqual(pinnedTemurinAsset(25, '/data', 'freebsd', 'x64'), null)
    assert.strictEqual(pinnedTemurinAsset(25, '/data', 'win32', 'ia32'), null)
    assert.strictEqual(pinnedAssetKey('win32', 'arm64'), null, 'no windows-arm64 Temurin JDK is published')
})
