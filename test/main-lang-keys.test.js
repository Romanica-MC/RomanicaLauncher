const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')

const LangLoader = require('../app/assets/js/langloader')

LangLoader.setupLanguage()

const ROOT = path.join(__dirname, '..')

/**
 * Recursively lists files with the given extension. Vendored third-party
 * bundles under app/assets/js/vendor are skipped: they are not launcher code.
 *
 * @param {string} dir Directory to walk.
 * @param {string} extension File extension to keep, e.g. '.js'.
 * @returns {string[]} Absolute file paths.
 */
function listFiles(dir, extension){
    const files = []
    for(const entry of fs.readdirSync(dir, { withFileTypes: true })){
        const full = path.join(dir, entry.name)
        if(entry.isDirectory()){
            if(entry.name !== 'vendor'){
                files.push(...listFiles(full, extension))
            }
        } else if(entry.isFile() && entry.name.endsWith(extension)){
            files.push(full)
        }
    }
    return files
}

/**
 * Every literal key matched by regex, with the file it came from so a failure
 * points at the call site.
 *
 * @param {string[]} files Absolute file paths.
 * @param {RegExp} regex Must capture the key in group 1.
 * @returns {Array.<{file: string, key: string}>} Scanned keys.
 */
function literalKeys(files, regex){
    const keys = []
    for(const file of files){
        const source = fs.readFileSync(file, 'utf8')
        for(const match of source.matchAll(regex)){
            keys.push({
                file: path.relative(ROOT, file).split(path.sep).join('/'),
                key: match[1]
            })
        }
    }
    return keys
}

/**
 * A key resolves when the language table gives it a non-empty string, or a
 * non-empty table. login.error.unknown is a table (title/desc) read as an
 * object by login.js, so an object is a resolved key, not a failure.
 *
 * @param {*} value Value returned by LangLoader.
 * @returns {boolean} True when the key carries usable content.
 */
function isResolved(value){
    if(typeof value === 'string'){
        return value.trim() !== ''
    }
    if(value != null && typeof value === 'object'){
        const values = Object.values(value)
        return values.length > 0 && values.every((entry) => typeof entry !== 'string' || entry.trim() !== '')
    }
    return false
}

/**
 * Asserts that a scan found keys and that all of them resolve.
 *
 * @param {string} what Human-readable scan name for the failure message.
 * @param {Array.<{file: string, key: string}>} keys Scanned keys.
 * @param {function(string): *} resolve Resolver for that kind of key.
 */
function assertAllResolve(what, keys, resolve){
    // A scan that finds nothing would pass without checking anything.
    assert.ok(keys.length > 0, `no literal keys were found for ${what}`)

    const missing = keys
        .filter(({ key }) => !isResolved(resolve(key)))
        .map(({ file, key }) => `${file}: ${key}`)

    assert.deepStrictEqual(missing, [], `missing language keys (${what}):\n${missing.join('\n')}`)
}

test('every literal L(...) key in app/main resolves to a language string', () => {
    const keys = literalKeys(listFiles(path.join(ROOT, 'app', 'main'), '.js'), /\bL\(\s*['"]([^'"]+)['"]/g)
    assertAllResolve('app/main L(...)', keys, (key) => LangLoader.queryJS(key))
})

test('every literal Lang.queryJS(...) key in app/assets/js resolves', () => {
    const keys = literalKeys(listFiles(path.join(ROOT, 'app', 'assets', 'js'), '.js'), /\bLang\.queryJS\(\s*['"]([^'"]+)['"]/g)
    assertAllResolve('app/assets/js Lang.queryJS(...)', keys, (key) => LangLoader.queryJS(key))
})

test('every literal lang(...) key in app/*.ejs resolves', () => {
    const keys = literalKeys(listFiles(path.join(ROOT, 'app'), '.ejs'), /\blang\(\s*['"]([^'"]+)['"]/g)
    assertAllResolve('app/*.ejs lang(...)', keys, (key) => LangLoader.queryEJS(key))
})
