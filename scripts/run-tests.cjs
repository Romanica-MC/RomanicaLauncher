'use strict'

// Wrapper around `node --test` that fails when zero tests are executed.
// `node --test` exits 0 even for an empty run, which lets a broken test
// discovery (bad glob, missing files) look green. This wrapper parses the
// reported test count and exits non-zero unless at least one test ran.
const { spawnSync } = require('child_process')
const path = require('path')

const root = path.resolve(__dirname, '..')
const args = ['--test', ...process.argv.slice(2)]

const run = spawnSync(process.execPath, args, {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  stdio: ['inherit', 'pipe', 'pipe']
})

if (run.stdout) process.stdout.write(run.stdout)
if (run.stderr) process.stderr.write(run.stderr)

const combined = `${run.stdout || ''}\n${run.stderr || ''}`
const match = combined.match(/(?:^|\n)\s*(?:ℹ|info)\s+tests\s+(\d+)/m)
  || combined.match(/# tests\s+(\d+)/)
const total = match ? Number(match[1]) : NaN

let code = typeof run.status === 'number' ? run.status : 1
if (run.error) {
  console.error(`run-tests: failed to spawn node: ${run.error.message}`)
  code = 1
}
if (!Number.isFinite(total) || total <= 0) {
  console.error(`run-tests: no tests ran (reported count: ${Number.isFinite(total) ? total : 'unknown'})`)
  code = 1
} else {
  console.error(`run-tests: ${total} test(s) executed`)
}

process.exit(code)
