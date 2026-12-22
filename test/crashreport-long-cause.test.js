/**
 * Issue #96: an over-long `cause` (a modded crash's `Caused by:` line is
 * routinely >200 chars) must be clamped to the endpoint limit, not
 * rejected. The module documents that it clamps the payload; these tests
 * pin that for `cause` too.
 */
const test   = require('node:test')
const assert = require('node:assert')
const http   = require('node:http')

const CrashReport = require('../app/main/crashreport')

const META = { launcher: 'RomanicaLauncher', launcherVersion: '0.2.9', platform: 'win32' }

/**
 * Start a one-request fixture server.
 *
 * @param {function(Object, Object, function(Object))} handler Receives the
 * parsed body, the raw request, and a finish(response) callback.
 * @returns {Promise.<{server: http.Server, url: string}>}
 */
function fixtureServer(handler){
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const chunks = []
            req.on('data', (chunk) => chunks.push(chunk))
            req.on('end', () => {
                let body = null
                try {
                    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
                } catch(_err){
                    body = null
                }
                handler(body, req, (response) => {
                    res.writeHead(response.status, { 'Content-Type': 'application/json' })
                    res.end(JSON.stringify(response.body))
                })
            })
        })
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, url: `http://127.0.0.1:${server.address().port}/api/v2/client/crash-report` })
        })
    })
}

test('buildBody clamps an over-long cause instead of rejecting it (issue #96)', () => {
    const built = CrashReport.buildBody({ cause: 'x'.repeat(500), logTail: 'log' }, META)

    assert.strictEqual(built.ok, true, 'a long cause must be clamped, not rejected')
    assert.ok(Buffer.byteLength(built.body.cause, 'utf8') <= CrashReport.LIMITS.cause)
    assert.strictEqual(built.body.cause, 'x'.repeat(CrashReport.LIMITS.cause))
})

test('buildBody cuts a multi-byte cause on a code point boundary (issue #96)', () => {
    const built = CrashReport.buildBody({ cause: '\u263A'.repeat(300), logTail: 'log' }, META)

    assert.strictEqual(built.ok, true)
    assert.ok(Buffer.byteLength(built.body.cause, 'utf8') <= CrashReport.LIMITS.cause)
    assert.ok(built.body.cause.endsWith('\u263A'), 'the cut must not split a code point')
})

test('upload sends a clamped over-long cause instead of failing before the POST (issue #96)', { timeout: 10000 }, async (t) => {
    let seen = null
    const { server, url } = await fixtureServer((body, _req, finish) => {
        seen = body
        finish({ status: 200, body: { id: 'long-cause', url: 'https://api.romanica.net/crash/long-cause', truncated: false } })
    })
    t.after(() => new Promise((resolve) => server.close(resolve)))

    const result = await CrashReport.upload({ cause: 'x'.repeat(500), logTail: 'log' }, { endpoint: url, meta: META })

    assert.strictEqual(result.ok, true, `the upload must reach the endpoint (got ${JSON.stringify(result)})`)
    assert.ok(seen != null, 'the request must actually be POSTed')
    assert.ok(Buffer.byteLength(seen.cause, 'utf8') <= CrashReport.LIMITS.cause)
})
