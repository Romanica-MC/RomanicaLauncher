const test   = require('node:test')
const assert = require('node:assert')
const crypto = require('crypto')
const AdmZip = require('adm-zip')
const fs     = require('fs-extra')
const http   = require('http')
const os     = require('os')
const path   = require('path')

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'validate-distro.cjs')

function buildJar(meta, nested = {}) {
    const zip = new AdmZip()
    zip.addFile('fabric.mod.json', Buffer.from(JSON.stringify(meta)))
    for (const [name, buf] of Object.entries(nested)) {
        zip.addFile('META-INF/jars/' + name, buf)
    }
    return zip.toBuffer()
}

function md5(buf) { return crypto.createHash('md5').update(buf).digest('hex') }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex') }

function startJarServer(files) {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const body = files[req.url]
            if (!body) {
                res.writeHead(404, { 'Content-Length': 0 })
                res.end()
                return
            }
            res.writeHead(200, { 'Content-Length': body.length })
            res.end(body)
        })
        server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }))
    })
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

function fabricModule(id, base, urlPath, buf, overrides = {}) {
    return {
        id,
        name: id,
        type: 'FabricMod',
        artifact: {
            size: buf.length,
            MD5: md5(buf),
            sha256: sha256(buf),
            url: `${base}${urlPath}`,
            ...overrides
        }
    }
}

async function runValidator(t, distro, extraArgs = []) {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-validate-distro-'))
    t.after(() => fs.remove(workDir))
    const distroPath = path.join(workDir, 'distribution.json')
    await fs.writeJson(distroPath, distro)
    const result = await new Promise((resolve) => {
        const { execFile } = require('child_process')
        execFile(process.execPath, [SCRIPT, '--distro', distroPath, ...extraArgs], { timeout: 60000 }, (error, stdout, stderr) => {
            resolve({ code: error ? error.code : 0, output: `${stdout}\n${stderr}` })
        })
    })
    return result
}

test('FabricMod with incompatible depends.minecraft is rejected (mc-version)', { timeout: 30000 }, async (t) => {
    const meta = { id: 'example:mod', version: '1.0.0', depends: { minecraft: '>=27.0' } }
    const buf = buildJar(meta)
    const { server, base } = await startJarServer({ '/mod.jar': buf })
    t.after(() => new Promise(resolve => server.close(resolve)))

    const mod = fabricModule('example:mod:1.0', base, '/mod.jar', buf)
    const result = await runValidator(t, distroWith([mod]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /mc-version/)
})

test('FabricMod with an unresolved dependency id is rejected (dep-missing)', { timeout: 30000 }, async (t) => {
    const meta = { id: 'consumer:mod', version: '1.0.0', depends: { minecraft: '*', 'fabric-api': '*' } }
    const buf = buildJar(meta)
    const { server, base } = await startJarServer({ '/consumer.jar': buf })
    t.after(() => new Promise(resolve => server.close(resolve)))

    const mod = fabricModule('consumer:mod:1.0', base, '/consumer.jar', buf)
    const result = await runValidator(t, distroWith([mod]))
    assert.strictEqual(result.code, 1, result.output)
    assert.match(result.output, /dep-missing/)
})

test('Jar-in-Jar provider resolves a dependency that is only bundled (jij)', { timeout: 30000 }, async (t) => {
    const nestedBuf = buildJar({ id: 'fabric-api', version: '0.2.0', depends: { minecraft: '*' } })
    const carrierBuf = buildJar(
        { id: 'carrier:mod', version: '1.0.0', depends: { minecraft: '*' } },
        { 'fabric-api.jar': nestedBuf }
    )
    const consumerBuf = buildJar(
        { id: 'consumer:mod', version: '1.0.0', depends: { minecraft: '*', 'fabric-api': '>=0.1' } }
    )
    const { server, base } = await startJarServer({
        '/carrier.jar': carrierBuf,
        '/consumer.jar': consumerBuf
    })
    t.after(() => new Promise(resolve => server.close(resolve)))

    const carrier = fabricModule('carrier:mod:1.0', base, '/carrier.jar', carrierBuf)
    const consumer = fabricModule('consumer:mod:1.0', base, '/consumer.jar', consumerBuf)
    const result = await runValidator(t, distroWith([carrier, consumer]))
    assert.strictEqual(result.code, 0, result.output)
})