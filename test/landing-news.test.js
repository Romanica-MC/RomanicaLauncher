/**
 * News loading in landing.js, run in a vm context with a minimal fake
 * DOM and jQuery (the renderer script has no module exports), in the
 * style of test/landing-launch-button.test.js.
 */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'app', 'assets', 'js', 'scripts', 'landing.js'), 'utf8')

class FakeElement {
    constructor(){
        this.disabled = false
        this.textContent = ''
        this.style = {}
        this.onclick = null
        this.onscroll = null
        this.listeners = {}
        this.children = []
    }
    addEventListener(type, fn){ this.listeners[type] = fn }
    replaceChildren(...nodes){ this.children = nodes }
    setAttribute(name, value){ this[name] = value }
}

// A failing $.ajax: jQuery's jqXHR rejects, so the attached catch runs.
function ajaxFailure(){
    return () => {
        const request = {
            catch(fn){
                fn(new Error('offline'))
                return request
            }
        }
        return request
    }
}

// A successful $.ajax whose feed has no items.
function ajaxEmptyFeed(){
    return (opts) => {
        opts.success('<rss><channel></channel></rss>')
        return { catch(){} }
    }
}

function makeConfigManager(newsCache){
    const calls = { set: [], save: 0 }
    return {
        newsCache,
        calls,
        getNewsCache(){ return this.newsCache },
        setNewsCache(next){
            calls.set.push(next)
            this.newsCache = next
        },
        save(){ calls.save++ },
        setNewsCacheDismissed(dismissed){ this.newsCache.dismissed = dismissed },
        getSelectedAccount(){ return null }
    }
}

function loadLanding({ ajax, configManager }){
    const byId = {}
    const document = {
        getElementById: (id) => (byId[id] ??= new FakeElement()),
        addEventListener(){},
        createDocumentFragment: () => new FakeElement()
    }
    const fades = []
    const jq = (target) => {
        const entry = { target: String(target), fades: [] }
        fades.push(entry)
        return {
            find: () => [],
            fadeIn(ms){ entry.fades.push(['in', ms]); return this },
            fadeOut(ms){ entry.fades.push(['out', ms]); return this },
            promise(){ return Promise.resolve() }
        }
    }
    jq.ajax = ajax
    jq.fades = fades

    const ctx = {
        document,
        console,
        $: jq,
        setTimeout,
        clearTimeout,
        // Timers are irrelevant here and would keep the test process alive.
        setInterval: () => 0,
        clearInterval(){},
        LoggerUtil: { getLogger: () => ({ info(){}, warn(){}, error(){}, debug(){} }) },
        Lang: { queryJS: (k) => k, query: (k) => k },
        ConfigManager: configManager,
        DistroAPI: {
            getDistribution: async () => ({ rawDistribution: { rss: 'https://news.example/rss' } })
        },
        Imperium: {
            // Never resolves: the top-level status refresh stops at its first await.
            mojangStatus: () => new Promise(() => {}),
            onLaunchEvent(){}
        },
        crypto: {},
        URL,
        // Landing.ejs ids that the script reads as browser globals.
        newsErrorRetry: new FakeElement()
    }
    vm.createContext(ctx)
    vm.runInContext(SRC, ctx)
    return { ctx, jq }
}

function fadesOf(jq, selector){
    return jq.fades
        .filter((entry) => entry.target === selector)
        .flatMap((entry) => entry.fades.map(([direction]) => direction))
}

test('a failed news fetch shows the failed state and keeps the news cache', async () => {
    const cached = { date: 1700000000000, content: 'abc123', dismissed: true }
    const configManager = makeConfigManager({ ...cached })
    const { ctx, jq } = loadLanding({ ajax: ajaxFailure(), configManager })

    await ctx.initNews()

    assert.deepStrictEqual(fadesOf(jq, '#newsErrorFailed'), ['in'], 'the failed state with Try Again is shown')
    assert.deepStrictEqual(fadesOf(jq, '#newsErrorNone'), [], 'a failure is not shown as No News')
    assert.deepStrictEqual(configManager.calls.set, [], 'a failed fetch must not overwrite the news cache')
    assert.strictEqual(configManager.calls.save, 0, 'a failed fetch must not save the config')
    assert.deepStrictEqual(configManager.newsCache, cached, 'the cached article and dismissal survive')
})

test('an empty news feed still shows No News', async () => {
    const configManager = makeConfigManager({ date: 1700000000000, content: 'abc123', dismissed: false })
    const { ctx, jq } = loadLanding({ ajax: ajaxEmptyFeed(), configManager })

    await ctx.initNews()

    assert.deepStrictEqual(fadesOf(jq, '#newsErrorNone'), ['in'], 'the No News state is shown')
    assert.deepStrictEqual(fadesOf(jq, '#newsErrorFailed'), [], 'an empty feed is not a failure')
})
