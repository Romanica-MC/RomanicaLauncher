const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const record = require('../app/main/gameprocessrecord')

async function tempDir(t){
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-running-game-'))
    t.after(() => fs.remove(dir))
    return dir
}

test('the record round-trips through the launcher directory', async (t) => {
    const dir = await tempDir(t)
    const saved = {
        pid: 1234,
        processStartTime: '100:200',
        instanceDir: path.join('instances', 'Romanica'),
        launchedAt: '2026-01-01T00:00:00.000Z'
    }

    assert.strictEqual(record.write(dir, saved), true)
    assert.deepStrictEqual(record.read(dir), saved)

    record.clear(dir)
    assert.strictEqual(record.read(dir), null)
})

test('a missing or malformed record reads as no record', async (t) => {
    const dir = await tempDir(t)
    assert.strictEqual(record.read(dir), null)

    fs.writeFileSync(record.getRecordPath(dir), '{not json', 'utf8')
    assert.strictEqual(record.read(dir), null)
})

test('a live process with the recorded start time is active', () => {
    assert.strictEqual(record.isActive(
        { pid: 42, processStartTime: '100:200' },
        { isProcessAlive: () => true, getProcessStartTime: () => '100:200' }
    ), true)
})

test('a record whose process is gone is stale', () => {
    assert.strictEqual(record.isActive(
        { pid: 42, processStartTime: '100:200' },
        {
            isProcessAlive: () => false,
            getProcessStartTime: () => { throw new Error('must not query a dead pid') }
        }
    ), false)
})

test('a reused pid with a different start time is stale', () => {
    assert.strictEqual(record.isActive(
        { pid: 42, processStartTime: '100:200' },
        { isProcessAlive: () => true, getProcessStartTime: () => '999:999' }
    ), false)
})

test('a live pid whose start time cannot be read is treated as running', () => {
    assert.strictEqual(record.isActive(
        { pid: 42, processStartTime: '100:200' },
        { isProcessAlive: () => true, getProcessStartTime: () => null }
    ), true)
})

test('a record without a start time is stale, not a permanent block', () => {
    assert.strictEqual(record.isActive(
        { pid: 42 },
        { isProcessAlive: () => true, getProcessStartTime: () => '100:200' }
    ), false)
})

test('getActiveRecord returns only a record that is still running', async (t) => {
    const dir = await tempDir(t)
    const saved = { pid: 9, processStartTime: '9:9', instanceDir: '/instance' }
    record.write(dir, saved)

    assert.strictEqual(record.getActiveRecord(dir, { isProcessAlive: () => false }), null)
    assert.deepStrictEqual(
        record.getActiveRecord(dir, { isProcessAlive: () => true, getProcessStartTime: () => '9:9' }),
        saved
    )
})

test('begin records the pid, start time and instance directory', async (t) => {
    const dir = await tempDir(t)
    const saved = record.begin(dir, { pid: 77, instanceDir: '/instances/Romanica' }, {
        getProcessStartTime: () => '555:666'
    })

    assert.strictEqual(saved.pid, 77)
    assert.strictEqual(saved.processStartTime, '555:666')
    assert.strictEqual(saved.instanceDir, '/instances/Romanica')
    assert.deepStrictEqual(record.read(dir), saved)
})

test('begin replaces a stale record', async (t) => {
    const dir = await tempDir(t)
    record.write(dir, { pid: 1, processStartTime: '1:1', instanceDir: '/old' })

    record.begin(dir, { pid: 2, instanceDir: '/new' }, { getProcessStartTime: () => '2:2' })

    const saved = record.read(dir)
    assert.strictEqual(saved.pid, 2)
    assert.strictEqual(saved.processStartTime, '2:2')
    assert.strictEqual(saved.instanceDir, '/new')
})

test('begin writes nothing when the start time is unavailable', async (t) => {
    const dir = await tempDir(t)
    assert.strictEqual(
        record.begin(dir, { pid: 5 }, { getProcessStartTime: () => null }),
        null
    )
    assert.strictEqual(record.read(dir), null)
})

test('isProcessAlive recognises this process and rejects an invalid pid', () => {
    assert.strictEqual(record.isProcessAlive(process.pid), true)
    assert.strictEqual(record.isProcessAlive(0), false)
    assert.strictEqual(record.isProcessAlive(-1), false)
    assert.strictEqual(record.isProcessAlive(1.5), false)
})

test('the OS reports a stable start time for this process', { timeout: 30000 }, () => {
    const startTime = record.getProcessStartTime(process.pid)
    assert.notStrictEqual(startTime, null, 'the current process must have a readable start time')
    assert.strictEqual(
        record.isActive({ pid: process.pid, processStartTime: startTime }),
        true,
        'the real OS start time matches itself'
    )
})
