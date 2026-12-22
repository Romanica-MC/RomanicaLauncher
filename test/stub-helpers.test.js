const test   = require('node:test')
const assert = require('node:assert')
const { spawnSync } = require('child_process')
const fs   = require('fs-extra')
const os   = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

/* ------------------------------------------------------------------ */
/* Helper files must not be discovered as tests by bare `node --test`: */
/* node discovers *.test / test-* / test files and every .js file under */
/* a test/ directory.                                                   */
/* ------------------------------------------------------------------ */

function nodeTestDiscovers(file){
    const segments = file.split(/[\\/]/)
    const base = segments[segments.length - 1]
    if(segments.includes('test')) return true
    if(/\.test\.(js|cjs|mjs)$/.test(base)) return true
    if(/^test-.*\.(js|cjs|mjs)$/.test(base)) return true
    if(/^test\.(js|cjs|mjs)$/.test(base)) return true
    return false
}

test('test-helpers are outside the node --test discovery patterns', () => {
    for(const name of ['stubs.js', 'receiver.js']){
        const file = path.join(ROOT, 'test-helpers', name)
        assert.strictEqual(fs.existsSync(file), true, `${name} must exist under test-helpers/`)
        assert.strictEqual(nodeTestDiscovers(path.relative(ROOT, file)), false,
            `${name} would be counted as a zero-assertion passing test`)
    }
})

/* ------------------------------------------------------------------ */
/* Electron (a devDependency) may be absent: stubbing must not throw   */
/* ------------------------------------------------------------------ */

/**
 * Write a preload that makes the given bare specifiers unresolvable,
 * simulating an install without them (e.g. `npm ci --omit=dev`).
 */
async function writeBlockPreload(t, specifiers){
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-block-'))
    t.after(() => fs.remove(dir))
    const preload = path.join(dir, 'block.cjs')
    const list = specifiers.map((s) => JSON.stringify(s)).join(', ')
    await fs.writeFile(preload, `
const Module = require('module')
const blocked = new Set([${list}])
const original = Module._resolveFilename
Module._resolveFilename = function(request, ...rest){
    if(blocked.has(request)){
        const err = new Error("Cannot find module '" + request + "'")
        err.code = 'MODULE_NOT_FOUND'
        throw err
    }
    return original.call(this, request, ...rest)
}
`)
    return preload
}

test('sandboxElectron and stubModule work when electron is not installed', async (t) => {
    const preload = await writeBlockPreload(t, ['electron'])
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'romanica-stub-child-'))
    t.after(() => fs.remove(dir))
    const child = path.join(dir, 'child.cjs')
    await fs.writeFile(child, `
require(${JSON.stringify(preload)})
const { sandboxElectron, stubModule } = require(${JSON.stringify(path.join(ROOT, 'test-helpers', 'stubs.js'))})
const { userData } = sandboxElectron()
const electron = require('electron')
if(electron.app.getPath('userData') !== userData) throw new Error('stub app.getPath mismatch')
stubModule('electron', { app: { getPath: () => 'stubbed-again' } })
if(require('electron').app.getPath() !== 'stubbed-again') throw new Error('re-stub mismatch')
console.log('electron stub resolves without the package installed')
`)
    const run = spawnSync(process.execPath, [child], { cwd: ROOT, encoding: 'utf8' })
    assert.strictEqual(run.status, 0, `child failed: ${run.stdout}\n${run.stderr}`)
    assert.match(run.stdout, /electron stub resolves/)
})

/**
 * Spawn a nested `node --test` run. NODE_TEST_CONTEXT must be cleared,
 * or the grandchild runner reports over IPC instead of stdout and the
 * assertions below would pass on empty output.
 */
function runNestedTest(preload, args){
    const env = { ...process.env, NODE_OPTIONS: `--require ${preload}` }
    delete env.NODE_TEST_CONTEXT
    return spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...args],
        { cwd: ROOT, encoding: 'utf8', env })
}

test('userdata-migration suite passes when electron and helios-core are absent', async (t) => {
    const preload = await writeBlockPreload(t, ['electron', 'helios-core'])
    const run = runNestedTest(preload, ['test/userdata-migration.test.js'])
    assert.strictEqual(run.status, 0, `suite failed:\n${run.stdout}\n${run.stderr}`)
    assert.match(run.stdout, /ok \d+ - init resolves appData\/userData from the electron app/)
    assert.doesNotMatch(run.stdout, /^not ok /m)
})

test('smoke-driver config test passes when electron is absent', async (t) => {
    const preload = await writeBlockPreload(t, ['electron'])
    const run = runNestedTest(preload,
        ['--test-name-pattern', 'pre-seeded config', 'test/smoke-driver.test.js'])
    assert.strictEqual(run.status, 0, `suite failed:\n${run.stdout}\n${run.stderr}`)
    assert.match(run.stdout, /ok 1 - the pre-seeded config survives ConfigManager load\(\) intact/)
})
