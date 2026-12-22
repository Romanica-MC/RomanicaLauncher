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
