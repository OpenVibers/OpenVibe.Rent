'use strict';
/**
 * /glossary over real HTTP (Rent): one discoverable page with HTML/Markdown twins, consistent
 * GET/HEAD status and cache across cold/warm/recovered registry states, canonical slash redirects,
 * Vary negotiation, discovery, signed-in HTML, and Homes left separate.
 */
const assert = require('assert');
const http = require('http');
const { boot } = require('./helpers/boot');

const TERMS = {
    version: '2026-12-20.1',
    terms: [
        { id: 't1', label: 'OpenVibe.Live', url: 'https://openvibe.live/', summary: 'Watch streams live.', site: 'live', kind: 'site', aliases: ['Live'] },
        { id: 't2', label: 'WebRTC', url: 'https://openvibe.wiki/s/openvibe/webrtc', summary: 'Real-time media in the browser.', site: 'wiki', kind: 'concept', aliases: [] },
        { id: 't3', label: 'javascript:alert(1)', url: 'javascript:alert(1)', kind: 'concept' },
    ],
};
const cases = [
    ['/glossary', {}, false],
    ['/glossary', { accept: 'text/html;q=1, text/markdown;q=0.2' }, false],
    ['/glossary', { accept: 'text/markdown;q=0, */*;q=0.4' }, false],
    ['/glossary.md', { accept: 'text/html' }, true],
    ['/glossary?format=markdown', { accept: 'text/html' }, true],
    ['/glossary', { accept: 'text/markdown' }, true],
    ['/glossary', { accept: 'text/html;q=0.4, text/markdown;q=0.8' }, true],
];
const hasVary = (headers) => {
    const vary = (headers.get('vary') || '').toLowerCase().split(/,\s*/);
    for (const name of ['accept', 'cookie', 'authorization']) assert.ok(vary.includes(name), `missing Vary: ${name} (${headers.get('vary')})`);
};
const canonicalOf = (res) => {
    const text = res.text || '';
    const meta = /<link rel="canonical" href="([^"]+)"/.exec(text);
    if (meta) return meta[1];
    const link = /<([^>]+)>;\s*rel="canonical"/.exec(res.headers.get('link') || '');
    return link ? link[1] : null;
};
async function getGlossary(t, url, options, trailingSlash) {
    if (trailingSlash) {
        const alias = url.replace(/^(\/glossary(?:\.md)?)/, '$1/');
        const redirect = await t.get(alias, options);
        assert.strictEqual(redirect.status, 308, `${options.method || 'GET'} ${alias}`);
        assert.strictEqual(redirect.headers.get('location'), url, alias);
        hasVary(redirect.headers);
        if (options.method === 'HEAD') assert.strictEqual(redirect.text, '', alias);
    }
    return t.get(url, options);
}
function homesGet(t, path, headers = {}) {
    const u = new URL(t.base);
    return new Promise((resolve, reject) => {
        http.get({ hostname: u.hostname, port: u.port, path, headers: { Host: 'openvibe.homes', ...headers } }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        }).on('error', reject);
    });
}

(async () => {
    const t = await boot({ env: { RENT_HOMES_URL: 'https://openvibe.homes' } });
    t.network.setTerms(TERMS);
    try {
        const html = await t.get('/glossary');
        assert.strictEqual(html.status, 200, html.text.slice(0, 300));
        assert.match(html.headers.get('content-type'), /^text\/html/);
        assert.ok(html.text.includes('OpenVibe.Live'), 'term rendered');
        assert.ok(!html.text.includes('javascript:alert(1)'), 'non-https target never rendered');
        assert.match(html.text, /<link rel="alternate" type="text\/markdown" href="https:\/\/openvibe\.rent\/glossary\.md">/, 'HTML advertises its Markdown twin');
        assert.match(html.headers.get('link'), /<https:\/\/openvibe\.rent\/glossary\.md>; rel="alternate"; type="text\/markdown"/);
        assert.match(html.headers.get('cache-control'), /public, max-age=\d+/);
        assert.strictEqual(canonicalOf(html), 'https://openvibe.rent/glossary');
        for (const trailingSlash of [false, true]) for (const [url, headers, isMd] of cases) {
            const get = await getGlossary(t, url, { headers }, trailingSlash);
            const head = await getGlossary(t, url, { headers, method: 'HEAD' }, trailingSlash);
            assert.strictEqual(get.status, 200, url);
            assert.strictEqual(head.status, get.status, url);
            assert.strictEqual(head.text, '', url);
            for (const ans of [get, head]) hasVary(ans.headers);
            for (const k of ['content-type', 'cache-control', 'link']) assert.strictEqual(head.headers.get(k), get.headers.get(k), `${url} ${k}`);
            assert.match(get.headers.get('content-type'), isMd ? /^text\/markdown/ : /^text\/html/);
            assert.strictEqual(canonicalOf(get), 'https://openvibe.rent/glossary', `${url} canonical`);
            if (isMd) {
                assert.match(get.text, /# Glossary/);
                assert.ok(get.text.includes('OpenVibe.Live'));
                assert.ok(!get.text.includes('javascript:alert(1)'));
            }
        }
        const reader = t.network.addUser('glossaryreader');
        for (const trailingSlash of [false, true]) {
            const member = await getGlossary(t, '/glossary', { as: reader, headers: cases[1][1] }, trailingSlash);
            assert.strictEqual(member.status, 200);
            assert.match(member.headers.get('content-type'), /^text\/html/);
            assert.match(member.headers.get('cache-control'), /private, no-store/);
            assert.ok(member.text.includes('Signed in as') || member.text.includes('Sign out'), 'signed-in HTML keeps the account UI');
            hasVary(member.headers);
        }
        for (const p of ['/sitemap.xml', '/llms.txt', '/llms-full.txt']) {
            const r = await t.get(p);
            assert.strictEqual(r.status, 200, p);
            assert.match(r.text, /https:\/\/openvibe\.rent\/glossary(?:\.md)?(?:[^a-z0-9/]|$)/i, `${p} lists glossary`);
        }
        assert.strictEqual((await t.get('/sitemap.xml')).text.match(/<loc>https:\/\/openvibe\.rent\/glossary<\/loc>/g)?.length, 1, 'sitemap lists glossary once');

        // Homes stays separate: no Rent glossary page, twin or discovery entry on its host.
        for (const p of ['/glossary', '/glossary.md', '/glossary/']) {
            const h = await homesGet(t, p);
            assert.strictEqual(h.status, 404, `Homes ${p}`);
            assert.ok(!h.text.includes('OpenVibe glossary') && !h.text.includes('OpenVibe.Live</a>'), `Homes ${p} does not serve Rent glossary`);
        }
        for (const p of ['/sitemap.xml', '/llms.txt']) {
            const h = await homesGet(t, p);
            assert.strictEqual(h.status, 200, `Homes ${p}`);
            assert.ok(!h.text.includes('/glossary'), `Homes ${p} omits glossary`);
        }

        t.network.setTermsDown(true);
        for (const trailingSlash of [false, true]) for (const [url, headers, isMd] of cases) {
            for (const method of ['GET', 'HEAD']) {
                const r = await getGlossary(t, url, { headers, method }, trailingSlash);
                assert.strictEqual(r.status, 200, `warm fallback ${method} ${url}`);
                assert.match(r.headers.get('content-type'), isMd ? /^text\/markdown/ : /^text\/html/);
                hasVary(r.headers);
            }
        }
        const cold = await boot({ env: { RENT_HOMES_URL: 'https://openvibe.homes' } });
        cold.network.setTermsDown(true);
        try {
            for (const trailingSlash of [false, true]) for (const [url, headers, isMd] of cases) {
                for (const method of ['GET', 'HEAD']) {
                    const r = await getGlossary(cold, url, { headers, method }, trailingSlash);
                    assert.strictEqual(r.status, 503, `cold ${method} ${url}`);
                    assert.match(r.headers.get('content-type'), isMd ? /^text\/markdown/ : /^text\/html/);
                    assert.match(r.headers.get('cache-control'), /private, no-store/);
                    assert.match(r.headers.get('x-robots-tag'), /noindex/);
                    assert.strictEqual(r.headers.get('retry-after'), '30');
                    hasVary(r.headers);
                    if (method === 'HEAD') assert.strictEqual(r.text, '');
                    else assert.match(r.text, /Please try again/);
                }
            }
            cold.network.setTerms(TERMS);
            cold.network.setTermsDown(false);
            for (const trailingSlash of [false, true]) for (const [url, headers, isMd] of cases) {
                for (const method of ['GET', 'HEAD']) {
                    const r = await getGlossary(cold, url, { headers, method }, trailingSlash);
                    assert.strictEqual(r.status, 200, `recovered ${method} ${url}`);
                    assert.match(r.headers.get('content-type'), isMd ? /^text\/markdown/ : /^text\/html/);
                    hasVary(r.headers);
                }
            }
        } finally { await cold.close(); }
        console.log('glossary-http: Rent canonical/twin/Vary/discovery, GET/HEAD cold-warm-recovered, and Homes separation passed');
    } finally {
        await t.close();
    }
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
