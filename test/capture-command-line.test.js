const test   = require('node:test')
const assert = require('node:assert')
const child_process = require('child_process')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')

const ROOT = path.resolve(__dirname, '..')
const SCRIPT = path.join(ROOT, 'scripts', 'capture-command-line.cjs')
const FIXTURE = path.join(ROOT, 'next', 'fixtures', 'command-line-0.2.9.json')

function captureTo(file){
    const run = child_process.spawnSync(process.execPath, [SCRIPT, file], { cwd: ROOT, encoding: 'utf8' })
    assert.strictEqual(run.status, 0, `capture failed: ${run.stderr}`)
    return fs.readFileSync(file, 'utf8')
}

test('capture script is deterministic and matches the checked-in command-line fixture', { timeout: 30000 }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'romanica-cl-capture-'))
    t.after(() => fs.remove(dir))

    const first = captureTo(path.join(dir, 'a.json'))
    const second = captureTo(path.join(dir, 'b.json'))
    assert.strictEqual(first, second, 'two captures of the same profile must be byte-identical')

    const generated = JSON.parse(first)
    const committed = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))

    assert.ok(committed.commandLine.jvm.length > 0, 'fixture has no JVM arguments')
    assert.ok(committed.commandLine.game.length > 0, 'fixture has no game arguments')
    assert.ok(committed.commandLine.jvm.includes('-cp'), 'fixture has no classpath argument')
    assert.ok(committed.commandLine.game.includes('--quickPlayMultiplayer'), 'fixture has no quick-join argument')

    // capturedFrom.gitCommit is HEAD at capture time, so a regenerated fixture
    // only differs there once the fixture (or anything else) is committed.
    delete generated.capturedFrom.gitCommit
    delete committed.capturedFrom.gitCommit
    assert.deepStrictEqual(generated, committed, 'regenerated capture drifted from the checked-in fixture')
})
