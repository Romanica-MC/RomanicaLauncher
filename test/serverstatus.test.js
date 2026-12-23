const test   = require('node:test')
const assert = require('node:assert')
const net    = require('net')

const { getStatus } = require('../app/assets/js/serverstatus')

function listen(handler){
    return new Promise((resolve) => {
        const server = net.createServer(handler)
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, port: server.address().port })
        })
    })
}

// Like listen(), but tracks accepted sockets so a test that leaves the client
// pending (the old, buggy behaviour) can still be torn down cleanly.
function listenTracked(handler){
    return new Promise((resolve) => {
        const sockets = new Set()
        const server = net.createServer((socket) => {
            sockets.add(socket)
            // The client destroys the socket once it settles; the resulting
            // reset on this side is expected, not a test failure.
            socket.on('error', () => {})
            socket.on('close', () => sockets.delete(socket))
            handler(socket)
        })
        server.listen(0, '127.0.0.1', () => {
            resolve({
                server,
                port: server.address().port,
                openSockets: () => sockets.size,
                close: () => new Promise((done) => {
                    for(const socket of sockets){
                        socket.destroy()
                    }
                    server.close(done)
                })
            })
        })
    })
}

// Resolves with { state, value|error } when the promise settles, and rejects
// with a readable error when it stays pending (so a hang is a test failure,
// not an endless run).
async function settleWithin(promise, ms){
    let timer = null
    try {
        return await Promise.race([
            promise.then(
                (value) => ({ state: 'resolved', value }),
                (error) => ({ state: 'rejected', error })
            ),
            new Promise((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`not settled within ${ms}ms`)), ms)
            })
        ])
    } finally {
        if(timer != null){
            clearTimeout(timer)
        }
    }
}

function waitFor(predicate, ms){
    return new Promise((resolve, reject) => {
        const started = Date.now()
        const tick = () => {
            if(predicate()){
                resolve()
            } else if(Date.now() - started > ms){
                reject(new Error(`condition not met within ${ms}ms`))
            } else {
                setTimeout(tick, 10)
            }
        }
        tick()
    })
}

test('fragmented status response resolves online with all fields', async (t) => {
    const { server, port } = await listen((socket) => {
        socket.on('data', () => {
            const fields = ['', '', '1.6', 'A MOTD', '3', '20']
            const payload = fields.join('\x00\x00\x00')
            const half = Math.floor(payload.length / 2)
            socket.write(payload.slice(0, half))
            setTimeout(() => {
                socket.write(payload.slice(half))
                socket.end()
            }, 50)
        })
    })
    t.after(() => server.close())

    const status = await getStatus('127.0.0.1', port)
    assert.strictEqual(status.online, true)
    assert.strictEqual(status.version, '1.6')
    assert.strictEqual(status.motd, 'A MOTD')
    assert.strictEqual(status.onlinePlayers, '3')
    assert.strictEqual(status.maxPlayers, '20')
})

test('malformed data resolves to offline', async (t) => {
    const { server, port } = await listen((socket) => {
        socket.on('data', () => {
            socket.write('garbage data without delimiters')
            socket.end()
        })
    })
    t.after(() => server.close())

    const status = await getStatus('127.0.0.1', port)
    assert.deepStrictEqual(status, { online: false })
})

test('non-responding host rejects with an Error on timeout', async (t) => {
    const { server, port } = await listen((socket) => {
        socket.on('data', () => {
            // Never respond; let the idle timeout fire.
        })
    })
    t.after(() => server.close())

    await assert.rejects(getStatus('127.0.0.1', port), (err) => {
        assert.ok(err instanceof Error, 'rejection must be an Error instance')
        assert.strictEqual(err.code, 'ETIMEDOUT')
        return true
    })
})

test('connection refused rejects with an Error', async (_t) => {
    // Bind and immediately close to get a port nothing listens on.
    const { server, port } = await listen((socket) => { socket.end() })
    await new Promise((resolve) => server.close(resolve))
    await assert.rejects(getStatus('127.0.0.1', port), (err) => {
        assert.ok(err instanceof Error, 'rejection must be an Error instance')
        return true
    })
})

// Regression test for issue #102: each byte re-armed the idle timer, so a
// server that trickles an incomplete response kept the promise pending (and
// the buffer growing) forever. The idle timeout here is far longer than the
// total deadline, so only the total deadline can settle it.
test('trickling response rejects after the total deadline', async (t) => {
    const fixture = await listenTracked((socket) => {
        let trickle = null
        socket.on('data', () => {
            if(trickle != null) return
            trickle = setInterval(() => {
                if(socket.destroyed){
                    clearInterval(trickle)
                    return
                }
                socket.write('x')
            }, 25)
            socket.on('close', () => clearInterval(trickle))
        })
    })
    t.after(() => fixture.close())

    const started = Date.now()
    const outcome = await settleWithin(
        getStatus('127.0.0.1', fixture.port, { idleTimeoutMs: 1000, totalTimeoutMs: 300 }),
        1500
    )
    const elapsed = Date.now() - started

    assert.strictEqual(outcome.state, 'rejected', 'a trickling server must not stay pending')
    assert.strictEqual(outcome.error.code, 'ETIMEDOUT')
    assert.ok(elapsed >= 250, `settled before the total deadline (${elapsed}ms)`)
    assert.ok(elapsed < 1500, `settled far after the total deadline (${elapsed}ms)`)
    await waitFor(() => fixture.openSockets() === 0, 1000)
})

test('oversized response is discarded and the socket destroyed', async (t) => {
    const fixture = await listenTracked((socket) => {
        socket.on('data', () => {
            socket.write(Buffer.alloc(256, 0x41))
        })
    })
    t.after(() => fixture.close())

    const outcome = await settleWithin(
        getStatus('127.0.0.1', fixture.port, {
            idleTimeoutMs: 5000,
            totalTimeoutMs: 5000,
            maxResponseBytes: 64
        }),
        1000
    )

    assert.strictEqual(outcome.state, 'rejected', 'an oversized response must be discarded')
    assert.strictEqual(outcome.error.code, 'EMSGSIZE')
    await waitFor(() => fixture.openSockets() === 0, 1000)
})

test('both timers are cleared once the ping settles', async (t) => {
    const fixture = await listenTracked((socket) => {
        socket.on('data', () => {
            socket.end(['', '', '1.6', 'A MOTD', '3', '20'].join('\x00\x00\x00'))
        })
    })
    t.after(() => fixture.close())

    const realSetTimeout = global.setTimeout
    const realClearTimeout = global.clearTimeout
    const pending = new Set()
    global.setTimeout = function(fn, ms, ...args){
        const handle = realSetTimeout(function(...callbackArgs){
            pending.delete(handle)
            return fn.apply(this, callbackArgs)
        }, ms, ...args)
        pending.add(handle)
        return handle
    }
    global.clearTimeout = function(handle){
        pending.delete(handle)
        return realClearTimeout(handle)
    }

    let status
    let leftover
    try {
        status = await getStatus('127.0.0.1', fixture.port, { idleTimeoutMs: 1000, totalTimeoutMs: 2000 })
    } finally {
        leftover = pending.size
        global.setTimeout = realSetTimeout
        global.clearTimeout = realClearTimeout
        for(const handle of pending){
            realClearTimeout(handle)
        }
    }

    assert.strictEqual(status.online, true)
    assert.strictEqual(leftover, 0, 'no timer may outlive the settled ping')
})
