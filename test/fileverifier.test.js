const test   = require('node:test')
const assert = require('node:assert')
const crypto = require('crypto')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')
const { getMojangOS } = require('helios-core/common')

const { buildChecklist, verifyFiles } = require('../app/assets/js/fileverifier')

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex')

const NATIVES = { windows: 'natives-windows', linux: 'natives-linux', osx: 'natives-osx' }

// A mojang processor/server pair shaped like buildChecklist consumes them.
function checklistFixture(dir){
    return {
        mojang: {
            commonDir: dir,
            assetPath: path.join(dir, 'assets'),
            assetIndex: { objects: { stone: { hash: 'a'.repeat(40), size: 10 } } },
            versionJson: {
                id: '26.3',
                libraries: [],
                downloads: { client: { sha1: 'c'.repeat(40), size: 20, url: 'https://example.invalid/client.jar' } },
                logging: { client: { file: { id: 'client-1.12.xml', sha1: 'f'.repeat(40), size: 5, url: 'https://example.invalid/log.xml' } } }
            }
        },
        server: {
            modules: [{
                rawModule: { id: 'com.romanica:pack', artifact: { MD5: 'd'.repeat(32), size: 7, url: 'https://example.invalid/pack.jar' } },
                getPath: () => path.join(dir, 'mods', 'pack.jar'),
                hasSubModules: () => false
            }]
        }
    }
}

const artifact = (path_, seed) => ({ sha1: seed.repeat(40), size: 3, url: `https://example.invalid/${path_}`, path: path_ })

test('buildChecklist covers assets, plain and native libraries, the client jar, the log config and modules', async (t) => {
    const { dir } = await fixture(t)
    const { mojang, server } = checklistFixture(dir)
    mojang.versionJson.libraries = [
        { name: 'org.example:plain:1.0', rules: null, natives: null, downloads: { artifact: artifact('org/example/plain-1.0.jar', 'a') } },
        { name: 'org.example:native:1.0', rules: null, natives: NATIVES, downloads: { classifiers: {
            'natives-windows': artifact('org/example/native-1.0-windows.jar', 'b'),
            'natives-linux': artifact('org/example/native-1.0-linux.jar', 'b'),
            'natives-osx': artifact('org/example/native-1.0-osx.jar', 'b')
        } } }
    ]

    const byId = Object.fromEntries(buildChecklist(mojang, server).map(item => [item.id, item]))
    for(const id of ['stone', 'org.example:plain:1.0', 'org.example:native:1.0', '26.3 client', 'client-1.12.xml', 'com.romanica:pack']){
        assert.ok(byId[id] != null, `${id} must be in the checklist`)
    }
    // The native entry must be the classifier for this OS, not another platform's.
    assert.strictEqual(byId['org.example:native:1.0'].url, `https://example.invalid/org/example/native-1.0-${getMojangOS()}.jar`)
})

test('a compatible library with no artifact in the manifest is skipped, not fatal', async (t) => {
    const { dir } = await fixture(t)
    const { mojang, server } = checklistFixture(dir)
    mojang.versionJson.libraries = [
        { name: 'org.example:broken:1.0', rules: null, natives: null, downloads: {} },
        { name: 'org.example:worse:1.0', rules: null, natives: null },
        { name: 'org.example:plain:1.0', rules: null, natives: null, downloads: { artifact: artifact('org/example/plain-1.0.jar', 'a') } }
    ]

    const items = buildChecklist(mojang, server)
    const ids = items.map(item => item.id)
    assert.ok(!ids.includes('org.example:broken:1.0') && !ids.includes('org.example:worse:1.0'), ids.join(', '))
    // The launch must go on: everything else is still checked.
    assert.ok(ids.includes('org.example:plain:1.0') && ids.includes('26.3 client'), ids.join(', '))
})

test('a native library with no classifier for this OS is skipped, not fatal', async (t) => {
    const { dir } = await fixture(t)
    const { mojang, server } = checklistFixture(dir)
    // Classifiers for every OS except the one running the test.
    const otherOs = Object.keys(NATIVES).filter(os => os !== getMojangOS())
    const classifiers = Object.fromEntries(otherOs.map(os => [NATIVES[os], artifact(`org/example/native-1.0-${os}.jar`, 'b')]))
    mojang.versionJson.libraries = [
        { name: 'org.example:no-classifiers:1.0', rules: null, natives: NATIVES, downloads: {} },
        { name: 'org.example:other-os-only:1.0', rules: null, natives: NATIVES, downloads: { classifiers } }
    ]

    const ids = buildChecklist(mojang, server).map(item => item.id)
    assert.ok(!ids.includes('org.example:no-classifiers:1.0') && !ids.includes('org.example:other-os-only:1.0'), ids.join(', '))
    assert.ok(ids.includes('26.3 client'), 'the checklist past the skipped libraries is still built')
})

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex')
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

// One distro module whose artifact declares the given hashes.
function moduleServer(dir, artifact){
    return {
        modules: [{
            rawModule: { id: 'com.romanica:dual', artifact: { size: 1, url: 'https://example.invalid/dual.jar', ...artifact } },
            getPath: () => path.join(dir, 'mods', 'dual.jar'),
            hasSubModules: () => false
        }]
    }
}

test('buildChecklist verifies modules by sha256 when the index declares it, MD5 only as fallback', async (t) => {
    const { dir } = await fixture(t)
    const { mojang } = checklistFixture(dir)
    const both = buildChecklist(mojang, moduleServer(dir, { MD5: 'd'.repeat(32), sha256: 'e'.repeat(64) }))
        .find(item => item.id === 'com.romanica:dual')
    assert.strictEqual(both.algo, 'sha256')
    assert.strictEqual(both.hash, 'e'.repeat(64))

    const md5Only = buildChecklist(mojang, moduleServer(dir, { MD5: 'd'.repeat(32) }))
        .find(item => item.id === 'com.romanica:dual')
    assert.strictEqual(md5Only.algo, 'md5')
    assert.strictEqual(md5Only.hash, 'd'.repeat(32))
})

test('a module file matching MD5 but not sha256 is invalid; a matching file passes and is cached', async (t) => {
    const { dir } = await fixture(t)
    const { mojang } = checklistFixture(dir)
    const filePath = path.join(dir, 'mods', 'dual.jar')
    await fs.ensureDir(path.dirname(filePath))
    const genuine = Buffer.from('the genuine module bytes')
    const tampered = Buffer.from(genuine)
    tampered[0] ^= 0xff

    // The index declares both hashes; the file on disk matches the MD5 but not the sha256.
    await fs.writeFile(filePath, tampered)
    const bad = buildChecklist(mojang, moduleServer(dir, { MD5: md5(tampered), sha256: sha256(genuine), size: tampered.length }))
        .filter(item => item.id === 'com.romanica:dual')
    assert.deepStrictEqual((await verifyFiles(bad, { cacheDir: dir })).map(i => i.id), ['com.romanica:dual'])

    // The genuine file passes, and its sha256 verdict is cached for the next launch.
    await fs.writeFile(filePath, genuine)
    const good = buildChecklist(mojang, moduleServer(dir, { MD5: md5(genuine), sha256: sha256(genuine), size: genuine.length }))
        .filter(item => item.id === 'com.romanica:dual')
    assert.deepStrictEqual(await verifyFiles(good, { cacheDir: dir }), [])
    const hasher = countingHasher()
    assert.deepStrictEqual(await verifyFiles(good, { cacheDir: dir, hashFile: hasher.hashFile }), [])
    assert.strictEqual(hasher.calls.length, 0, 'a sha256 verdict must be cached and trusted next launch')
})

async function fixture(t){
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'imperium-verify-'))
    t.after(() => fs.remove(dir))
    const write = async (name, content) => {
        const p = path.join(dir, name)
        await fs.writeFile(p, content)
        return { id: name, path: p, hash: sha1(Buffer.from(content)), algo: 'sha1', size: Buffer.byteLength(content), url: `https://example.invalid/${name}` }
    }
    return { dir, write }
}

// Counts real hashes so the tests can tell a cache hit from a re-hash.
function countingHasher(){
    const calls = []
    const hashFile = async (p) => {
        calls.push(p)
        return sha1(await fs.readFile(p))
    }
    return { hashFile, calls }
}

test('valid files pass, and a second run trusts the cache instead of re-hashing', async (t) => {
    const { dir, write } = await fixture(t)
    const items = [await write('a', 'alpha'), await write('b', 'bravo')]
    const first = countingHasher()
    assert.deepStrictEqual(await verifyFiles(items, { cacheDir: dir, hashFile: first.hashFile }), [])
    assert.strictEqual(first.calls.length, 2)

    const second = countingHasher()
    assert.deepStrictEqual(await verifyFiles(items, { cacheDir: dir, hashFile: second.hashFile }), [])
    assert.strictEqual(second.calls.length, 0, 'unchanged files must not be re-hashed')
})

test('a run for one checklist keeps the cached entries of the other checklists', async (t) => {
    const { dir, write } = await fixture(t)
    const a = [await write('a1', 'alpha'), await write('a2', 'alfa')]
    const b = [await write('b1', 'bravo')]

    assert.deepStrictEqual(await verifyFiles(a, { cacheDir: dir }), [])
    assert.deepStrictEqual(await verifyFiles(b, { cacheDir: dir }), [])

    const secondA = countingHasher()
    assert.deepStrictEqual(await verifyFiles(a, { cacheDir: dir, hashFile: secondA.hashFile }), [])
    assert.strictEqual(secondA.calls.length, 0, 'entries from checklist A must survive a run for checklist B')
})

test('entries for files that no longer exist are pruned, existing ones kept', async (t) => {
    const { dir, write } = await fixture(t)
    const kept = await write('kept', 'keep')
    const gone = await write('gone', 'gone')
    await verifyFiles([kept, gone], { cacheDir: dir })
    await fs.remove(gone.path)

    const other = await write('other', 'other')
    assert.deepStrictEqual(await verifyFiles([other], { cacheDir: dir }), [])
    const persisted = await fs.readJson(path.join(dir, '.verified-files.json'))
    assert.deepStrictEqual(Object.keys(persisted.files).sort(), [kept.path, other.path].sort())
})

test('a cached entry whose hash differs from the checklist entry is never trusted', async (t) => {
    const { dir, write } = await fixture(t)
    const item = await write('a', 'alpha')
    const stat = await fs.stat(item.path)
    await fs.writeJson(path.join(dir, '.verified-files.json'), {
        version: 1,
        files: { [item.path]: { hash: sha1(Buffer.from('something else')), size: stat.size, mtimeMs: stat.mtimeMs } }
    })

    const hasher = countingHasher()
    assert.deepStrictEqual(await verifyFiles([item], { cacheDir: dir, hashFile: hasher.hashFile }), [])
    assert.strictEqual(hasher.calls.length, 1, 'a stale hash must be re-checked, not trusted')
})

test('a file changed after caching is re-hashed and caught', async (t) => {
    const { dir, write } = await fixture(t)
    const item = await write('a', 'alpha')
    await verifyFiles([item], { cacheDir: dir })
    await fs.writeFile(item.path, 'tampered')
    const hasher = countingHasher()
    const invalid = await verifyFiles([item], { cacheDir: dir, hashFile: hasher.hashFile })
    assert.deepStrictEqual(invalid.map(i => i.id), ['a'])
    assert.strictEqual(hasher.calls.length, 1)
})

test('missing files and wrong hashes are reported, and failures never enter the cache', async (t) => {
    const { dir, write } = await fixture(t)
    const good = await write('good', 'ok')
    const bad = { ...(await write('bad', 'content')), hash: sha1(Buffer.from('something else')) }
    const missing = { id: 'missing', path: path.join(dir, 'nope'), hash: sha1(Buffer.from('x')), algo: 'sha1', size: 1, url: 'u' }
    const invalid = await verifyFiles([good, bad, missing], { cacheDir: dir })
    assert.deepStrictEqual(invalid.map(i => i.id).sort(), ['bad', 'missing'])

    // The bad file must be hashed again next time, not trusted from the cache.
    const hasher = countingHasher()
    await verifyFiles([bad], { cacheDir: dir, hashFile: hasher.hashFile })
    assert.strictEqual(hasher.calls.length, 1)
})

test('progress counts every file and finishes at 100%', async (t) => {
    const { dir, write } = await fixture(t)
    const items = []
    for(let i = 0; i < 20; i++){
        items.push(await write(`f${i}`, `content ${i}`))
    }
    const updates = []
    await verifyFiles(items, { cacheDir: dir, onProgress: (p) => updates.push(p) })
    const last = updates[updates.length - 1]
    assert.deepStrictEqual(last, { checked: 20, total: 20, percent: 100 })
    for(let i = 1; i < updates.length; i++){
        assert.ok(updates[i].checked >= updates[i - 1].checked, 'progress must not go backwards')
    }
})

test('an unreadable cache file is ignored, not fatal', async (t) => {
    const { dir, write } = await fixture(t)
    await fs.writeFile(path.join(dir, '.verified-files.json'), '{not json')
    assert.deepStrictEqual(await verifyFiles([await write('a', 'alpha')], { cacheDir: dir }), [])
})

// A fresh module instance, as after a launcher restart: only the files on disk are shared.
function freshFileverifier(){
    const resolved = require.resolve('../app/assets/js/fileverifier')
    delete require.cache[resolved]
    return require(resolved)
}

test('a cache written by another cache version is ignored', async (t) => {
    const { dir, write } = await fixture(t)
    const item = await write('a', 'alpha')
    await verifyFiles([item], { cacheDir: dir })
    const cachePath = path.join(dir, '.verified-files.json')
    const persisted = await fs.readJson(cachePath)

    // Either direction of a version bump must discard the entries.
    for(const version of [persisted.version - 1, persisted.version + 1]){
        await fs.writeJson(cachePath, { ...persisted, version })
        const hasher = countingHasher()
        assert.deepStrictEqual(await verifyFiles([item], { cacheDir: dir, hashFile: hasher.hashFile }), [])
        assert.strictEqual(hasher.calls.length, 1, `cache version ${version} must not be trusted`)
    }
})

test('a non-object files value in the cache is discarded, never trusted as the cache map', async (t) => {
    const { dir } = await fixture(t)
    const filePath = path.join(dir, 'a')
    const content = Buffer.from('alpha')
    await fs.writeFile(filePath, content)
    const stat = await fs.stat(filePath)

    // JSON can only make `files` an array here, and an array is indexed by number, so a
    // path that is a numeric index is where trusting it as the cache map is observable.
    const item = { id: 'a', path: '0', hash: sha1(content), algo: 'sha1', size: stat.size, url: 'https://example.invalid/a' }
    await fs.writeJson(path.join(dir, '.verified-files.json'), {
        version: 1,
        files: [{ hash: item.hash, size: stat.size, mtimeMs: stat.mtimeMs }]
    })
    t.mock.method(fs, 'stat', async () => stat)

    let calls = 0
    const hashFile = async () => {
        calls++
        return item.hash
    }
    assert.deepStrictEqual(await verifyFiles([item], { cacheDir: dir, hashFile }), [])
    assert.strictEqual(calls, 1, 'an array must not be trusted as the cache map')
})

test('a persisted cache is honoured after a simulated launcher restart', async (t) => {
    const { dir, write } = await fixture(t)
    const item = await write('a', 'alpha')
    const first = countingHasher()
    assert.deepStrictEqual(await verifyFiles([item], { cacheDir: dir, hashFile: first.hashFile }), [])
    assert.strictEqual(first.calls.length, 1)

    const afterRestart = countingHasher()
    assert.deepStrictEqual(await freshFileverifier().verifyFiles([item], { cacheDir: dir, hashFile: afterRestart.hashFile }), [])
    assert.strictEqual(afterRestart.calls.length, 0, 'the on-disk cache must survive a restart')
})

test('invalid cache content never makes verifyFiles throw', async (t) => {
    const { dir, write } = await fixture(t)
    const item = await write('a', 'alpha')
    const cachePath = path.join(dir, '.verified-files.json')
    const junk = [
        { version: 1, files: [1, 2, 3] },
        { version: 1, files: 'not a map' },
        { version: 1, files: 42 },
        { version: 1, files: true },
        { version: 1, files: { [item.path]: 'junk' } },
        { version: '1', files: {} },
        { files: {} },
        []
    ]
    for(const content of junk){
        await fs.writeJson(cachePath, content)
        assert.deepStrictEqual(await verifyFiles([item], { cacheDir: dir }), [], `cache content ${JSON.stringify(content)} must be ignored, not fatal`)
    }
})
