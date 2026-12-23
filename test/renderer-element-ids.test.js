/**
 * Renderer element-id audit.
 *
 * Renderer scripts look elements up by id
 * (document.getElementById('launch_button')) while the elements live in
 * separate EJS templates (app/landing.ejs, app/settings.ejs, ...). A renamed
 * or dropped id otherwise only fails at runtime with
 * "Cannot read properties of null".
 *
 * This test extracts every literal lookup from app/assets/js/scripts/*.js
 * and asserts the id exists in at least one app/*.ejs. Dynamic lookups
 * (getElementById(someVar), ternaries, template strings) are not literals
 * and are ignored.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')

const ROOT        = path.join(__dirname, '..')
const APP_DIR     = path.join(ROOT, 'app')
const SCRIPTS_DIR = path.join(APP_DIR, 'assets', 'js', 'scripts')

const LOOKUP  = /document\.getElementById\(\s*'([^']+)'\s*\)/g
const ID_ATTR = /(?:^|[\s<])id\s*=\s*["']([^"']+)["']/g

/** @returns {string[]} ids passed as a direct single-quoted literal. */
function literalLookups(source){
    return [...source.matchAll(LOOKUP)].map((match) => match[1])
}

/** @returns {string[]} values of id attributes in a template. */
function templateIds(source){
    return [...source.matchAll(ID_ATTR)].map((match) => match[1])
}

function scriptFiles(){
    return fs.readdirSync(SCRIPTS_DIR).filter((name) => name.endsWith('.js')).sort()
}

test('dynamic getElementById arguments are ignored', () => {
    const source = [
        'document.getElementById(\'staticId\')',
        'document.getElementById(someVar)',
        'document.getElementById(condition ? \'a\' : \'b\')',
        'document.getElementById(`template${id}`)'
    ].join('\n')

    assert.deepStrictEqual(literalLookups(source), ['staticId'])
})

test('every literal element id used by renderer scripts exists in a template', () => {
    const templates = fs.readdirSync(APP_DIR).filter((name) => name.endsWith('.ejs'))
    const ids = new Set()
    for(const template of templates){
        for(const id of templateIds(fs.readFileSync(path.join(APP_DIR, template), 'utf8'))){
            ids.add(id)
        }
    }

    const lookups = []
    for(const script of scriptFiles()){
        const source = fs.readFileSync(path.join(SCRIPTS_DIR, script), 'utf8')
        for(const id of literalLookups(source)){
            lookups.push({ script, id })
        }
    }

    // A scan that matches nothing would pass without checking anything.
    assert.ok(templates.length > 0, 'no app/*.ejs templates were found')
    assert.ok(ids.size > 0, 'no id attributes were found in app/*.ejs')
    assert.ok(lookups.length > 0, 'no literal getElementById(...) lookups were found in app/assets/js/scripts')

    const missing = lookups
        .filter(({ id }) => !ids.has(id))
        .map(({ script, id }) => `${script}: document.getElementById('${id}')`)

    assert.deepStrictEqual(missing, [],
        `element ids used by renderer scripts are missing from app/*.ejs:\n${missing.join('\n')}`)
})
