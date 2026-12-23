const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')

const LangLoader = require('../app/assets/js/langloader')

LangLoader.setupLanguage()

const MAIN_DIR = path.join(__dirname, '..', 'app', 'main')

/**
 * Every literal L('...') key used by the main process, with the file it came
 * from so a failure points at the call site.
 *
 * @returns {Array.<{file: string, key: string}>}
 */
function literalLanguageKeys(){
    const keys = []
    for(const file of fs.readdirSync(MAIN_DIR).filter((name) => name.endsWith('.js'))){
        const source = fs.readFileSync(path.join(MAIN_DIR, file), 'utf8')
        for(const match of source.matchAll(/\bL\(\s*'([^']+)'/g)){
            keys.push({ file, key: match[1] })
        }
    }
    return keys
}

test('every literal L(...) key in app/main resolves to a language string', () => {
    const keys = literalLanguageKeys()

    // A scan that finds nothing would pass without checking anything.
    assert.ok(keys.length > 0, 'no literal L(...) keys were found in app/main')

    const missing = keys
        .filter(({ key }) => LangLoader.queryJS(key).trim() === '')
        .map(({ file, key }) => `${file}: ${key}`)

    assert.deepStrictEqual(missing, [], `missing language keys:\n${missing.join('\n')}`)
})
