'use strict';
/**
 * /glossary (plan-link-graph-1218 piece 7, Rent): the per-site glossary page rendered from the network
 * term registry. The registry client caches by TTL, serves its last good entry when a refresh fails,
 * and propagates the failure when it has nothing — the page then answers an honest 503. Entries
 * without a label or an https target never reach the page.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');
const { startNetwork } = require('./helpers/mocks');
const { createGlossaryClient, cleanTerm, glossaryPage } = require('../server/glossary');

const TERMS = {
    version: '2026-12-19.1',
    terms: [
        { id: 't1', label: 'OpenVibe.Live', url: 'https://openvibe.live/', summary: 'Watch streams live.', site: 'live', kind: 'site', aliases: ['Live'] },
        { id: 't2', label: 'WebRTC', url: 'https://openvibe.wiki/s/openvibe/webrtc', summary: 'Real-time media in the browser.', site: 'wiki', kind: 'concept', aliases: [] },
        { id: 't3', label: 'javascript:alert(1)', url: 'javascript:alert(1)', kind: 'concept' },
        { id: 't4', label: '', url: 'https://openvibe.live/no-label', kind: 'site' },
        'not-an-object',
    ],
};
const jsonRes = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

(async () => {
    // cleanTerm: only labelled https targets survive.
    assert.equal(cleanTerm(null), null);
    assert.equal(cleanTerm({ label: 'X', url: 'javascript:alert(1)' }), null);
    assert.equal(cleanTerm({ label: 'X', url: 'http://openvibe.live/' }), null, 'http targets are not linked');
    assert.equal(cleanTerm({ label: ' ', url: 'https://openvibe.live/' }), null);
    assert.deepStrictEqual(cleanTerm(TERMS.terms[0]).aliases, ['Live']);
    assert.ok(cleanTerm({ ...TERMS.terms[0], aliases: Array.from({ length: 40 }, (_, i) => `Alias ${i}`) }).aliases.length <= 32, 'aliases are capped');
    assert.ok(cleanTerm({ ...TERMS.terms[0], label: 'X'.repeat(300) }).label.length <= 200, 'labels are bounded');

    // URL destinations survive byte-for-byte; unusable https targets and overlong URLs are refused, not truncated.
    for (const bad of ['https://', 'https:///path', 'https://user:pass@openvibe.live/', 'https://openvibe.live/a b', 'https://openvibe.live/a\nb']) {
        assert.equal(cleanTerm({ label: 'Bad', url: bad }), null, `refused ${JSON.stringify(bad)}`);
    }
    const exact = 'https://openvibe.live/watch?x=1#frag';
    assert.equal(cleanTerm({ label: 'Exact', url: exact }).url, exact, 'destination preserved exactly');
    assert.equal(cleanTerm({ label: 'Long', url: `https://openvibe.live/${'a'.repeat(600)}` }), null, 'overlong URL refused instead of truncated');

    // Client: TTL cache, stale-on-error, propagate-with-nothing.
    let now = 1000000;
    let calls = 0;
    let fail = false;
    const client = createGlossaryClient({
        networkUrl: 'https://network.test', ttlMs: 60000, now: () => now,
        fetchImpl: async () => { calls++; if (fail) throw new Error('registry down'); return jsonRes(TERMS); },
    });
    const first = await client.list();
    assert.equal(first.version, '2026-12-19.1');
    assert.deepStrictEqual(first.terms.map((t) => t.id), ['t1', 't2'], 'bad entries filtered');
    await client.list();
    assert.equal(calls, 1, 'fresh cache serves without fetching');
    now += 61000;
    await client.list();
    assert.equal(calls, 2, 'expired cache refetches');
    fail = true;
    now += 61000;
    assert.equal((await client.list()).terms.length, 2, 'failed refresh serves the last good entry');
    // A non-empty malformed refresh is a failure (keeps the good entry); a genuine empty registry updates it.
    let victim = TERMS;
    const guarded = createGlossaryClient({
        networkUrl: 'https://network.test', ttlMs: 0, now: () => 5000,
        fetchImpl: async () => jsonRes(victim),
    });
    assert.equal((await guarded.list()).version, TERMS.version);
    victim = { version: 'bad', terms: [{ label: 'No url', url: 'http://openvibe.live/' }, null, 'x'] };
    assert.equal((await guarded.list()).version, TERMS.version, 'all-malformed refresh keeps last good data');
    victim = { version: 'empty', terms: [] };
    const genuine = await guarded.list();
    assert.equal(genuine.version, 'empty');
    assert.deepStrictEqual(genuine.terms, [], 'genuine empty registry is accepted');

    // Overlapping refreshes: the older request never overwrites the newer one, in either completion order.
    const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
    const overlap = (resolvers) => {
        let i = 0;
        return createGlossaryClient({ networkUrl: 'https://network.test', ttlMs: 60000, now: () => 1000, fetchImpl: async () => jsonRes(await resolvers[i++].promise) });
    };
    const d1 = deferred(); const d2 = deferred();
    const c1 = overlap([d1, d2]);
    const first1 = c1.list(); const first2 = c1.list();
    d2.resolve({ version: 'new', terms: [TERMS.terms[0]] });
    await first2;
    d1.resolve({ version: 'old', terms: [TERMS.terms[1]] });
    await first1;
    assert.equal((await c1.list()).version, 'new', 'newer completion first stays final when older later resolves');
    const e1 = deferred(); const e2 = deferred();
    const c2 = overlap([e1, e2]);
    const older = c2.list(); const newer = c2.list();
    e1.resolve({ version: 'old2', terms: [TERMS.terms[0]] });
    await older;
    e2.resolve({ version: 'new2', terms: [TERMS.terms[1]] });
    await newer;
    assert.equal((await c2.list()).version, 'new2', 'older completion first is superseded by newer');

    const empty = createGlossaryClient({ networkUrl: 'https://network.test', fetchImpl: async () => { throw new Error('down'); } });
    await assert.rejects(empty.list(), /down/);
    const badStatus = createGlossaryClient({ networkUrl: 'https://network.test', fetchImpl: async () => jsonRes({}, false, 503) });
    await assert.rejects(badStatus.list(), /503/);

    const declared = createGlossaryClient({
        networkUrl: 'https://network.test',
        fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers({ 'content-length': String(2 * 1024 * 1024 + 1) }), body: null }),
    });
    await assert.rejects(declared.list(), /more than .* bytes/, 'declared oversized response refused');

    let cancelled = false;
    const chunks = Array.from({ length: 12 }, () => new Uint8Array(200 * 1024).fill(32));
    const streaming = createGlossaryClient({
        networkUrl: 'https://network.test',
        fetchImpl: async () => ({
            ok: true, status: 200, headers: new Headers(),
            body: new ReadableStream({
                pull(controller) { const next = chunks.shift(); if (next) controller.enqueue(next); else controller.close(); },
                cancel() { cancelled = true; },
            }),
        }),
    });
    await assert.rejects(streaming.list(), /more than .* bytes/, 'streamed oversized response refused');
    assert.equal(cancelled, true, 'oversized stream cancelled');

    const manyTerms = { version: 'v1', terms: Array.from({ length: 5001 }, (_, i) => ({ id: `t${i}`, label: `Term ${i}`, url: `https://openvibe.network/${i}`, kind: 'concept' })) };
    const tooMany = createGlossaryClient({ networkUrl: 'https://network.test', fetchImpl: async () => jsonRes(manyTerms) });
    await assert.rejects(tooMany.list(), /more than 5000 terms/, 'oversized term count refused before rendering');

    let cacheNow = 0;
    let badRefresh = false;
    const cachedBefore = createGlossaryClient({
        networkUrl: 'https://network.test', ttlMs: 1000, now: () => cacheNow,
        fetchImpl: async () => jsonRes(badRefresh ? manyTerms : TERMS),
    });
    await cachedBefore.list();
    cacheNow = 2000;
    badRefresh = true;
    assert.equal((await cachedBefore.list()).terms.length, 2, 'last good entry survives a bad refreshed registry');

    // Renderer: kind order, label order, escaping, honest empty state.
    const page = String(glossaryPage({ version: 'v9', terms: [
        { label: 'WebRTC', url: 'https://openvibe.wiki/s/openvibe/webrtc', summary: 'Real-time media.', site: 'wiki', kind: 'concept', aliases: [] },
        { label: 'OpenVibe.Live', url: 'https://openvibe.live/', summary: 'Watch streams live.', site: 'live', kind: 'site', aliases: ['Live'] },
        { label: '<script>alert(1)</script>', url: 'https://openvibe.live/x', summary: '', site: '', kind: 'site', aliases: [] },
    ] }));
    assert.ok(page.indexOf('>Sites<') > -1 && page.indexOf('>Sites<') < page.indexOf('>Concepts<'), 'plan kind order: sites before concepts');
    assert.ok(page.indexOf('&lt;script&gt;') > -1 && !page.includes('<script>alert(1)</script>'), 'labels are escaped');
    assert.match(page, /Also called: Live/);
    assert.match(page, /version v9/);
    assert.match(String(glossaryPage({ terms: [] })), /Nothing is in the network glossary yet/);

    // Route: /glossary serves the registry page anonymously with JSON-LD.
    const upstream = await startNetwork();
    const stub = http.createServer((req, res) => {
        if (req.url.startsWith('/api/v1/terms')) {
            res.writeHead(200, { 'content-type': 'application/json', etag: `"${TERMS.version}"` });
            return res.end(JSON.stringify(TERMS));
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
            try {
                const headers = { ...req.headers };
                delete headers.host; delete headers['content-length']; delete headers.connection; delete headers['accept-encoding'];
                const r = await fetch(new URL(req.url, upstream.url), {
                    method: req.method, headers,
                    body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks), redirect: 'manual',
                });
                const out = {};
                r.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'content-length'].includes(k.toLowerCase())) out[k] = v; });
                res.writeHead(r.status, out);
                res.end(Buffer.from(await r.arrayBuffer()));
            } catch (e) { res.writeHead(502); res.end(String(e && e.message)); }
        });
    });
    await new Promise((r) => stub.listen(0, '127.0.0.1', r));
    const t = await boot({ env: { OV_NETWORK_URL: `http://127.0.0.1:${stub.address().port}` } });
    try {
        await check('/glossary renders the stub registry anonymously, with JSON-LD', async () => {
            const r = await t.get('/glossary');
            assert.strictEqual(r.status, 200, r.text.slice(0, 400));
            assert.ok(r.text.includes('>OpenVibe.Live</a>'), 'site term linked by label');
            assert.ok(r.text.includes('https://openvibe.live/'), 'site target present');
            assert.ok(r.text.includes('WebRTC'), 'concept term listed');
            assert.ok(!r.text.includes('javascript:alert(1)'), 'non-https targets never render');
            assert.ok(r.text.includes('ItemList'), 'JSON-LD list rides the page');
        });
    } finally {
        await t.close();
        await upstream.close();
        stub.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
