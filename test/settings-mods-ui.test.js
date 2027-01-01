/**
 * Issue #226: the Mods tab shows mod name, version and file size, offers an
 * Add Mods picker and an Open Mods Folder shortcut, and accepts drops on the
 * mod list. The list metadata helpers are run in a vm because settings.js
 * is a bare renderer script.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')
const vm     = require('vm')

const ROOT = path.join(__dirname, '..')
const SRC = fs.readFileSync(path.join(ROOT, 'app', 'assets', 'js', 'scripts', 'settings.js'), 'utf8')

function extractFunction(name){
    const norm = SRC.replace(/\r\n/g, '\n')
    const start = norm.indexOf(`function ${name}(`)
    assert.notStrictEqual(start, -1, `${name} not found in settings.js`)
    const end = norm.indexOf('\n}\n', start)
    assert.notStrictEqual(end, -1, `${name} end not found in settings.js`)
    return norm.slice(start, end + 3)
}

function loadHelpers(){
    const ctx = { console }
    vm.createContext(ctx)
    vm.runInContext(extractFunction('formatDropinFileSize'), ctx)
    vm.runInContext(extractFunction('describeDropinModMeta'), ctx)
    return ctx
}

test('a drop-in mod row shows its version and human-readable file size', () => {
    const ctx = loadHelpers()
    assert.strictEqual(ctx.describeDropinModMeta({ version: '0.9.4', fileSize: 1536 }), 'v0.9.4 — 1.5 KB')
    assert.strictEqual(ctx.describeDropinModMeta({ version: null, fileSize: 2 * 1024 * 1024 }), '2.0 MB')
    assert.strictEqual(ctx.describeDropinModMeta({ version: '1.0.0', fileSize: null }), 'v1.0.0')
    assert.strictEqual(ctx.describeDropinModMeta({}), '')
})

test('settings.ejs has an Add Mods button and an Open Mods Folder button in the Mods tab', () => {
    const ejs = fs.readFileSync(path.join(ROOT, 'app', 'settings.ejs'), 'utf8')
    assert.match(ejs, /id="settingsDropinFileSystemButton"[^>]*>.*settings\.addMods/s)
    assert.match(ejs, /id="settingsOpenModsFolderButton"[^>]*>.*settings\.openModsFolder/s)
    assert.match(ejs, /id="settingsDropinModsContent"/)
})

test('the Add Mods button opens a jar picker and the list accepts dropped mods', () => {
    assert.match(SRC, /Imperium\.showOpenDialog\(\{[\s\S]*?properties: \['openFile', 'multiSelections'\][\s\S]*?extensions: \['jar'\]/)
    assert.match(SRC, /bindDropinDropTarget\(document\.getElementById\('settingsDropinModsContent'\)\)/)
    assert.match(SRC, /settingsOpenModsFolderButton[\s\S]*?Imperium\.openPath\(CACHE_SETTINGS_MODS_DIR\)/)
})

test('the language file carries the new Mods tab labels', () => {
    const lang = fs.readFileSync(path.join(ROOT, 'app', 'assets', 'lang', 'en_US.toml'), 'utf8')
    assert.match(lang, /^openModsFolder = "Open Mods Folder"$/m)
    assert.match(lang, /^jarFiles = "Mod files"$/m)
})
