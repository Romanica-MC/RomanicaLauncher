/**
 * The About tab's "View Release Notes on GitHub" button is a plain anchor.
 * Its href used to be "#" until populateReleaseNotes() matched the running
 * version in the GitHub atom feed, so on a dev build, a prerelease missing
 * from the feed or any feed failure the button just jumped to the top of the
 * page. Render the real template and check the button always has a target.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const ejs    = require('ejs')
const toml   = require('toml')

const TEMPLATE = path.resolve(__dirname, '..', 'app', 'settings.ejs')
const custom   = toml.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'assets', 'lang', '_custom.toml'), 'utf8'))

function lang(key){
    const [section, name] = key.split('.')
    return custom.ejs?.[section]?.[name] ?? key
}

function renderSettings(){
    return ejs.render(fs.readFileSync(TEMPLATE, 'utf8'), { lang }, { filename: TEMPLATE })
}

function aboutChangelogButtonTag(html){
    const aboutStart = html.indexOf('id="settingsTabAbout"')
    const aboutEnd   = html.indexOf('id="settingsTabUpdate"')
    assert.ok(aboutStart !== -1 && aboutEnd > aboutStart, 'settings.ejs must render the About and Update tabs')

    const anchors = html.slice(aboutStart, aboutEnd).match(/<a\b[^>]*>/g) ?? []
    const buttons = anchors.filter(tag => /settingsChangelogButton/.test(tag))
    assert.strictEqual(buttons.length, 1, 'expected exactly one release-notes button in the About tab')
    return buttons[0]
}

function hrefOf(tag){
    return /\bhref="([^"]*)"/.exec(tag)?.[1]
}

test('the About tab release-notes button never renders a dead "#" link', () => {
    const href = hrefOf(aboutChangelogButtonTag(renderSettings()))
    assert.notStrictEqual(href, '#', 'the button must not be a dead "#" link before the release feed is read')
    assert.ok(href && href.startsWith('https://'), `expected a real target, got ${href}`)
})

test('the About tab release-notes button defaults to the GitHub releases page', () => {
    const href = hrefOf(aboutChangelogButtonTag(renderSettings()))
    assert.strictEqual(href, 'https://github.com/Romanica-MC/RomanicaLauncher/releases')
})
