const test   = require('node:test')
const assert = require('node:assert')
const os     = require('os')

const { sandboxElectron } = require('../test-helpers/stubs')
sandboxElectron()
const ConfigManager = require('../app/assets/js/configmanager')
const Tuning        = require('../app/assets/js/hardwaretuning')

const GB = 1073741824
const RAM = { recommended: 4096, minimum: 2048 }

function withTotalMem(bytes, fn){
    return withHardware({ total: bytes, free: bytes, cpus: 8 }, fn)
}

function withHardware({ total, free, cpus }, fn){
    const realTotal = os.totalmem
    const realFree = os.freemem
    const realCpus = os.cpus
    os.totalmem = () => total
    os.freemem = () => free
    os.cpus = () => Array.from({ length: cpus }, () => ({}))
    try { return fn() } finally {
        os.totalmem = realTotal
        os.freemem = realFree
        os.cpus = realCpus
    }
}

test('the default heap never exceeds what a small PC can spare', () => {
    assert.strictEqual(withTotalMem(4 * GB, () => ConfigManager._resolveSelectedRAM(RAM)), '3072M')
})

test('the default heap never drops below the server minimum', () => {
    assert.strictEqual(withTotalMem(2 * GB, () => ConfigManager._resolveSelectedRAM(RAM)), '2048M')
})

test('PCs with room get the server recommendation', () => {
    assert.strictEqual(withTotalMem(8 * GB, () => ConfigManager._resolveSelectedRAM(RAM)), '4096M')
    assert.strictEqual(withTotalMem(32 * GB, () => ConfigManager._resolveSelectedRAM(RAM)), '4096M')
})

/* ------------------------------------------------------------------ */
/* P1 tuning module (app/assets/js/hardwaretuning.js). ConfigManager    */
/* adopts these in its defaults in the protected-file follow-up; the    */
/* shipped _resolveSelectedRAM behaviour above is unchanged until then. */
/* ------------------------------------------------------------------ */

test('the P1 default heap is capped by currently free memory, not just total memory', () => {
    // 16 GB PC but only 3 GB free (browser etc. open): 75% of free, rounded
    // down to a 256M step, instead of handing the game the full 4096M.
    assert.strictEqual(Tuning.resolveDefaultRAMMB({
        recommendedMB: 4096, minimumMB: 2048, totalMB: 16 * 1024, freeMB: 3 * 1024
    }), 2304)
})

test('the P1 free-memory cap never drops the default below the server minimum', () => {
    assert.strictEqual(Tuning.resolveDefaultRAMMB({
        recommendedMB: 4096, minimumMB: 2048, totalMB: 16 * 1024, freeMB: 1 * 1024
    }), 2048)
})

test('the P1 default matches the shipped caps when memory is plentiful', () => {
    assert.strictEqual(Tuning.resolveDefaultRAMMB({ recommendedMB: 4096, minimumMB: 2048, totalMB: 4 * 1024, freeMB: 4 * 1024 }), 3072)
    assert.strictEqual(Tuning.resolveDefaultRAMMB({ recommendedMB: 4096, minimumMB: 2048, totalMB: 8 * 1024, freeMB: 8 * 1024 }), 4096)
    assert.strictEqual(Tuning.resolveDefaultRAMMB({ recommendedMB: 4096, minimumMB: 2048, totalMB: 32 * 1024, freeMB: 32 * 1024 }), 4096)
    assert.strictEqual(Tuning.resolveDefaultRAMMB({ recommendedMB: 4096, minimumMB: 2048, totalMB: 2 * 1024, freeMB: 2 * 1024 }), 2048)
})

test('the P1 legacy tiers match the shipped legacy defaults', () => {
    assert.strictEqual(Tuning.resolveDefaultRAMMB({ totalMB: 8 * 1024, freeMB: 8 * 1024 }), 4096)
    assert.strictEqual(Tuning.resolveDefaultRAMMB({ totalMB: 6 * 1024, freeMB: 6 * 1024 }), 3072)
    assert.strictEqual(Tuning.resolveDefaultRAMMB({ totalMB: 4 * 1024, freeMB: 4 * 1024 }), 2048)
})

test('RAM settings parse to MB', () => {
    assert.strictEqual(Tuning.parseRAMMB('4G'), 4096)
    assert.strictEqual(Tuning.parseRAMMB('4096M'), 4096)
    assert.strictEqual(Tuning.parseRAMMB('512K'), 0.5)
    assert.strictEqual(Tuning.parseRAMMB(3072), 3072)
    assert.strictEqual(Tuning.parseRAMMB('lots'), null)
    assert.strictEqual(Tuning.parseRAMMB(null), null)
})

test('G1 region size scales with the heap instead of always being 32M', () => {
    assert.strictEqual(Tuning.g1HeapRegionSizeMB(2048), 8)
    assert.strictEqual(Tuning.g1HeapRegionSizeMB(3072), 16)
    assert.strictEqual(Tuning.g1HeapRegionSizeMB(4096), 16)
    assert.strictEqual(Tuning.g1HeapRegionSizeMB(8192), 32)
    assert.strictEqual(Tuning.g1HeapRegionSizeMB(16384), 32)
})

test('the GC pause target relaxes on few-core CPUs', () => {
    assert.strictEqual(Tuning.gcPauseMillis(2), 200)
    assert.strictEqual(Tuning.gcPauseMillis(4), 100)
    assert.strictEqual(Tuning.gcPauseMillis(8), 50)
    assert.strictEqual(Tuning.gcPauseMillis(0), 100)
})

test('the Java 8 young generation scales with the heap instead of always being 128M', () => {
    assert.strictEqual(Tuning.youngGenMB(2048), 512)
    assert.strictEqual(Tuning.youngGenMB(3072), 768)
    assert.strictEqual(Tuning.youngGenMB(4096), 1024)
    assert.strictEqual(Tuning.youngGenMB(8192), 1024)
})

test('a small, few-core PC gets scaled G1 defaults (Java 17+)', () => {
    const opts = Tuning.jvmOptionsFor(3072, { totalMB: 4 * 1024, cpuCount: 2, major: 25 })
    assert.ok(opts.includes('-XX:G1HeapRegionSize=16M'), opts.join(' '))
    assert.ok(opts.includes('-XX:MaxGCPauseMillis=200'), opts.join(' '))
    assert.ok(opts.includes('-XX:+UseG1GC'), opts.join(' '))
    assert.ok(opts.includes('-XX:+ExplicitGCInvokesConcurrent'), opts.join(' '))
})

test('a strong PC keeps ZGC without the removed flag on Java 24+', () => {
    for(const major of [24, 25]){
        assert.deepStrictEqual(
            Tuning.jvmOptionsFor(4096, { totalMB: 16 * 1024, cpuCount: 6, major }),
            ['-XX:+UseZGC'])
    }
    const java23 = Tuning.jvmOptionsFor(4096, { totalMB: 16 * 1024, cpuCount: 6, major: 23 })
    assert.deepStrictEqual(java23, ['-XX:+UseZGC', '-XX:+ZGenerational'])
    const fewCores = Tuning.jvmOptionsFor(4096, { totalMB: 32 * 1024, cpuCount: 4, major: 25 })
    assert.ok(fewCores.includes('-XX:+UseG1GC'), fewCores.join(' '))
    assert.ok(fewCores.includes('-XX:MaxGCPauseMillis=100'), fewCores.join(' '))
})

test('generational ZGC is never emitted for a JVM too old to know it', () => {
    const opts17 = Tuning.jvmOptionsFor(4096, { totalMB: 32 * 1024, cpuCount: 16, major: 17 })
    assert.ok(!opts17.includes('-XX:+ZGenerational'), opts17.join(' '))
    assert.ok(opts17.includes('-XX:+UseG1GC'), opts17.join(' '))
})

test('Java 8 gets a heap-scaled young generation on a small PC', () => {
    const opts = Tuning.jvmOptionsFor(3072, { totalMB: 4 * 1024, cpuCount: 4, major: 8 })
    assert.ok(opts.includes('-Xmn768M'), opts.join(' '))
})
