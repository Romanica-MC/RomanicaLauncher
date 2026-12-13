const test   = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('events')

const { acquireSingleInstanceLock } = require('../app/main/singleinstance')
const { installProcessGuards } = require('../app/main/processguard')

function fakeApp(gotLock){
    const app = new EventEmitter()
    app.requestSingleInstanceLock = () => gotLock
    app.quitCalls = 0
    app.quit = () => { app.quitCalls++ }
    return app
}

test('a second launcher instance quits without registering handlers', () => {
    const app = fakeApp(false)
    const got = acquireSingleInstanceLock(app, () => {})

    assert.strictEqual(got, false)
    assert.strictEqual(app.quitCalls, 1, 'duplicate instance must quit')
    assert.strictEqual(app.listenerCount('second-instance'), 0)
})

test('the lock holder registers a second-instance handler', () => {
    const app = fakeApp(true)
    let secondCalls = 0
    const got = acquireSingleInstanceLock(app, () => { secondCalls++ })

    assert.strictEqual(got, true)
    assert.strictEqual(app.quitCalls, 0)
    app.emit('second-instance')
    assert.strictEqual(secondCalls, 1)
})

test('an unhandled rejection is logged and does not quit the launcher', () => {
    const proc = new EventEmitter()
    const logged = []
    let quitCalls = 0
    installProcessGuards(proc, {
        logError: (kind, err) => logged.push([kind, err]),
        quit: () => { quitCalls++ }
    })

    const err = new Error('boom')
    proc.emit('unhandledRejection', err)

    assert.deepStrictEqual(logged, [['unhandledRejection', err]])
    assert.strictEqual(quitCalls, 0)
})

test('an uncaught exception is logged and quits exactly once', () => {
    const proc = new EventEmitter()
    const logged = []
    let quitCalls = 0
    installProcessGuards(proc, {
        logError: (kind, err) => logged.push([kind, err]),
        quit: () => { quitCalls++ }
    })

    const err = new Error('fatal')
    proc.emit('uncaughtException', err)
    proc.emit('uncaughtException', err)

    assert.strictEqual(logged.length, 2)
    assert.strictEqual(quitCalls, 1, 'quit must be guarded against repeats')
})
