/**
 * The renderer's own Lang copy in app/assets/js/scripts/bridge.js, run in a
 * vm context with a minimal fake Imperium bridge (the script has no module
 * exports).
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'bridge.js'), 'utf8')

const LANG = {
    ejs: {
        landing: {
            newsNavigationStatus: '{currentPage} of {totalPages}'
        }
    },
    js: {
        login: {
            login: 'LOGIN',
            error: {
                unknown: {
                    title: 'Unknown Error During Login',
                    desc: 'An unknown error has occurred.'
                }
            }
        }
    }
}

function loadBridge(lang = LANG){
    const ctx = {
        console,
        window: {
            imperium: {
                env: {
                    isDev: false,
                    lang,
                    config: {},
                    firstLaunch: false,
                    defaults: {},
                    dirs: {},
                    mem: { total: 8 * 1073741824 }
                }
            }
        },
        RenderUtil: { buildServerListingChildren: () => [] }
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    const Lang = vm.runInContext('Lang', ctx)
    return {
        ctx,
        query: (id, placeHolders) => Lang.query(id, placeHolders),
        queryJS: (id, placeHolders) => Lang.queryJS(id, placeHolders)
    }
}

test('query returns an empty string for a missing key', () => {
    const bridge = loadBridge()
    assert.strictEqual(bridge.query('totally.missing.key'), '')
    assert.strictEqual(bridge.queryJS('totally.missing.key'), '')
    assert.strictEqual(bridge.query('totally.missing.key', { currentPage: 2 }), '')
})

test('placeholders on a non-string result do not throw', () => {
    const bridge = loadBridge()
    assert.doesNotThrow(() => bridge.query('js.login.error.unknown', { currentPage: 2 }))
    assert.doesNotThrow(() => bridge.queryJS('login.error.unknown', { currentPage: 2 }))
    assert.strictEqual(bridge.query('js.login.error.unknown', { currentPage: 2 }), LANG.js.login.error.unknown)
})

test('query applies placeholders to an existing string', () => {
    const bridge = loadBridge()
    assert.strictEqual(
        bridge.query('ejs.landing.newsNavigationStatus', { currentPage: 2, totalPages: 5 }),
        '2 of 5'
    )
    assert.strictEqual(bridge.queryJS('login.login'), 'LOGIN')
})
