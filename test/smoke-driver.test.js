const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')
const { EventEmitter } = require('events')

const smoke = require('./smoke/launch-smoke.cjs')
const { stubModule } = require('../test-helpers/stubs')

// runSmoke seeds the ISOLATED temp smoke userData (never %APPDATA%); the APPDATA
// stub only exercises the real-profile overlap guard below. Each test gets its
// own temp app-data directory, removed after the test finishes.
async function useTempAppData(t){
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-smoke-appdata-'))
    const previous = process.env.APPDATA
    process.env.APPDATA = dir
    t.after(async () => {
        if(previous === undefined){
            delete process.env.APPDATA
        } else {
            process.env.APPDATA = previous
        }
        await fs.remove(dir)
    })
    return dir
}

/* ------------------------------------------------------------------ */
/* 1. The pre-seeded config parses through the real ConfigManager      */
/* ------------------------------------------------------------------ */

test('the pre-seeded config survives ConfigManager load() intact', { timeout: 20000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-smoke-cfg-'))
    t.after(() => fs.remove(workDir))
    await useTempAppData(t)

    const javaExec = path.join(workDir, 'jre', 'bin', 'javaw.exe')
    const dataDir = path.join(workDir, 'data')
    const config = smoke.buildSmokeConfig({
        serverId: 'ImperiumMC',
        uuid: '00000000-0000-0000-0000-000000000000',
        name: 'SmokeTest',
        dataDir,
        javaExec
    })

    // Seed the module cache with an electron stub so configmanager (which
    // only needs app.getPath) loads under plain node, even when the
    // electron devDependency is not installed.
    const electronPath = stubModule('electron', { app: { getPath: (_name) => workDir } })
    t.after(() => {
        delete require.cache[electronPath]
        const configManagerPath = path.resolve(__dirname, '..', 'app', 'assets', 'js', 'configmanager.js')
        delete require.cache[configManagerPath]
    })

    const ConfigManager = require('../app/assets/js/configmanager')

    // Write the seeded config exactly where the launcher will read it and
    // run the real loader.
    await fs.ensureDir(workDir)
    await fs.writeFile(path.join(workDir, 'config.json'), JSON.stringify(config, null, 4))
    ConfigManager.load()

    assert.strictEqual(ConfigManager.getSelectedServer(), 'ImperiumMC')
    const account = ConfigManager.getSelectedAccount()
    assert.ok(account != null, 'selected account must resolve')
    assert.strictEqual(account.accessToken, '0')
    assert.strictEqual(account.displayName, 'SmokeTest')
    assert.strictEqual(account.type, 'mojang')
    assert.strictEqual(ConfigManager.getJavaExecutable('ImperiumMC'), javaExec)
    assert.strictEqual(ConfigManager.getAutoConnect(), false, 'autoConnect must stay off (title screen only)')
    assert.strictEqual(ConfigManager.getLaunchDetached(), false, 'launchDetached must keep javaw in the launcher tree')
    assert.strictEqual(ConfigManager.getMinRAM('ImperiumMC'), '512M')
    assert.deepStrictEqual(ConfigManager.getJVMOptions('ImperiumMC'), config.javaConfig.ImperiumMC.jvmOptions)

    // The seeded account is byte-identical in shape to what the launcher
    // itself serializes via addMojangAuthAccount.
    const canonical = ConfigManager.addMojangAuthAccount(
        '11111111-1111-1111-1111-111111111111', '0', 'SmokeTest', 'SmokeTest')
    assert.deepStrictEqual(
        Object.keys(config.authenticationDatabase['00000000-0000-0000-0000-000000000000']).sort(),
        Object.keys(canonical).sort()
    )
})

/* ------------------------------------------------------------------ */
/* 2. Marker classification                                            */
/* ------------------------------------------------------------------ */

test('scanLog classifies the title-screen marker as a pass', () => {
    const verdict = smoke.scanLog([
        '[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.16.9',
        '[Render thread/INFO]: Backend library: LWJGL version: 3.3.6',
        '[Render thread/INFO]: Reloading ResourceManager: vanilla',
        '[Render thread/INFO]: Sound engine started'
    ].join('\n'))
    assert.strictEqual(verdict.passed, true)
    assert.strictEqual(verdict.failed, false)
})

test('scanLog classifies each startup failure marker as a fail', () => {
    const failures = [
        'java.lang.UnsatisfiedLinkError: Failed to locate library: lwjgl.dll',
        'net.fabricmc.loader.impl.FormattedException: Could not execute entrypoint stage \'main\'',
        'Mixin apply failed for mixin foo',
        'Exception in thread "Render thread" java.lang.IllegalStateException',
        'Crash report saved to .\\crash-reports\\crash-2026-10-18_10.00.00-client.txt',
        'Failed to create window'
    ]
    for(const line of failures){
        const verdict = smoke.scanLog(`[main/INFO]: booting\n${line}\n`)
        assert.strictEqual(verdict.failed, true, `expected failure for: ${line}`)
        assert.strictEqual(verdict.passed, false)
    }
})

test('scanLog fails closed even when a pass marker also appears', () => {
    const verdict = smoke.scanLog('Sound engine started\njava.lang.UnsatisfiedLinkError: boom')
    assert.strictEqual(verdict.failed, true)
    assert.strictEqual(verdict.passed, false)
})

test('scanLog stays neutral on ordinary boot noise', () => {
    const verdict = smoke.scanLog('[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.16.9')
    assert.deepStrictEqual(verdict, { passed: false, failed: false, match: null })
})

/* ------------------------------------------------------------------ */
/* 3. Pure helpers                                                     */
/* ------------------------------------------------------------------ */

test('userDataDir follows the productName the way Electron names userData', () => {
    const pkg = { name: 'romanicalauncher', productName: 'Romanica Launcher' }
    assert.strictEqual(
        smoke.userDataDir(pkg, path.join('C:', 'Users', 'runner', 'AppData', 'Roaming')),
        path.join('C:', 'Users', 'runner', 'AppData', 'Roaming', 'Romanica Launcher')
    )
    assert.strictEqual(
        smoke.userDataDir({ name: 'fallback' }, path.join('X:', 'AppData')),
        path.join('X:', 'AppData', 'fallback')
    )
})

test('parseArgs converts kebab-case flags to camelCase keys', () => {
    const parsed = smoke.parseArgs([
        '--exe', 'dist/win-unpacked/Romanica Launcher.exe',
        '--data-dir', 'D:/smoke-data',
        '--java-home', 'D:/jre',
        '--artifacts-dir', 'D:/artifacts',
        '--mesa', 'D:/mesa/x64/opengl32.dll',
        '--server', 'ImperiumMC'
    ])
    assert.strictEqual(parsed.exe, 'dist/win-unpacked/Romanica Launcher.exe')
    assert.strictEqual(parsed.dataDir, 'D:/smoke-data')
    assert.strictEqual(parsed.javaHome, 'D:/jre')
    assert.strictEqual(parsed.artifactsDir, 'D:/artifacts')
    assert.strictEqual(parsed.mesa, 'D:/mesa/x64/opengl32.dll')
    assert.strictEqual(parsed.server, 'ImperiumMC')
})

/* ------------------------------------------------------------------ */
/* 4. runSmoke with a mocked spawn                                     */
/* ------------------------------------------------------------------ */

/**
 * Build a fake launcher process and the disk state runSmoke expects.
 */
async function makeFixture(t, { logLines }){
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-smoke-run-'))
    t.after(() => fs.remove(workDir))
    // Never share the fixed temp smoke userData path between tests or nested
    // runs: point runSmoke at this fixture's own temp directory instead.
    const userDataDir = path.join(workDir, 'smoke-userdata')
    const previousSmokeUserData = process.env.IMPERIUM_SMOKE_USERDATA
    process.env.IMPERIUM_SMOKE_USERDATA = userDataDir
    t.after(() => {
        if(previousSmokeUserData === undefined){
            delete process.env.IMPERIUM_SMOKE_USERDATA
        } else {
            process.env.IMPERIUM_SMOKE_USERDATA = previousSmokeUserData
        }
    })
    await useTempAppData(t)

    const javaHome = path.join(workDir, 'jre')
    await fs.ensureDir(path.join(javaHome, 'bin'))
    await fs.writeFile(path.join(javaHome, 'bin', 'javaw.exe'), 'fake')
    // The driver looks for bin/java off Windows.
    await fs.writeFile(path.join(javaHome, 'bin', 'java'), 'fake')
    const mesaDll = path.join(workDir, 'mesa', 'opengl32.dll')
    await fs.ensureDir(path.dirname(mesaDll))
    await fs.writeFile(mesaDll, 'fake mesa dll')
    await fs.writeFile(path.join(path.dirname(mesaDll), 'libgallium_wgl.dll'), 'fake mesa driver')

    const dataDir = path.join(workDir, 'data')
    const artifactsDir = path.join(workDir, 'artifacts')

    const child = new EventEmitter()
    child.pid = 4242
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}

    const events = { killed: 0 }
    const spawnImpl = () => {
        // The launcher announces the spawn, then the "game" writes its log.
        setImmediate(() => child.stdout.emit('data', Buffer.from('[SMOKE] game spawned\n')))
        if(logLines != null){
            setImmediate(async () => {
                await fs.ensureDir(path.join(dataDir, 'instances', 'ImperiumMC', 'logs'))
                await fs.writeFile(
                    path.join(dataDir, 'instances', 'ImperiumMC', 'logs', 'latest.log'),
                    logLines.join('\n')
                )
            })
        }
        return child
    }

    return {
        workDir, dataDir, userDataDir, javaHome, mesaDll, artifactsDir, child, events,
        options: {
            exe: path.join(workDir, 'Romanica Launcher.exe'),
            dataDir,
            javaHome,
            mesaDll,
            artifactsDir,
            serverId: 'ImperiumMC',
            pollMs: 10,
            syncTimeoutMs: 5000,
            gameTimeoutMs: 5000
        },
        deps: {
            spawnImpl,
            kill: () => {
                events.killed++
                child.emit('exit', 0)
            }
        }
    }
}

test('runSmoke passes when the game log reaches the title screen', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, {
        logLines: [
            '[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.16.9',
            '[Render thread/INFO]: Sound engine started'
        ]
    })
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, true, result.reason)
    assert.strictEqual(fixture.events.killed, 1, 'the process tree must be cleaned up')
    // Mesa was placed next to javaw.exe before the launch.
    assert.strictEqual(fs.existsSync(path.join(fixture.javaHome, 'bin', 'opengl32.dll')), true)
    // ...with the driver it loads (opengl32.dll alone has no WGL: run 40447167447).
    assert.strictEqual(fs.existsSync(path.join(fixture.javaHome, 'bin', 'libgallium_wgl.dll')), true)
    // The seeded config landed in the ISOLATED smoke userData — and never in the
    // profile-shaped path under APPDATA (the 2026-10-24 clobber regression).
    const uDir = fixture.userDataDir
    assert.strictEqual(fs.existsSync(path.join(uDir, 'config.json')), true)
    const profileShaped = smoke.userDataDir(
        JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')),
        process.env.APPDATA)
    assert.strictEqual(fs.existsSync(path.join(profileShaped, 'config.json')), false,
        'runSmoke must never seed the real profile path')
    // The launcher log and the game log snapshot were kept as artifacts.
    assert.strictEqual(fs.existsSync(path.join(fixture.artifactsDir, 'launcher-stdout.log')), true)
    assert.strictEqual(fs.existsSync(path.join(fixture.artifactsDir, 'latest.log')), true)
})

test('runSmoke resets the data dir and artifacts dir, so a previous run\'s files are not reused', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, { logLines: null })
    // Leftovers from an earlier run at the same paths: a game-dir
    // latest.log that already holds the title-screen marker, a stale
    // hs_err file in the game dir, and stale files in the artifacts dir.
    const logs = path.join(fixture.dataDir, 'instances', 'ImperiumMC', 'logs')
    await fs.ensureDir(logs)
    await fs.writeFile(path.join(logs, 'latest.log'), '[Render thread/INFO]: Sound engine started\n')
    await fs.writeFile(path.join(fixture.dataDir, 'instances', 'ImperiumMC', 'hs_err_pid999.log'), 'stale crash\n')
    await fs.ensureDir(fixture.artifactsDir)
    await fs.writeFile(path.join(fixture.artifactsDir, 'latest.log'), 'stale from a previous run\n')
    await fs.writeFile(path.join(fixture.artifactsDir, 'hs_err_pid999.log'), 'stale\n')
    fixture.options.gameTimeoutMs = 300
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    // The current run produced no game log, so it must fail...
    assert.strictEqual(result.ok, false, result.reason)
    // ...and the leftovers must not survive as this run's output.
    assert.strictEqual(fs.existsSync(path.join(logs, 'latest.log')), false,
        'the previous run\'s latest.log must be removed with the reset data dir')
    assert.strictEqual(fs.existsSync(path.join(fixture.dataDir, 'instances', 'ImperiumMC', 'hs_err_pid999.log')), false,
        'a stale hs_err file must not survive the reset')
    assert.strictEqual(fs.existsSync(path.join(fixture.artifactsDir, 'latest.log')), false,
        'a stale latest.log must not become an artifact of this run')
    assert.strictEqual(fs.existsSync(path.join(fixture.artifactsDir, 'hs_err_pid999.log')), false,
        'a stale hs_err must not become an artifact of this run')
})

test('runSmoke fails when the game log shows a startup failure', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, {
        logLines: [
            '[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.16.9',
            'java.lang.UnsatisfiedLinkError: Failed to locate library: lwjgl.dll'
        ]
    })
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, false)
    assert.match(result.reason, /UnsatisfiedLinkError|failure marker/)
    assert.strictEqual(fixture.events.killed, 1)
})

test('runSmoke fails when the launcher dies before spawning the game', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, { logLines: null })
    fixture.deps.spawnImpl = () => {
        const child = new EventEmitter()
        child.pid = 4242
        child.stdout = new EventEmitter()
        child.stderr = new EventEmitter()
        child.kill = () => {}
        setImmediate(() => child.emit('exit', 1))
        return child
    }
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, false)
    assert.match(result.reason, /launcher exited with code 1 before spawning/)
})

test('runSmoke fails when the launcher reports a pipeline failure', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, { logLines: null })
    fixture.deps.spawnImpl = () => {
        const child = new EventEmitter()
        child.pid = 4242
        child.stdout = new EventEmitter()
        child.stderr = new EventEmitter()
        child.kill = () => {}
        setImmediate(() => child.stdout.emit('data', Buffer.from('[SMOKE] launch pipeline reported failure\n')))
        return child
    }
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, false)
    assert.match(result.reason, /pipeline failure/)
})

test('runSmoke times out when the title screen never appears', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, {
        logLines: ['[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.16.9']
    })
    fixture.options.gameTimeoutMs = 300
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, false)
    assert.match(result.reason, /timed out waiting for the title-screen/)
})

test('runSmoke fails when the game never writes a log, even with the natives guard green', { timeout: 20000 }, async (t) => {
    // CI runs 0.2.6-0.2.8: spawn + natives guard markers, then no latest.log for
    // the whole window. That proves nothing about the game and must not pass.
    const fixture = await makeFixture(t, { logLines: null })
    const spawnImpl = fixture.deps.spawnImpl
    fixture.deps.spawnImpl = (...args) => {
        const child = spawnImpl(...args)
        setImmediate(() => child.stdout.emit('data', Buffer.from('[SMOKE] lwjgl.dll present in the resolved natives folder\n')))
        return child
    }
    fixture.options.gameTimeoutMs = 300
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, false, result.reason)
    assert.match(result.reason, /no latest\.log/)
})

test('runSmoke fails as soon as the game exits before the title screen', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, {
        logLines: ['[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1']
    })
    const spawnImpl = fixture.deps.spawnImpl
    fixture.deps.spawnImpl = (...args) => {
        const child = spawnImpl(...args)
        setTimeout(() => child.stdout.emit('data', Buffer.from('[ProcessBuilder]: Exited with code -1\n')), 50)
        return child
    }
    fixture.options.gameTimeoutMs = 10000
    const started = Date.now()
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, false, result.reason)
    assert.match(result.reason, /exited \(code -1\) before the title screen/)
    assert.ok(Date.now() - started < 5000, 'does not wait out the whole window')
})

test('runSmoke rejects a missing java executable before spawning anything', { timeout: 20000 }, async (t) => {
    const fixture = await makeFixture(t, { logLines: null })
    fixture.options.javaHome = path.join(fixture.workDir, 'no-java')
    fixture.deps.spawnImpl = () => {
        throw new Error('spawn must not be reached')
    }
    const result = await smoke.runSmoke(fixture.options, fixture.deps)

    assert.strictEqual(result.ok, false)
    assert.match(result.reason, /java executable not found/)
})
