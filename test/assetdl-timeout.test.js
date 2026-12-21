const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const http   = require('http')
const os     = require('os')
const path   = require('path')

const assetdlPath = path.resolve(__dirname, '..', 'app', 'assets', 'js', 'assetdl.js')
const { MAX_RETRIES } = require(assetdlPath)
const { runReceiver } = require('../test-helpers/receiver')

// A CDN edge / proxy / dropped Wi-Fi that accepts the connection and then
// never sends a byte: no response, no error, no progress.
function startStallingServer() {
    return new Promise((resolve) => {
        let requests = 0
        const sockets = new Set()
        const server = http.createServer((_req, _res) => {
            requests++
            // Deliberately never respond.
        })
        server.on('connection', (socket) => {
            sockets.add(socket)
            socket.on('close', () => sockets.delete(socket))
        })
        server.listen(0, '127.0.0.1', () => resolve({
            url: `http://127.0.0.1:${server.address().port}/stalled.jar`,
            requestCount: () => requests,
            close: () => new Promise((done) => {
                for(const socket of sockets) {
                    socket.destroy()
                }
                server.close(done)
            })
        }))
    })
}

// Regression test for issue #69: the download stream had no timeout, so a
// connection that opened and then stalled never rejected, the retry ladder
// never ran and the launch hung forever. With a short injected timeout the
// stalled transfer must fail each attempt, retry MAX_RETRIES times, and end
// in the actionable download-failure error instead of a spinner.
test('a stalled download times out into the retry ladder and fails the sync', { timeout: 120000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-assetdl-stall-'))
    t.after(() => fs.remove(workDir))
    const fixture = await startStallingServer()
    t.after(() => fixture.close())

    const events = await runReceiver([{
        id: 'com.example:mod:1.0',
        algo: 'md5',
        hash: 'd41d8cd98f00b204e9800998ecf8427e',
        size: 4096,
        url: fixture.url,
        path: path.join(workDir, 'mod.jar')
    }], {
        env: {
            ASSETDL_IDLE_TIMEOUT_MS: '500',
            ASSETDL_REQUEST_TIMEOUT_MS: '1500'
        },
        timeoutMs: 45000
    })

    // Every attempt must actually reach the server and time out...
    assert.strictEqual(fixture.requestCount(), MAX_RETRIES + 1, 'expected one request per attempt')
    assert.strictEqual(events.retries, MAX_RETRIES, 'expected the retry ladder to run')
    // ...the sync must fail, never complete...
    assert.strictEqual(events.complete, false, 'a stalled download must not complete')
    assert.ok(events.error != null, 'expected an error message for the UI')
    assert.match(events.error.displayable, /timed out/i)
    assert.match(events.error.displayable, /mod\.jar/)
    // ...and the receiver must exit non-zero so the game is never spawned.
    assert.notStrictEqual(events.exitCode, 0)
})
