const net = require('net')

/**
 * Retrieves the status of a minecraft server.
 * 
 * @param {string} address The server address.
 * @param {number} port Optional. The port of the server. Defaults to 25565.
 * @returns {Promise.<Object>} A promise which resolves to an object containing
 * status information.
 */
exports.getStatus = function(address, port = 25565){

    if(port == null || port == ''){
        port = 25565
    }
    if(typeof port === 'string'){
        port = parseInt(port)
    }

    return new Promise((resolve, reject) => {
        let settled = false
        let buffer = Buffer.alloc(0)
        let timer = null

        const clearTimer = () => {
            if(timer != null){
                clearTimeout(timer)
                timer = null
            }
        }

        const succeed = (value) => {
            if(settled) return
            settled = true
            clearTimer()
            try { socket.end() } catch (_e) { /* ignore */ }
            resolve(value)
        }

        const fail = (err) => {
            if(settled) return
            settled = true
            clearTimer()
            try { socket.destroy() } catch (_e) { /* ignore */ }
            reject(err instanceof Error ? err : new Error(String(err)))
        }

        const armTimer = () => {
            clearTimer()
            timer = setTimeout(() => {
                const err = new Error('ETIMEDOUT')
                err.code = 'ETIMEDOUT'
                err.errno = 'ETIMEDOUT'
                err.address = address
                err.port = port
                fail(err)
            }, 2500)
        }

        const socket = net.connect(port, address)

        // Arm the idle timeout immediately so a host that never connects
        // (or never responds) is still rejected.
        armTimer()

        socket.on('connect', () => {
            if(settled) return
            armTimer()
            try { socket.write(Buffer.from([0xFE, 0x01])) } catch (_e) { /* ignore */ }
        })

        socket.on('data', (chunk) => {
            if(settled) return
            armTimer()
            if(chunk == null) return
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            if(buf.length === 0) return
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