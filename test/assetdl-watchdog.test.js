const test   = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('events')
const path   = require('path')

// A receiver that stays alive but stops answering must never hang the launch
// (issue #99). The watchdog window is short here so the test does not wait.
process.env.ASSETDL_WATCHDOG_MS = '100'

const assetdlPath = path.resolve(__dirname, '..', 'app', 'assets', 'js', 'assetdl.js')
const { ImperiumRepair } = require(assetdlPath)

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

// Deterministic clock for the reset test: the watchdog must survive a whole
// window as long as messages keep arriving, which a real clock makes flaky
// (timer callbacks and the receiver's logging can be delayed under load).
function installFakeTimers(){
    const realSetTimeout = global.setTimeout
    const realClearTimeout = global.clearTimeout
    let now = 0
    let nextId = 1
    const timers = new Map()
    global.setTimeout = (fn, ms, ...args) => {
        const id = nextId++
        timers.set(id, { fn, due: now + (Number(ms) || 0), args })
        return id
    }
    global.clearTimeout = (id) => { timers.delete(id) }
    const advance = (ms) => {
        now += ms
        const due = [...timers.entries()]
            .filter(([, timer]) => timer.due <= now)
            .sort((a, b) => a[1].due - b[1].due)
        for(const [id, timer] of due){
            if(!timers.has(id)){
                continue
            }
            timers.delete(id)
            timer.fn(...timer.args)
        }
    }
    const restore = () => {
        global.setTimeout = realSetTimeout
        global.clearTimeout = realClearTimeout
    }
    return { advance, restore }
}

const settleWithin = (p, ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`not settled within ${ms}ms`)), ms)
    p.then(
        (value) => { clearTimeout(timer); resolve(value) },
        (err) => { clearTimeout(timer); reject(err) }
    )
})

function fakeRepair(){
    const repair = new ImperiumRepair('/common', '/instance', '/launcher', 'Romanica', false)
    const receiver = new EventEmitter()
    const destroys = { count: 0 }
    receiver.sent = []
    receiver.send = (message) => receiver.sent.push(message)
    receiver.disconnect = () => {}
    repair.receiver = receiver
    const destroyReceiver = repair.destroyReceiver.bind(repair)
    repair.destroyReceiver = () => {
        destroys.count++
        destroyReceiver()
    }
    return { repair, receiver, destroys }
}

test('verifyFiles rejects when the receiver stays alive but silent', { timeout: 10000 }, async () => {
    const { repair, destroys } = fakeRepair()
    await assert.rejects(
        settleWithin(repair.verifyFiles(() => {}), 2000),
        /receiver stopped responding/
    )
    assert.strictEqual(destroys.count, 1, 'the hung receiver must be torn down')
})

test('download rejects when the receiver stays alive but silent', { timeout: 10000 }, async () => {
    const { repair, destroys } = fakeRepair()
    await assert.rejects(
        settleWithin(repair.download(() => {}), 2000),
        /receiver stopped responding/
    )
    assert.strictEqual(destroys.count, 1, 'the hung receiver must be torn down')
})

test('every receiver message resets the watchdog', { timeout: 10000 }, async () => {
    const clock = installFakeTimers()
    try {
        const { repair, receiver } = fakeRepair()
        const pending = repair.verifyFiles(() => {})
        let settled = false
        pending.then(() => { settled = true }, () => { settled = true })
        for(let i = 0; i < 5; i++){
            clock.advance(80)
            await Promise.resolve()
            assert.strictEqual(settled, false, `the watchdog fired after ${(i + 1) * 80}ms despite progress messages`)
            receiver.emit('message', { response: 'validateProgress', percent: i, checked: i, total: 5 })
        }
        receiver.emit('message', { response: 'validateComplete', invalidCount: 0 })
        await pending
    } finally {
        clock.restore()
    }
})

test('the watchdog is cleared when the request succeeds', { timeout: 10000 }, async () => {
    const { repair, receiver, destroys } = fakeRepair()
    const pending = repair.verifyFiles(() => {})
    receiver.emit('message', { response: 'validateComplete', invalidCount: 0 })
    await pending
    await sleep(200)
    assert.strictEqual(destroys.count, 0, 'a leaked watchdog must not tear down the receiver after success')
    assert.strictEqual(receiver.listenerCount('message'), 0)
    assert.strictEqual(receiver.listenerCount('close'), 0)
})

test('the watchdog is cleared when the receiver reports an error', { timeout: 10000 }, async () => {
    const { repair, receiver, destroys } = fakeRepair()
    const pending = repair.download(() => {})
    receiver.emit('message', { response: 'error', displayable: 'fixture failure' })
    await assert.rejects(pending, (err) => {
        assert.strictEqual(err.displayable, 'fixture failure')
        return true
    })
    assert.strictEqual(destroys.count, 1, 'the error path tears the receiver down once')
    await sleep(200)
    assert.strictEqual(destroys.count, 1, 'a leaked watchdog fired after the error message')
})

test('the watchdog is cleared when the receiver closes', { timeout: 10000 }, async () => {
    const { repair, receiver, destroys } = fakeRepair()
    const pending = repair.verifyFiles(() => {})
    receiver.emit('close', 1, null)
    await assert.rejects(pending, /receiver exited unexpectedly/)
    await sleep(200)
    assert.strictEqual(destroys.count, 0, 'a leaked watchdog fired after the child closed')
})
