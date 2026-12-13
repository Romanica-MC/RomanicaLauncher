// @ts-check
/**
 * jdkpin.js — the pinned player JDK, Temurin 25.0.4.1+1.
 *
 * The download path this replaces asked the Adoptium API for the
 * latest GA build at launch time and trusted whatever checksum came
 * back with it, so the JVM executing the game was the least-verified
 * artifact in the chain. The pin below names exact release assets
 * (URL + size + sha256) cross-checked against the
 * adoptium/temurin25-binaries jdk-25.0.4.1+1 release sidecars; the
 * windows JRE sidecar reproduces smoke.yml's TEMURIN_SHA256 exactly,
 * so CI and players now run the same Temurin release.
 *
 * Bump deliberately: update the table + smoke.yml together.
 */
const path = require('path')

const PINNED_TEMURIN_MAJOR = 25
const PINNED_TEMURIN_VERSION = '25.0.4.1+1'
const RELEASE_TAG = 'jdk-25.0.4.1%2B1'

const PINNED_ASSETS = {
    'windows-x64':   { name: 'OpenJDK25U-jdk_x64_windows_hotspot_25.0.4.1_1.zip',    size: 141167264, sha256: '00c847d804f4a78e9f04f2683faf14fed898535b177b7fc704486cb0284e9283' },
    'linux-x64':     { name: 'OpenJDK25U-jdk_x64_linux_hotspot_25.0.4.1_1.tar.gz',   size: 141329719, sha256: 'dbb698396d478e7fa2b1e50f4103324b2a99b90569ee27c33f2261f9215cf41e' },
    'linux-aarch64': { name: 'OpenJDK25U-jdk_aarch64_linux_hotspot_25.0.4.1_1.tar.gz', size: 140137820, sha256: '69df11a02cfa3ef7d7ca645e03edce6778ec090e100f6ae2b42097865730ac52' },
    'mac-x64':       { name: 'OpenJDK25U-jdk_x64_mac_hotspot_25.0.4.1_1.tar.gz',     size: 120256199, sha256: 'e6229d9504f7922053ab31821b9e6bee8761daf7b026a3476d1a027563009880' },
    'mac-aarch64':   { name: 'OpenJDK25U-jdk_aarch64_mac_hotspot_25.0.4.1_1.tar.gz', size: 136355078, sha256: '61979887f7506a24a57439ff99adb8b3a7fc89977d9cfe3b8984f58a981b7b9d' }
}

/**
 * Map a Node platform/arch pair onto a pinned asset key.
 *
 * @param {string} platform process.platform-style value.
 * @param {string} arch process.arch-style value.
 * @returns {string|null} The pin key, or null when no asset is pinned.
 */
function pinnedAssetKey(platform, arch){
    const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : platform
    const normalizedArch = arch === 'arm64' ? 'aarch64' : arch
    const key = `${os}-${normalizedArch}`
    return Object.prototype.hasOwnProperty.call(PINNED_ASSETS, key) ? key : null
}

/**
 * The pinned JDK download asset for this platform, shaped like the
 * asset helios-core's latestOpenJDK returns, or null when the major
 * is not pinned or no asset exists for the platform.
 *
 * @param {number} major Requested major version.
 * @param {string} dataDir Launcher data directory.
 * @param {string} [platform] Defaults to process.platform.
 * @param {string} [arch] Defaults to process.arch.
 * @returns {Object|null} Download asset with pinned sha256, or null.
 */
function pinnedTemurinAsset(major, dataDir, platform = process.platform, arch = process.arch){
    if(major !== PINNED_TEMURIN_MAJOR){
        return null
    }
    const key = pinnedAssetKey(platform, arch)
    if(key == null){
        return null
    }
    const pinned = PINNED_ASSETS[key]
    return {
        url: `https://github.com/adoptium/temurin25-binaries/releases/download/${RELEASE_TAG}/${pinned.name}`,
        size: pinned.size,
        id: pinned.name,
        hash: pinned.sha256,
        algo: 'sha256',
        // Same runtime directory helios-core's downloader uses.
        path: path.join(dataDir, 'runtime', arch, pinned.name)
    }
}

exports.PINNED_TEMURIN_MAJOR = PINNED_TEMURIN_MAJOR
exports.PINNED_TEMURIN_VERSION = PINNED_TEMURIN_VERSION
exports.PINNED_ASSETS = PINNED_ASSETS
exports.pinnedAssetKey = pinnedAssetKey
exports.pinnedTemurinAsset = pinnedTemurinAsset
