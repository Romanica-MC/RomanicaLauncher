const test         = require('node:test')
const assert       = require('node:assert')
const { EventEmitter } = require('events')
const crypto       = require('crypto')
const fs           = require('fs-extra')
const http         = require('http')
const os           = require('os')
const path         = require('path')

const assetdlPath = path.resolve(__dirname, '..', 'app', 'assets', 'js', 'assetdl.js')
const { pickVerification, MAX_RETRIES, ImperiumRepair } = require(assetdlPath)
const { runReceiver } = require('../test-helpers/receiver')

const GOOD    = Buffer.from('A'.repeat(4096))
const CORRUPT = Buffer.from('B'.repeat(4096)) // same size, wrong content

function startFixtureServer(body) {
    return new Promise((resolve) => {
        let requests = 0
        const server = http.createServer((req, res) => {
            requests++
            res.writeHead(200, { 'Content-Length': body.length })
            res.end(body)
        })
        server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/file.jar`, requestCount: () => requests }))
    })
}

test('pickVerification prefers distro sha256 over the processor hash', () => {
    const asset = { id: 'com.example:mod:1.0', algo: 'md5', hash: 'd41d8cd98f00b204e9800998ecf8427e' }

    assert.deepStrictEqual(
        pickVerification(asset, { 'com.example:mod:1.0': 'a'.repeat(64) }),
        { algo: 'sha256', hash: 'a'.repeat(64) }
    )
    // No sha256 in the distro -> keep the validate-stage hash untouched.
    assert.deepStrictEqual(
        pickVerification(asset, {}),
        { algo: 'md5', hash: 'd41d8cd98f00b204e9800998ecf8427e' }
    )
})

test('same-size corrupt download is retried 3 times, then fails the sync', { timeout: 90000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-assetdl-'))
    t.after(() => fs.remove(workDir))
    const fixture = await startFixtureServer(CORRUPT)
    t.after(() => new Promise(resolve => fixture.server.close(resolve)))

    const dest = path.join(workDir, 'mod.jar')
    const events = await runReceiver([{
        id: 'com.example:mod:1.0',
        // Hash of the GOOD content: the served CORRUPT body has the exact
        // same size, so only hash verification can catch it.
        algo: 'md5',
        hash: crypto.createHash('md5').update(GOOD).digest('hex'),
        size: CORRUPT.length,
        url: fixture.url,
        path: dest
    }])

    // Initial attempt + 3 retries.
    assert.strictEqual(fixture.requestCount(), MAX_RETRIES + 1, 'expected 4 download attempts')
    assert.strictEqual(events.retries, MAX_RETRIES, 'expected 3 retry events')
    // The sync must fail with a verification error, never complete...
    assert.strictEqual(events.complete, false, 'download must not complete with an unverified file')
    assert.ok(events.error != null, 'expected an error message')
    assert.match(events.error.displayable, /failed verification/)
    assert.match(events.error.displayable, /mod\.jar/)
    // ...the receiver must exit non-zero so the launcher can never spawn the game...
    assert.notStrictEqual(events.exitCode, 0)
    // ...and the corrupt file must not be left behind for the next sync to trust.
    assert.strictEqual(await fs.pathExists(dest), false, 'corrupt file must be deleted')
})

test('matching download completes and the file stays on disk', { timeout: 90000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-assetdl-ok-'))
    t.after(() => fs.remove(workDir))
    const fixture = await startFixtureServer(CORRUPT)
    t.after(() => new Promise(resolve => fixture.server.close(resolve)))

    const dest = path.join(workDir, 'mod.jar')
    const events = await runReceiver([{
        id: 'com.example:mod:1.0',
        algo: 'md5',
        hash: crypto.createHash('md5').update(CORRUPT).digest('hex'),
        size: CORRUPT.length,
        url: fixture.url,
        path: dest
    }])

    assert.strictEqual(events.error, null)
    assert.strictEqual(events.complete, true)
    assert.strictEqual(events.exitCode, 0)
    assert.strictEqual(fixture.requestCount(), 1, 'a verified download needs no retries')
    assert.strictEqual((await fs.readFile(dest)).equals(CORRUPT), true)
})

function fakeRepair(){
    const repair = new ImperiumRepair('/common', '/instance', '/launcher', 'Romanica', false)
    const receiver = new EventEmitter()
    receiver.send = () => {}
    repair.receiver = receiver
    return { repair, receiver }
}

const settleWithin = (p, ms) => Promise.race([
    p,
    new Promise((_res, rej) => setTimeout(() => rej(new Error(`not settled within ${ms}ms`)), ms))
])

test('transmitter rejects instead of hanging when the receiver dies during verification', async () => {
    const { repair, receiver } = fakeRepair()
    const pending = repair.verifyFiles(() => {})
    receiver.emit('close', 1, null)
    await assert.rejects(settleWithin(pending, 1500), /receiver exited unexpectedly/)
})

test('transmitter rejects instead of hanging when the receiver dies during download', async () => {
    const { repair, receiver } = fakeRepair()
    const pending = repair.download(() => {})
    receiver.emit('close', 137, 'SIGKILL')
    await assert.rejects(settleWithin(pending, 1500), /receiver exited unexpectedly/)
})

// Regression test for issue #77: a retry restarts the file at byte 0, but the
// 250ms per-file progress throttle kept the failed attempt's timestamp, so the
// retry's first events were dropped and the UI stayed on the stale percentage.
// Date.now is frozen in the receiver child so the throttle decision does not
// depend on wall-clock timing: after an asset's first event, only a retry that
// clears the timestamp can emit again. The retry serves one byte first, so a
// reset throttle reports 0% and a stale one reports nothing at all.
test('a retried download resets progress throttling and aggregate accounting', { timeout: 90000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-assetdl-retry-'))
    t.after(() => fs.remove(workDir))
    const frozenClock = path.join(workDir, 'frozen-clock.js')
    await fs.writeFile(frozenClock, 'const frozen = Date.now()\nDate.now = () => frozen\n')

    const TOTAL = 4096
    const body = Buffer.from('R'.repeat(TOTAL))
    let requests = 0
    const server = http.createServer((_req, res) => {
        requests++
        res.writeHead(200, { 'Content-Length': TOTAL })
        if(requests === 1) {
            // Fail mid-transfer, after per-file progress advanced.
            res.write(body.subarray(0, TOTAL / 2))
            setTimeout(() => res.destroy(), 20)
            return
        }
        // Retry: one byte now, the rest later.
        res.write(body.subarray(0, 1))
        setTimeout(() => res.end(body.subarray(1)), 300)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise((resolve) => {
        server.closeAllConnections()
        server.close(resolve)
    }))

    const events = await runReceiver([{
        id: 'com.example:mod:1.0',
        algo: 'md5',
        hash: crypto.createHash('md5').update(body).digest('hex'),
        size: TOTAL,
        url: `http://127.0.0.1:${server.address().port}/file.jar`,
        path: path.join(workDir, 'mod.jar')
    }], { execArgv: ['--require', frozenClock] })

    assert.strictEqual(requests, 2, 'the fixture must fail once then succeed')
    assert.strictEqual(events.complete, true)
    assert.strictEqual(events.error, null)

    // Aggregate progress restarts when the retry rewinds the file and never
    // leaves 0..100.
    const progress = events.messages
        .filter((m) => m.response === 'downloadProgress')
        .map((m) => m.percent)
    assert.ok(progress.length > 0, 'expected aggregate progress events')
    assert.ok(progress.every((p) => p >= 0 && p <= 100), `aggregate percent out of range: ${progress}`)
    assert.ok(progress.some((p, i) => i > 0 && p < progress[i - 1]), `aggregate progress never reset: ${progress}`)

    // Per-file progress: the retry's first event must describe the restarted
    // file (1 byte), not be throttled away by the previous attempt's timestamp.
    const retryAt = events.messages.findIndex((m) => m.response === 'downloadRetry')
    assert.ok(retryAt >= 0, 'expected a retry event')
    const firstFileAfterRetry = events.messages.slice(retryAt).find((m) => m.response === 'downloadFile')
    assert.ok(firstFileAfterRetry != null, 'the retry emitted no per-file progress')
    assert.strictEqual(firstFileAfterRetry.percent, 0,
        `the retry's first progress event must restart at 0%, got ${firstFileAfterRetry.percent}%`)
})
