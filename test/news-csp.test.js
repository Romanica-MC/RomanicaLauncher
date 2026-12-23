/**
 * The news panel fetches the RSS feed named by the distribution index
 * (distribution/distribution.json), falling back to a hardcoded URL in
 * landing.js. The renderer is CSP-bound, so a feed host that is not in
 * app/app.ejs connect-src is silently blocked and the panel degrades to
 * its empty/failed state. These three values live in different files, so
 * this test ties them together: changing either side alone fails with
 * both values in the message.
 */
const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const path   = require('path')

const ROOT = path.resolve(__dirname, '..')

function read(rel){
    return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

/** The sources of the CSP connect-src directive in app/app.ejs. */
function connectSrcSources(appEjs){
    const meta = /http-equiv="Content-Security-Policy"[^>]*content="([^"]+)"/.exec(appEjs)
    assert.notStrictEqual(meta, null, 'app/app.ejs must carry a CSP meta tag')
    const directive = meta[1].split(';').map(d => d.trim()).find(d => /^connect-src\s/.test(d))
    assert.ok(directive, 'the page CSP must declare connect-src')
    return directive.split(/\s+/).slice(1)
}

/** The hardcoded feed landing.js falls back to when the distribution declares no rss URL. */
function fallbackFeedSource(landingJs){
    const match = /rawDistribution\.rss\s*\|\|\s*['"]([^'"]+)['"]/.exec(landingJs)
    assert.notStrictEqual(match, null, 'landing.js must declare a fallback RSS feed next to rawDistribution.rss')
    return match[1]
}

function defaultPort(protocol){
    if(protocol === 'https:') return '443'
    if(protocol === 'http:') return '80'
    return ''
}

/**
 * CSP host-source matching for the https feeds this launcher fetches:
 * exact hosts, *.wildcard subdomains, scheme, port and path. 'self' is
 * the page's own origin, which is file:// in the packaged launcher, so
 * it never covers an https feed host.
 */
function sourceAllows(url, source){
    if(source === '*') return true
    if(source === '\'self\'') return false

    const match = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/:]+)(?::(\d+|\*))?(\/.*)?$/i.exec(source)
    if(!match) return false
    const [, scheme, host, port, sourcePath] = match

    if(scheme && scheme.toLowerCase() !== url.protocol.slice(0, -1)) return false
    // No scheme in the source: the feeds are https, so only https counts.
    if(!scheme && url.protocol !== 'https:') return false

    const hostname = host.toLowerCase()
    const hostOk = hostname === '*'
        || (hostname.startsWith('*.')
            ? url.hostname.endsWith(hostname.slice(1))
            : url.hostname === hostname)
    if(!hostOk) return false

    // A source without a port only matches the scheme's default port,
    // which URL normalises away (url.port is '' then).
    if(port === '*') return true
    if(port) return (url.port || defaultPort(url.protocol)) === port
    if(url.port !== '') return false

    if(sourcePath){
        const prefix = sourcePath.endsWith('/') ? sourcePath : sourcePath + '/'
        return url.pathname === sourcePath || url.pathname.startsWith(prefix)
    }
    return true
}

function cspAllows(target, sources){
    const url = new URL(target)
    return sources.some(source => sourceAllows(url, source))
}

const connectSrc = connectSrcSources(read('app/app.ejs'))
const fallbackFeed = fallbackFeedSource(read('app/assets/js/scripts/landing.js'))
const distribution = JSON.parse(read('distribution/distribution.json'))

test('the CSP matcher only allows what connect-src declares', () => {
    const sources = ['\'self\'', 'https://romanica.net', 'https://github.com']
    assert.strictEqual(cspAllows('https://romanica.net/news.rss', sources), true, 'the declared host is allowed')
    assert.strictEqual(cspAllows('https://github.com/Romanica-MC/RomanicaLauncher', sources), true, 'a second declared host is allowed')
    assert.strictEqual(cspAllows('https://news.example/rss', sources), false, 'an undeclared host must be rejected')
    assert.strictEqual(cspAllows('https://sub.romanica.net/news.rss', sources), false, 'a subdomain is not the declared host')
    assert.strictEqual(cspAllows('https://romanica.net:8443/news.rss', sources), false, 'a non-default port must be rejected')
    assert.strictEqual(cspAllows('https://cdn.romanica.net/news.rss', ['https://*.romanica.net']), true, 'a wildcard covers subdomains')
})

test('the landing.js fallback RSS feed is inside the page CSP connect-src', () => {
    assert.ok(cspAllows(fallbackFeed, connectSrc),
        `fallback RSS feed ${fallbackFeed} is not allowed by app/app.ejs connect-src: ${connectSrc.join(' ')}`)
})

test('the distribution RSS feed is inside the page CSP connect-src', (t) => {
    if(!distribution.rss){
        t.skip('distribution/distribution.json declares no rss feed')
        return
    }
    assert.ok(cspAllows(distribution.rss, connectSrc),
        `distribution RSS feed ${distribution.rss} is not allowed by app/app.ejs connect-src: ${connectSrc.join(' ')}`)
})
