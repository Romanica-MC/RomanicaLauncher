const net = require('net')

// A legacy server-list ping response is tiny. The idle timer catches a host
// that stops talking; the total deadline catches one that trickles bytes
// forever without ever going idle (issue #102).
const DEFAULT_IDLE_TIMEOUT_MS = 2500
const DEFAULT_TOTAL_TIMEOUT_MS = 5000
const DEFAULT_MAX_RESPONSE_BYTES = 8192

function positiveNumber(value, fallback){
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * Retrieves the status of a minecraft server.
 * 
 * @param {string} address The server address.
 * @param {number} port Optional. The port of the server. Defaults to 25565.
 * @param {Object} options Optional. Limits for the ping:
 *   idleTimeoutMs (fail when no data arrives for this long),
 *   totalTimeoutMs (fail the whole ping after this long),
 *   maxResponseBytes (discard a response larger than this).
 * @returns {Promise.<Object>} A promise which resolves to an object containing
 * status information.
 */
exports.getStatus = function(address, port = 25565, options = {}){

    if(port == null || port == ''){
        port = 25565
    }
    if(typeof port === 'string'){
        port = parseInt(port)
    }

    const idleTimeoutMs = positiveNumber(options.idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS)
    const totalTimeoutMs = positiveNumber(options.totalTimeoutMs, DEFAULT_TOTAL_TIMEOUT_MS)
    const maxResponseBytes = positiveNumber(options.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES)

    return new Promise((resolve, reject) => {
        let settled = false
        let buffer = Buffer.alloc(0)
        let idleTimer = null
        let totalTimer = null

        const clearIdleTimer = () => {
            if(idleTimer != null){
                clearTimeout(idleTimer)
                idleTimer = null
            }
        }

        const clearTimers = () => {
            clearIdleTimer()
            if(totalTimer != null){
                clearTimeout(totalTimer)
                totalTimer = null
            }
        }

        const succeed = (value) => {
            if(settled) return
            settled = true
            clearTimers()
            // Destroy rather than end: a peer that never closes its side must
            // not keep the socket alive after the ping has settled.
            try { socket.destroy() } catch (_e) { /* ignore */ }
            resolve(value)
        }

        const fail = (err) => {
            if(settled) return
            settled = true
            clearTimers()
            buffer = Buffer.alloc(0)
            try { socket.destroy() } catch (_e) { /* ignore */ }
            reject(err instanceof Error ? err : new Error(String(err)))
        }

        const timeoutError = () => {
            const err = new Error('ETIMEDOUT')
            err.code = 'ETIMEDOUT'
            err.errno = 'ETIMEDOUT'
            err.address = address
            err.port = port
            return err
        }

        const armIdleTimer = () => {
            clearIdleTimer()
            idleTimer = setTimeout(() => fail(timeoutError()), idleTimeoutMs)
        }

        const socket = net.connect(port, address)

        // Arm the idle timeout immediately so a host that never connects
        // (or never responds) is still rejected.
        armIdleTimer()
        // Arm the overall deadline once: re-arming it per chunk is what let a
        // trickling server keep the promise pending forever.
        totalTimer = setTimeout(() => fail(timeoutError()), totalTimeoutMs)

        socket.on('connect', () => {
            if(settled) return
            armIdleTimer()
            try { socket.write(Buffer.from([0xFE, 0x01])) } catch (_e) { /* ignore */ }
        })

        socket.on('data', (chunk) => {
            if(settled) return
            armIdleTimer()
            if(chunk == null) return
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            if(buf.length === 0) return
            // Check before concatenating so an oversized chunk is never copied
            // into the buffer. A legacy ping response is only a few hundred
            // bytes, so anything past the cap is junk.
            if(buffer.length + buf.length > maxResponseBytes){
                const err = new Error(`Server status response exceeded ${maxResponseBytes} bytes`)
                err.code = 'EMSGSIZE'
                err.address = address
                err.port = port
                fail(err)
                return
            }
            buffer = Buffer.concat([buffer, buf])

            let server_info = []
            try {
                server_info = buffer.toString().split('\x00\x00\x00')
            } catch (_e) {
                server_info = []
            }

            const NUM_FIELDS = 6
            if(server_info != null && server_info.length >= NUM_FIELDS){
                succeed({
                    online: true,
                    version: server_info[2].replace(/\u0000/g, ''),
                    motd: server_info[3].replace(/\u0000/g, ''),
                    onlinePlayers: server_info[4].replace(/\u0000/g, ''),
                    maxPlayers: server_info[5].replace(/\u0000/g, '')
                })
            }
            // Otherwise keep accumulating until the socket ends.
        })

        socket.on('end', () => {
            if(settled) return
            let server_info = []
            try {
                server_info = buffer.toString().split('\x00\x00\x00')
            } catch (_e) {
                server_info = []
            }

            const NUM_FIELDS = 6
            if(server_info != null && server_info.length >= NUM_FIELDS){
                succeed({
                    online: true,
                    version: server_info[2].replace(/\u0000/g, ''),
                    motd: server_info[3].replace(/\u0000/g, ''),
                    onlinePlayers: server_info[4].replace(/\u0000/g, ''),
                    maxPlayers: server_info[5].replace(/\u0000/g, '')
                })
            } else {
                succeed({ online: false })
            }
        })

        socket.on('error', (err) => {
            fail(err)
        })

        socket.on('close', (_hadError) => {
            if(settled) return
            // If the socket closed without an 'end' and without data, reject
            // with a connection error instead of hanging until the timeout.
            if(buffer.length === 0){
                succeed({ online: false })
                return
            } else {
                let server_info = []
                try { server_info = buffer.toString().split('\x00\x00\x00') } catch (_e) { server_info = [] }
                const NUM_FIELDS = 6
                if(server_info != null && server_info.length >= NUM_FIELDS){
                    succeed({
                        online: true,
                        version: server_info[2].replace(/\u0000/g, ''),
                        motd: server_info[3].replace(/\u0000/g, ''),
                        onlinePlayers: server_info[4].replace(/\u0000/g, ''),
                        maxPlayers: server_info[5].replace(/\u0000/g, '')
                    })
                } else {
                    succeed({ online: false })
                }
            }
        })
    })

}
