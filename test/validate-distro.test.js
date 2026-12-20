const test   = require('node:test')
const assert = require('node:assert')
const crypto = require('crypto')
const fs     = require('fs-extra')
const http   = require('http')
const os     = require('os')
const path   = require('path')
const { execFile } = require('child_process')

/**
 * scripts/validate-distro.cjs, exercised end-to-end against a loopback
 * fixture server (issue #2 item 3: the check must download every artifact
 * and fail on any size/hash mismatch or 404 — and must never pass an
 * empty index vacuously). The validator is a CLI script, so each case
 * spawns it as a child process rather than requiring it.
 */
const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'validate-distro.cjs')
const BODY = Buffer.from('romanica-distro-fixture-'.repeat(64))
const MD5 = crypto.createHash('md5').update(BODY).digest('hex')
const SHA256 = crypto.createHash('sha256').update(BODY).digest('hex')
const WRONG_MD5 = '0'.repeat(32)
const WRONG_SHA256 = '0'.repeat(64)
// Just over FULL_HASH_LIMIT (25 MiB) in scripts/validate-distro.cjs: default
// mode only probe-checks it, so only --full can prove its hash.
const LARGE_BODY = Buffer.alloc(25 * 1024 * 1024 + 1, 0x61)
const LARGE_MD5 = crypto.createHash('md5').update(LARGE_BODY).digest('hex')

function startFixtureServer(bodies = {}) {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            if(req.url.startsWith('/missing')) {
                res.writeHead(404, { 'Content-Length': 0 })
                res.end()
                return
            }
            const body = bodies[req.url] || BODY
            res.writeHead(200, { 'Content-Length': body.length })
            res.end(body)
        })
        server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }))
    })
}

function artifact(base, urlPath, overrides = {}) {
    return {
        size: BODY.length,
        MD5,
        sha256: SHA256,
        url: `${base}${urlPath}`,
        ...overrides
    }
}

function distroWith(modules) {
    return {
        version: '1.0.0',
        servers: [{
            id: 'test',
            name: 'Test',
            minecraftVersion: '26.3',
            modules
        }]
    }
}

function fileModule(base, urlPath, overrides) {
    return {
        id: 'com.example:fixture:1.0',
        name: 'Fixture',
        type: 'File',
        artifact: artifact(base, urlPath, overrides)
    }
}

async function runValidator(t, distro, extraArgs = []) {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-validate-distro-'))
    t.after(() => fs.remove(workDir))
    const distroPath = path.join(workDir, 'distribution.json')
    await fs.writeJson(distroPath, distro)
    const result = await new Promise((resolve) => {
        execFile(process.execPath, [SCRIPT, '--distro', distroPath, ...extraArgs], { timeout: 60000 }, (error, stdout, stderr) => {
            resolve({ code: error ? error.code : 0, output: `${stdout}\n${stderr}` })
        })
    })
    return result
}

test('a correct File module passes (size + md5 + sha256 verified)', { timeout: 30000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const result = await runValidator(t, distroWith([fileModule(base, '/fixture.jar')]))
    assert.strictEqual(result.code, 0, result.output)
    assert.match(result.output, /fully hashed \(size\+md5\+sha256\) \. 1/)
})

test('a wrong sha256 fails the run', { timeout: 30000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const result = await runValidator(t, distroWith([fileModule(base, '/fixture.jar', { sha256: WRONG_SHA256 })]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /sha256/)
})

test('a declared size that disagrees with the served bytes fails', { timeout: 30000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const result = await runValidator(t, distroWith([fileModule(base, '/fixture.jar', { size: BODY.length + 1 })]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /size/)
})

test('a 404 artifact fails the run', { timeout: 30000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const result = await runValidator(t, distroWith([fileModule(base, '/missing.jar')]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /404/)
})

test('a missing sha256 fails (MD5 alone is not accepted)', { timeout: 30000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const mod = fileModule(base, '/fixture.jar')
    delete mod.artifact.sha256
    const result = await runValidator(t, distroWith([mod]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /sha256/)
})

test('a wrong hash on a nested submodule fails (the walk is recursive)', { timeout: 30000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const parent = fileModule(base, '/parent.jar')
    parent.subModules = [{
        id: 'com.example:nested:1.0',
        name: 'Nested',
        type: 'File',
        artifact: artifact(base, '/nested.jar', { MD5: WRONG_MD5 })
    }]
    const result = await runValidator(t, distroWith([parent]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /nested/)
})

test('an index with zero modules fails instead of passing vacuously', { timeout: 30000 }, async (t) => {
    const result = await runValidator(t, distroWith([]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /refusing to pass an empty index/)
})

test('the volatile-manifest exemption applies by default but not under --full', { timeout: 60000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const distro = distroWith([fileModule(base, '/profile/json', { sha256: WRONG_SHA256 })])

    const relaxed = await runValidator(t, distro)
    assert.strictEqual(relaxed.code, 0, relaxed.output)

    const full = await runValidator(t, distro, ['--full'])
    assert.strictEqual(full.code, 1, full.output)
    assert.match(full.output, /sha256/)
})

test('--full hash-verifies artifacts larger than 25 MiB (default mode skips them)', { timeout: 120000 }, async (t) => {
    const { server, base } = await startFixtureServer({ '/large.jar': LARGE_BODY })
    t.after(() => new Promise(resolve => server.close(resolve)))

    const distro = distroWith([fileModule(base, '/large.jar', {
        size: LARGE_BODY.length,
        MD5: LARGE_MD5,
        sha256: WRONG_SHA256
    })])

    // Under the limit default mode would already hash; over it, it must skip.
    const relaxed = await runValidator(t, distro)
    assert.strictEqual(relaxed.code, 0, relaxed.output)
    assert.match(relaxed.output, /LARGE-SKIPPED/)

    // --full must download and hash it: the bad sha256 is only caught then.
    const full = await runValidator(t, distro, ['--full'])
    assert.strictEqual(full.code, 1, full.output)
    assert.match(full.output, /sha256/)
    assert.match(full.output, /fully hashed \(size\+md5\+sha256\) \. 1/)
})

test('a File module path escaping the instance fails', { timeout: 30000 }, async (t) => {
    const { server, base } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))

    const result = await runValidator(t, distroWith([fileModule(base, '/fixture.jar', { path: '../evil.jar' })]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /file-path/)
})
