#!/usr/bin/env node
/**
 * Captures the Electron launcher's launch command line for one fixed Romanica
 * profile and writes it to next/fixtures/command-line-0.2.9.json.
 *
 * The arrays come from the real app/assets/js/processbuilder.js at HEAD: the
 * same constructJVMArguments() and constructModList() calls build() makes.
 * Electron, ConfigManager, AdmZip and fs-extra are stubbed so the capture runs
 * under plain node, touches no user data or disk paths, and normalises the
 * platform to Windows x64. Re-running is byte-identical.
 *
 * Usage:
 *   node scripts/capture-command-line.cjs [outputPath]
 */
const child_process = require('child_process')
const fs = require('fs')
const nativePath = require('path')
const os = require('os')

const ROOT = nativePath.resolve(__dirname, '..')
const DEFAULT_OUT = nativePath.resolve(ROOT, 'next', 'fixtures', 'command-line-0.2.9.json')
const OUT_PATH = nativePath.resolve(process.argv[2] ?? DEFAULT_OUT)
const FABRIC_PROFILE_PATH = nativePath.join(ROOT, 'distribution', 'vendor', 'fabric-profile-26.3-0.20.1.json')

const FIXTURE_ROOT = 'C:/RomanicaFixture'
const INSTANCE_DIR = FIXTURE_ROOT + '/instances'
const COMMON_DIR = FIXTURE_ROOT + '/common'
const NATIVES_DIR = FIXTURE_ROOT + '/natives'
const JAVA_EXECUTABLE = FIXTURE_ROOT + '/java/bin/java.exe'

// Fixed Windows release so the version-manifest os.version rules never depend
// on the machine that runs the capture.
const WINDOWS_OS_RELEASE = '10.0.26100'

function installWin32PathForApp(){
    const Module = require('module')
    const originalLoad = Module._load
    const winPath = Object.assign({}, nativePath, nativePath.win32)
    const rootPrefix = ROOT + nativePath.sep
    Module._load = function(request, parent){
        if((request === 'path' || request === 'node:path') && parent != null && parent.filename != null && parent.filename.startsWith(rootPrefix)){
            return winPath
        }
        return originalLoad.apply(this, arguments)
    }
}

function normalizePlatform(){
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    Object.defineProperty(process, 'arch', { value: 'x64', configurable: true })
    os.release = () => WINDOWS_OS_RELEASE
    installWin32PathForApp()
}

function stubModule(request, exports){
    const resolved = require.resolve(request, { paths: [ROOT] })
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports }
    return resolved
}

function pathJoin(...parts){
    return nativePath.win32.join(...parts)
}

function buildServerProfile(){
    return {
        id: 'Romanica',
        name: 'Romanica',
        version: '1.0.0',
        address: 'play.romanica.net',
        minecraftVersion: '26.3',
        mainServer: true,
        autoconnect: true,
        javaOptions: {
            supported: '>=25',
            suggestedMajor: 25,
            distribution: 'TEMURIN',
            ram: { recommended: 4096, minimum: 2048 }
        },
        modules: [
            {
                id: 'net.fabricmc:fabric-loader:0.20.1',
                name: 'Fabric Loader',
                type: 'Fabric',
                required: { value: true, def: true },
                artifact: {},
                subModules: [
                    { id: 'fabric-loader-0.20.1-26.3', name: 'Fabric Version Manifest', type: 'VersionManifest', artifact: {} },
                    { id: 'org.ow2.asm:asm:9.10.1', name: 'org.ow2.asm:asm', type: 'Library', artifact: {} },
                    { id: 'net.fabricmc:sponge-mixin:0.17.5+mixin.0.8.7', name: 'net.fabricmc:sponge-mixin', type: 'Library', artifact: {} }
                ]
            },
            { id: 'net.imperiummc:imperium-client:0.2.0-beta.27', name: 'Imperium Client', type: 'FabricMod', artifact: {} },
            { id: 'com.modrinth:fabric-api:0.169.0-26.3', name: 'Fabric API', type: 'FabricMod', required: { value: true, def: true }, artifact: {} },
            { id: 'com.modrinth:sodium:mc26.3-0.9.4-fabric', name: 'Sodium', type: 'FabricMod', required: { value: false, def: true }, artifact: {} },
            { id: 'com.modrinth:lithium:mc26.3-0.26.6-fabric', name: 'Lithium', type: 'FabricMod', required: { value: false, def: true }, artifact: {} },
            { id: 'com.modrinth:iris:1.12.3-26.3-fabric', name: 'Iris Shaders', type: 'FabricMod', required: { value: false, def: false }, artifact: {} },
            { id: 'com.modrinth:modmenu:21.0.3', name: 'Mod Menu', type: 'FabricMod', required: { value: false, def: true }, artifact: {} }
        ]
    }
}

function lib(name, path){
    return { name, downloads: { artifact: { path } } }
}

function nativeLib(name, path, rules){
    return { name, rules, downloads: { artifact: { path } } }
}

function buildVanillaManifest(){
    return {
        id: '26.3',
        type: 'release',
        releaseTime: '2026-12-01T10:00:00+00:00',
        time: '2026-12-01T10:00:00+00:00',
        minimumLauncherVersion: 21,
        complianceLevel: 1,
        mainClass: 'net.minecraft.client.main.Main',
        assets: '26',
        assetIndex: {
            id: '26',
            sha1: '0000000000000000000000000000000000000000',
            size: 0,
            totalSize: 0,
            url: 'https://piston-meta.mojang.com/v1/packages/26/26.json'
        },
        javaVersion: { component: 'jdk', majorVersion: 25 },
        arguments: {
            game: [
                '--username', '${auth_player_name}',
                '--version', '${version_name}',
                '--gameDir', '${game_directory}',
                '--assetsDir', '${assets_root}',
                '--assetIndex', '${assets_index_name}',
                '--uuid', '${auth_uuid}',
                '--accessToken', '${auth_access_token}',
                '--clientId', '${clientid}',
                '--xuid', '${auth_xuid}',
                '--userType', '${user_type}',
                '--versionType', '${version_type}',
                {
                    rules: [{ action: 'allow', features: { is_demo_user: true } }],
                    value: '--demo'
                },
                {
                    rules: [{ action: 'allow', features: { has_custom_resolution: true } }],
                    value: ['--width', '${resolution_width}', '--height', '${resolution_height}']
                },
                {
                    rules: [{ action: 'allow', features: { has_quick_plays_support: true } }],
                    value: ['--quickPlayPath', '${quickPlayPath}']
                },
                {
                    rules: [{ action: 'allow', features: { is_quick_play_singleplayer: true } }],
                    value: ['--quickPlaySingleplayer', '${quickPlaySingleplayer}']
                },
                {
                    rules: [{ action: 'allow', features: { is_quick_play_multiplayer: true } }],
                    value: ['--quickPlayMultiplayer', '${quickPlayMultiplayer}']
                },
                {
                    rules: [{ action: 'allow', features: { is_quick_play_realms: true } }],
                    value: ['--quickPlayRealms', '${quickPlayRealms}']
                }
            ],
            jvm: [
                {
                    rules: [{ action: 'allow', os: { name: 'osx' } }],
                    value: ['-XstartOnFirstThread']
                },
                {
                    rules: [{ action: 'allow', os: { name: 'windows' } }],
                    value: '-XX:HeapDumpPath=MojangTricksIntelDriversForPerformance_javaw.exe_minecraft.exe.heapdump'
                },
                {
                    rules: [{ action: 'allow', os: { name: 'windows', version: '^10\\.' } }],
                    value: ['-Dos.name=Windows 10', '-Dos.version=10.0']
                },
                {
                    rules: [{ action: 'allow', os: { arch: 'x86' } }],
                    value: '-Xss1M'
                },
                '-Djava.library.path=${natives_directory}/java',
                '-Djna.tmpdir=${natives_directory}/jna',
                '-Dorg.lwjgl.system.SharedLibraryExtractPath=${natives_directory}/lwjgl',
                '-Dio.netty.native.workdir=${natives_directory}/netty',
                '-Dminecraft.launcher.brand=${launcher_name}',
                '-Dminecraft.launcher.version=${launcher_version}',
                '-cp',
                '${classpath}'
            ]
        },
        libraries: [
            lib('com.google.guava:guava:33.3.1-jre', 'com/google/guava/guava/33.3.1-jre/guava-33.3.1-jre.jar'),
            lib('com.google.code.gson:gson:2.11.0', 'com/google/code/gson/gson/2.11.0/gson-2.11.0.jar'),
            lib('com.mojang:brigadier:1.3.10', 'com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar'),
            lib('com.mojang:datafixerupper:8.0.16', 'com/mojang/datafixerupper/8.0.16/datafixerupper-8.0.16.jar'),
            lib('it.unimi.dsi:fastutil:8.5.15', 'it/unimi/dsi/fastutil/8.5.15/fastutil-8.5.15.jar'),
            lib('net.java.dev.jna:jna:5.15.0', 'net/java/dev/jna/jna/5.15.0/jna-5.15.0.jar'),
            lib('net.sf.jopt-simple:jopt-simple:5.0.4', 'net/sf/jopt-simple/jopt-simple/5.0.4/jopt-simple-5.0.4.jar'),
            lib('org.apache.logging.log4j:log4j-api:2.24.1', 'org/apache/logging/log4j/log4j-api/2.24.1/log4j-api-2.24.1.jar'),
            lib('org.apache.logging.log4j:log4j-core:2.24.1', 'org/apache/logging/log4j/log4j-core/2.24.1/log4j-core-2.24.1.jar'),
            lib('org.lwjgl:lwjgl:3.3.3', 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3.jar'),
            nativeLib('org.lwjgl:lwjgl:3.3.3:natives-windows', 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar',
                [{ action: 'allow', os: { name: 'windows' } }]),
            nativeLib('org.lwjgl:lwjgl:3.3.3:natives-windows-arm64', 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows-arm64.jar',
                [{ action: 'allow', os: { name: 'windows', arch: 'arm64' } }]),
            nativeLib('org.lwjgl:lwjgl:3.3.3:natives-windows-x86', 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows-x86.jar',
                [{ action: 'allow', os: { name: 'windows', arch: 'x86' } }]),
            lib('org.lwjgl:lwjgl-glfw:3.3.3', 'org/lwjgl/lwjgl-glfw/3.3.3/lwjgl-glfw-3.3.3.jar'),
            nativeLib('org.lwjgl:lwjgl-glfw:3.3.3:natives-windows', 'org/lwjgl/lwjgl-glfw/3.3.3/lwjgl-glfw-3.3.3-natives-windows.jar',
                [{ action: 'allow', os: { name: 'windows' } }]),
            lib('org.lwjgl:lwjgl-openal:3.3.3', 'org/lwjgl/lwjgl-openal/3.3.3/lwjgl-openal-3.3.3.jar'),
            nativeLib('org.lwjgl:lwjgl-openal:3.3.3:natives-windows', 'org/lwjgl/lwjgl-openal/3.3.3/lwjgl-openal-3.3.3-natives-windows.jar',
                [{ action: 'allow', os: { name: 'windows' } }]),
            lib('org.lwjgl:lwjgl-stb:3.3.3', 'org/lwjgl/lwjgl-stb/3.3.3/lwjgl-stb-3.3.3.jar'),
            nativeLib('org.lwjgl:lwjgl-stb:3.3.3:natives-windows', 'org/lwjgl/lwjgl-stb/3.3.3/lwjgl-stb-3.3.3-natives-windows.jar',
                [{ action: 'allow', os: { name: 'windows' } }]),
            lib('org.lwjgl:lwjgl-tinyfd:3.3.3', 'org/lwjgl/lwjgl-tinyfd/3.3.3/lwjgl-tinyfd-3.3.3.jar'),
            nativeLib('org.lwjgl:lwjgl-tinyfd:3.3.3:natives-windows', 'org/lwjgl/lwjgl-tinyfd/3.3.3/lwjgl-tinyfd-3.3.3-natives-windows.jar',
                [{ action: 'allow', os: { name: 'windows' } }])
        ]
    }
}

function buildModConfiguration(){
    return {
        id: 'Romanica',
        mods: {
            'com.modrinth:sodium': true,
            'com.modrinth:lithium': false,
            'com.modrinth:iris': true
        }
    }
}

function buildConfigValues(){
    return {
        maxRAM: '4G',
        minRAM: '512M',
        absoluteMinRAMGB: 2,
        absoluteMaxRAMGB: 8,
        jvmOptions: ['-XX:+UseZGC'],
        fullscreen: false,
        gameWidth: 1280,
        gameHeight: 720,
        autoConnect: true,
        skipAutoConnectOnce: false,
        highDetailTextures: false,
        packOptionWritesEnabled: false,
        effectsPackManaged: false
    }
}

function installStubs(){
    const config = buildConfigValues()
    const modConfiguration = buildModConfiguration()

    stubModule(nativePath.join(ROOT, 'app', 'assets', 'js', 'configmanager.js'), {
        getInstanceDirectory: () => INSTANCE_DIR,
        getCommonDirectory: () => COMMON_DIR,
        getTempNativeFolder: () => 'RomanicaFixtureNatives',
        getJavaExecutable: () => JAVA_EXECUTABLE,
        getAbsoluteMinRAM: (ram) => ram?.minimum != null ? ram.minimum / 1024 : config.absoluteMinRAMGB,
        getAbsoluteMaxRAM: () => config.absoluteMaxRAMGB,
        getMaxRAM: () => config.maxRAM,
        getMinRAM: () => config.minRAM,
        getJVMOptions: () => config.jvmOptions,
        getFullscreen: () => config.fullscreen,
        getGameWidth: () => config.gameWidth,
        getGameHeight: () => config.gameHeight,
        getAutoConnect: () => config.autoConnect,
        getSkipAutoConnectOnce: () => config.skipAutoConnectOnce,
        setSkipAutoConnectOnce: () => {},
        getModConfiguration: () => modConfiguration,
        getHighDetailTextures: () => config.highDetailTextures,
        getPackOptionWritesEnabled: () => config.packOptionWritesEnabled,
        getEffectsPackManaged: () => config.effectsPackManaged,
        setEffectsPackManaged: () => {},
        save: () => {}
    })

    // Natives jars are never opened during the capture; a fake zip keeps the
    // 1.19+ extraction branch on its real code path without real files.
    class FakeAdmZip {
        constructor(){
            this.entries = [
                { entryName: 'lwjgl.dll', isDirectory: false, getData: () => Buffer.from('fixture native') }
            ]
        }
        getEntries(){ return this.entries }
        writeZip(){ throw new Error('capture must never write a zip') }
    }
    stubModule('adm-zip', FakeAdmZip)

    // processbuilder must not create the fixed placeholder paths or write the
    // mod list file; record writes so the fixture can show the mod list.
    const fsExtraPath = require.resolve('fs-extra', { paths: [ROOT] })
    const realFsExtra = require(fsExtraPath)
    const writes = []
    stubModule(fsExtraPath, Object.assign({}, realFsExtra, {
        ensureDirSync: () => {},
        writeFileSync: (file, data) => { writes.push({ file: String(file), data: String(data) }) }
    }))

    return { config, modConfiguration, writes }
}

function gitShortSha(){
    try {
        return child_process.execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim()
    } catch {
        return null
    }
}

function clone(value){
    return JSON.parse(JSON.stringify(value))
}

function capture(){
    normalizePlatform()
    const stubs = installStubs()

    const { HeliosDistribution } = require('helios-core/common')
    const { Type } = require('helios-distribution-types')
    const ProcessBuilder = require(nativePath.join(ROOT, 'app', 'assets', 'js', 'processbuilder.js'))

    const packageJson = JSON.parse(fs.readFileSync(nativePath.join(ROOT, 'package.json'), 'utf8'))
    const modManifest = JSON.parse(fs.readFileSync(FABRIC_PROFILE_PATH, 'utf8'))
    const serverProfile = buildServerProfile()
    const vanillaManifest = buildVanillaManifest()
    const authUser = {
        displayName: 'FixturePlayer',
        uuid: '00000000-0000-0000-0000-000000000000',
        accessToken: 'fixture-access-token',
        type: 'microsoft'
    }
    const launchOptions = { quickConnect: true }

    // Fixed placeholder inputs, cloned before processbuilder mutates the
    // manifest's arguments arrays in place.
    const inputs = {
        server: clone(serverProfile),
        modConfiguration: clone(stubs.modConfiguration),
        config: clone(stubs.config),
        authUser: clone(authUser),
        launchOptions: clone(launchOptions),
        paths: {
            commonDir: COMMON_DIR,
            instanceDir: INSTANCE_DIR,
            gameDir: pathJoin(INSTANCE_DIR, serverProfile.id),
            nativesDirectory: NATIVES_DIR,
            libPath: pathJoin(COMMON_DIR, 'libraries'),
            javaExecutable: JAVA_EXECUTABLE
        },
        vanillaManifest: clone(vanillaManifest),
        modManifest: clone(modManifest)
    }

    const distribution = new HeliosDistribution({ servers: [serverProfile] }, COMMON_DIR, INSTANCE_DIR)
    const server = distribution.getServerById(serverProfile.id)
    const pb = new ProcessBuilder(server, clone(vanillaManifest), clone(modManifest), clone(authUser), packageJson.version, clone(launchOptions))

    // The argument-producing half of ProcessBuilder.build(), without the spawn.
    pb.setupLiteLoader()
    pb.usingFabricLoader = pb.server.modules.some(mdl => mdl.rawModule.type === Type.Fabric)
    const modObj = pb.resolveLaunchMods()
    const uberMods = modObj.fMods.concat(modObj.lMods)
    const jvmAndGame = pb.constructJVMArguments(uberMods, NATIVES_DIR)
    const modArgs = pb.constructModList(modObj.fMods)
    const combined = jvmAndGame.concat(modArgs)

    const mainIndex = combined.indexOf(modManifest.mainClass)
    if(mainIndex < 1){
        throw new Error('ProcessBuilder output has no main class; cannot split the command line')
    }
    const jvm = combined.slice(0, mainIndex)
    const game = combined.slice(mainIndex + 1)
    if(jvm.length === 0 || game.length === 0){
        throw new Error('ProcessBuilder produced an empty command line')
    }
    if(!jvm.includes('-cp')){
        throw new Error('ProcessBuilder output has no classpath argument')
    }

    const modListPath = pathJoin(INSTANCE_DIR, serverProfile.id, 'forgeMods.list')
    const modListWrite = stubs.writes.find(w => w.file === modListPath)
    const fixture = {
        capturedFrom: {
            launcherVersion: packageJson.version,
            gitCommit: gitShortSha(),
            minecraftVersion: serverProfile.minecraftVersion,
            serverId: serverProfile.id,
            platform: 'windows',
            arch: 'x64'
        },
        launcherVersion: packageJson.version,
        javaExecutable: JAVA_EXECUTABLE,
        mainClass: modManifest.mainClass,
        inputs,
        commandLine: {
            jvm,
            game
        },
        modListFile: modListWrite == null ? null : {
            path: modListWrite.file,
            content: modListWrite.data
        }
    }

    return fixture
}

try {
    const fixture = capture()
    const json = JSON.stringify(fixture, null, 2) + '\n'
    fs.mkdirSync(nativePath.dirname(OUT_PATH), { recursive: true })
    fs.writeFileSync(OUT_PATH, json, 'utf8')
    console.log(`capture-command-line: wrote ${nativePath.relative(ROOT, OUT_PATH)}`)
    console.log(`capture-command-line: jvm=${fixture.commandLine.jvm.length} game=${fixture.commandLine.game.length} launcherVersion=${fixture.launcherVersion}`)
} catch(err){
    console.error('capture-command-line: failed to capture the command line')
    console.error(err && err.stack ? err.stack : err)
    process.exit(1)
}
