const test   = require('node:test')
const assert = require('node:assert')
const path   = require('path')
const { EventEmitter } = require('events')

const { stubModule } = require('../test-helpers/stubs')

class FakeClient extends EventEmitter {
    constructor(){
        super()
        FakeClient.instances.push(this)
        this.setActivityCalls = 0
    }
    login(){
        return Promise.resolve(this)
    }
    setActivity(){
        this.setActivityCalls++
        return Promise.reject(new Error('Not connected'))
    }
    clearActivity(){}
    destroy(){}
}
FakeClient.instances = []

stubModule('discord-rpc-patch', { Client: FakeClient })
stubModule(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'langloader.js'), {
    queryJS: (key) => key
})

const DiscordWrapper = require('../app/assets/js/discordwrapper')

const tick = () => new Promise(resolve => setTimeout(resolve, 25))

async function captureUnhandled(fn){
    const seen = []
    const onUnhandled = (err) => seen.push(err)
    process.on('unhandledRejection', onUnhandled)
    try {
        await fn()
        await tick()
    } finally {
        process.removeListener('unhandledRejection', onUnhandled)
    }
    return seen
}

const GEN = { clientId: 'placeholder-not-an-id', smallImageKey: 'seal', smallImageText: 'Romanica' }
const SERV = { shortId: 'Romanica', largeImageKey: 'seal', largeImageText: 'Romanica' }

test.afterEach(() => {
    DiscordWrapper.shutdownRPC()
    FakeClient.instances = []
})

test('updateDetails before init and after shutdown is a no-op, not a throw', () => {
    assert.doesNotThrow(() => DiscordWrapper.updateDetails('x'))
    DiscordWrapper.initRPC(GEN, SERV)
    DiscordWrapper.shutdownRPC()
    assert.doesNotThrow(() => DiscordWrapper.updateDetails('x'))
})

test('a rejected setActivity on ready does not become an unhandled rejection', async () => {
    DiscordWrapper.initRPC(GEN, SERV)
    const client = FakeClient.instances[0]
    const seen = await captureUnhandled(async () => {
        client.emit('ready')
    })
    assert.deepStrictEqual(seen, [])
})

test('a rejected setActivity from updateDetails does not become an unhandled rejection', async () => {
    DiscordWrapper.initRPC(GEN, SERV)
    const seen = await captureUnhandled(async () => {
        DiscordWrapper.updateDetails('joined')
    })
    assert.deepStrictEqual(seen, [])
    assert.strictEqual(FakeClient.instances[0].setActivityCalls, 1)
})
