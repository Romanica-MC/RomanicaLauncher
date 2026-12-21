const test   = require('node:test')
const assert = require('node:assert')
const crypto = require('crypto')
const fs     = require('fs-extra')
const http   = require('http')
const os     = require('os')
const path   = require('path')
const { execFile } = require('child_process')

/**
 * scripts/validate-distro.cjs against the index players actually poll
 * (issue #68). Players read the master index over HTTPS, but the validator
 * only ever read a local file, so an unpushed commit or a bad push left every
 * local check green on an index nobody receives. These cases prove:
 *   - an https URL for --distro is fetched and validated like a local index,
 *   - --compare fails on ANY semantic difference between the remote and the
 *     local index (a formatting-only difference must still pass), and
 *   - remote mode runs the same artifact checks, not just JSON parsing.
 */
const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'validate-distro.cjs')
const BODY = Buffer.from('romanica-remote-index-fixture-'.repeat(48))
const MD5 = crypto.createHash('md5').update(BODY).digest('hex')
const SHA256 = crypto.createHash('sha256').update(BODY).digest('hex')
const WRONG_SHA256 = '0'.repeat(64)

function startFixtureServer() {
    const state = { json: null, files: {} }
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            if(req.url === '/distribution.json') {
                const body = Buffer.from(JSON.stringify(state.json))
                res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length })
                res.end(body)
                return
            }
            const body = state.files[req.url]
            if(!body) {
                res.writeHead(404, { 'Content-Length': 0 })
                res.end()
                return
            }
            res.writeHead(200, { 'Content-Length': body.length })
            res.end(body)
        })
        server.listen(0, '127.0.0.1', () => resolve({
            server,
            base: `http://127.0.0.1:${server.address().port}`,
            state
        }))
    })
}

function distroWith(modules) {
    return {
        version: '1.0.0',
        servers: [{
            id: 'test',
            name: 'Test',
            version: '1.0.0',
            minecraftVersion: '26.3',
            modules
        }]
    }
}

function fileModule(base) {
    return {
        id: 'com.example:fixture:1.0',
        name: 'Fixture',
        type: 'File',
        artifact: {
            size: BODY.length,
            MD5,
            sha256: SHA256,
            url: `${base}/fixture.jar`
        }
    }
}

async function writeDistro(t, distro) {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-validate-remote-'))
    t.after(() => fs.remove(workDir))
    const distroPath = path.join(workDir, 'distribution.json')
    await fs.writeJson(distroPath, distro)
    return distroPath
}

async function runValidator(args) {
    return new Promise((resolve) => {
        execFile(process.execPath, [SCRIPT, ...args], { timeout: 60000 }, (error, stdout, stderr) => {
            resolve({ code: error ? error.code : 0, output: `${stdout}\n${stderr}` })
        })
    })
}

test('an https URL for --distro is fetched and validated (remote mode)', { timeout: 30000 }, async (t) => {
    const { server, base, state } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))
    state.files['/fixture.jar'] = BODY
    state.json = distroWith([fileModule(base)])

    const result = await runValidator(['--distro', `${base}/distribution.json`])
    assert.strictEqual(result.code, 0, result.output)
    assert.ok(result.output.includes(`Validating ${base}/distribution.json`), result.output)
})

test('remote mode runs the same artifact checks (a bad hash in the remote index fails)', { timeout: 30000 }, async (t) => {
    const { server, base, state } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))
    state.files['/fixture.jar'] = BODY
    const remote = distroWith([fileModule(base)])
    remote.servers[0].modules[0].artifact.sha256 = WRONG_SHA256
    state.json = remote

    const result = await runValidator(['--distro', `${base}/distribution.json`])
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /sha256/)
})

test('--compare fails when the remote index drifts from the local one', { timeout: 30000 }, async (t) => {
    const { server, base, state } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))
    state.files['/fixture.jar'] = BODY
    const local = distroWith([fileModule(base)])
    const localPath = await writeDistro(t, local)
    const remote = JSON.parse(JSON.stringify(local))
    remote.servers[0].version = '1.0.1' // semantic difference, but every artifact is still valid
    state.json = remote

    const result = await runValidator(['--distro', localPath, '--compare', `${base}/distribution.json`])
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /servers\[0\]\.version/)
})

test('--compare passes when the remote index differs only in formatting', { timeout: 30000 }, async (t) => {
    const { server, base, state } = await startFixtureServer()
    t.after(() => new Promise(resolve => server.close(resolve)))
    state.files['/fixture.jar'] = BODY
    const local = distroWith([fileModule(base)])
    const localPath = await writeDistro(t, local)
    // Same JSON semantics, different key order and whitespace.
    const remote = {
        servers: local.servers.map((s) => ({
            modules: s.modules,
            minecraftVersion: s.minecraftVersion,
            version: s.version,
            name: s.name,
            id: s.id
        })),
        version: local.version
    }
    state.json = remote

    const result = await runValidator(['--distro', localPath, '--compare', `${base}/distribution.json`])
    assert.strictEqual(result.code, 0, result.output)
})
