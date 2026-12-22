const test   = require('node:test')
const assert = require('node:assert')

const LangLoader = require('../app/assets/js/langloader')

LangLoader.setupLanguage()

test('query returns an empty string for a missing key', () => {
    assert.strictEqual(LangLoader.query('totally.missing.key'), '')
    assert.strictEqual(LangLoader.query('ejs.landing.doesNotExist'), '')
})

test('query returns an empty string for an empty path', () => {
    assert.strictEqual(LangLoader.query(''), '')
})

test('query applies placeholders to an existing key', () => {
    assert.strictEqual(
        LangLoader.query('ejs.landing.newsNavigationStatus', { currentPage: 2, totalPages: 5 }),
        '2 of 5'
    )
})

test('query ignores placeholders when the key is missing', () => {
    assert.strictEqual(LangLoader.query('totally.missing.key', { currentPage: 2 }), '')
    assert.strictEqual(LangLoader.query('', { currentPage: 2 }), '')
})

test('queryJS and queryEJS inherit the safe behaviour', () => {
    assert.strictEqual(LangLoader.queryJS('totally.missing.key'), '')
    assert.strictEqual(LangLoader.queryEJS('totally.missing.key'), '')
    assert.strictEqual(LangLoader.queryJS('totally.missing.key', { currentPage: 2 }), '')
})
