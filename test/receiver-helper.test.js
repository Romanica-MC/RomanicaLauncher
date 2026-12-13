const test         = require('node:test')
const assert       = require('node:assert')
const fs           = require('fs-extra')
const os           = require('os')
const path         = require('path')

const { runReceiver } = require('../test-helpers/receiver')

const settleWithin = (p, ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`not settled within ${ms}ms`)), ms)
    p.then(
        (value) => { clearTimeout(timer); resolve(value) },
        (err) => { clearTimeout(timer); reject(err) }
    )
})

async function writeStub(t, name, source) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-receiver-helper-'))
    t.after(() => fs.remove(dir))
    const stub = path.join(dir, name)
    await fs.writeFile(stub, source)
    return stub
}

// Regression test for issue #44: the duplicated runReceiver helpers
// masked early child exits — the distro-cleanup copy had no early-exit
// handling (an immediate crash surfaced only as a 25s 'receiver child
// timed out', hiding the child's real error) and the
// assetdl-verification copy cleared its timeout on exit without ever
// settling. The shared helper must reject promptly with the exit code
// and the child's stderr.
test('receiver helper rejects promptly when the child exits before a terminal message', { timeout: 10000 }, async (t) => {
    const stub = await writeStub(t, 'stub-early-exit.js',
        'process.stderr.write(\'stub boom\\n\')\nprocess.exit(3)\n')
    const pending = runReceiver([], { scriptPath: stub, t })
    await assert.rejects(settleWithin(pending, 3000), (err) => {
        assert.match(err.message, /exit code 3/)
        assert.match(err.message, /stub boom/)
        return true
    })
})

test('receiver helper resolves with the error event when the child reports one then exits', { timeout: 10000 }, async (t) => {
    const stub = await writeStub(t, 'stub-error.js', [
        'process.on(\'message\', () => {',
        '    process.send({ response: \'error\', displayable: \'fixture failure\' })',
        '    setImmediate(() => process.exit(1))',
        '})',
        ''
    ].join('\n'))
    const events = await settleWithin(runReceiver([], { scriptPath: stub, t }), 10000)
    assert.strictEqual(events.complete, false)
    assert.match(events.error.displayable, /fixture failure/)
    assert.strictEqual(events.exitCode, 1)
})

test('receiver helper resolves complete when the child finishes and disconnects', { timeout: 10000 }, async (t) => {
    const stub = await writeStub(t, 'stub-complete.js', [
        'process.on(\'message\', () => {',
        '    process.send({ response: \'downloadComplete\' })',
        '})',
        'process.on(\'disconnect\', () => process.exit(0))',
        ''
    ].join('\n'))
    const events = await settleWithin(runReceiver([], { scriptPath: stub, t }), 10000)
    assert.strictEqual(events.error, null)
    assert.strictEqual(events.complete, true)
    assert.strictEqual(events.exitCode, 0)
})
