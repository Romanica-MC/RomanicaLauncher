'use strict'

/**
 * Release asset gate (issue #233).
 *
 * The release workflow's finalize job used to check only the three Windows
 * files, so a Windows-only release could be published even though the macOS
 * and Linux installers and their update feeds were missing. This script
 * lists every asset a published release needs and fails with a non-zero
 * exit code when any of them is absent.
 *
 * Usage:
 *   node scripts/check-release-assets.cjs <version> < asset-names.txt
 *   node scripts/check-release-assets.cjs <version> name1 name2 ...
 *
 * Asset names come from stdin (one per line) and/or the remaining arguments.
 */

const fs = require('fs')

/**
 * Every asset a complete release must contain.
 *
 * Windows: installer, blockmap and the latest.yml update feed.
 * macOS: x64 and arm64 dmg with blockmaps, plus latest-mac.yml.
 * Linux: AppImage plus latest-linux.yml.
 *
 * @param {string} version Release version, with or without a leading "v".
 * @returns {string[]} Expected asset file names.
 */
function expectedAssets(version){
    const v = String(version == null ? '' : version).trim().replace(/^v/, '')
    return [
        'latest.yml',
        `Romanica-Launcher-setup-${v}.exe`,
        `Romanica-Launcher-setup-${v}.exe.blockmap`,
        'latest-mac.yml',
        `Romanica-Launcher-setup-${v}-x64.dmg`,
        `Romanica-Launcher-setup-${v}-x64.dmg.blockmap`,
        `Romanica-Launcher-setup-${v}-arm64.dmg`,
        `Romanica-Launcher-setup-${v}-arm64.dmg.blockmap`,
        'latest-linux.yml',
        `Romanica-Launcher-setup-${v}.AppImage`
    ]
}

/**
 * Names that are expected but not present in the release.
 *
 * @param {string} version Release version.
 * @param {string[]} actualNames Asset names that are present.
 * @returns {string[]} Missing asset names, in expected order.
 */
function missingAssets(version, actualNames){
    const have = new Set((Array.isArray(actualNames) ? actualNames : [])
        .map(name => String(name).trim())
        .filter(name => name.length > 0))
    return expectedAssets(version).filter(name => !have.has(name))
}

function readStdin(){
    try {
        return fs.readFileSync(0, 'utf8')
    } catch{
        return ''
    }
}

function main(argv){
    const version = argv[0]
    if(version == null || !/^v?\d+\.\d+\.\d+$/.test(version)){
        console.error('usage: node scripts/check-release-assets.cjs <version> [asset names...]')
        return 2
    }
    const fromStdin = readStdin().split(/\r?\n/)
    const names = [...fromStdin, ...argv.slice(1)]
    const missing = missingAssets(version, names)
    if(missing.length > 0){
        for(const name of missing){
            console.error(`missing ${name}`)
        }
        return 1
    }
    console.log(`release assets complete for ${version.replace(/^v/, '')} (${expectedAssets(version).length} files)`)
    return 0
}

if(require.main === module){
    process.exit(main(process.argv.slice(2)))
}

module.exports = { expectedAssets, missingAssets }
