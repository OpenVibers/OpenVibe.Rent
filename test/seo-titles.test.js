'use strict';
/**
 * Searched titles (M6-1): both brands this layout serves lead their home/fallback titles and descriptions
 * with the words people search for (apartments/houses/rooms for rent; homes for sale) instead of the bare
 * slogan; a short page title still carries the site suffix; a long listing title keeps its full text. The
 * home routes on both hosts serve exactly these (HTML, OG, X), and llms-full names the same home title. Per-listing titles live in the held http/pages.js
 * (Rent #504 glossary) and are unchanged here.
 */
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const { boot } = require('./helpers/boot');
const { renderPage } = require('../server/render/layout');
const { publicPages } = require('../server/http/discovery');

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const titleOf = (html) => decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
const metaOf = (html, name) => decode((html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) || [])[1] || '');

const config = { baseUrl: 'https://openvibe.rent', homes: { url: 'https://openvibe.homes' } };
const page = (o) => String(renderPage({ config, index: true, viewer: { kind: 'anonymous' }, path: '/', body: '<p>x</p>', ...o }));

(async () => {
    let failed = 0;
    const check = async (name, fn) => {
        try { await fn(); console.log(`  ✓ ${name}`); }
        catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message}`); }
    };

    await check('the Rent home fallback title and description carry the searched rental words', () => {
        const html = page({});
        assert.strictEqual(titleOf(html), 'OpenVibe.Rent: Apartments, Houses & Rooms for Rent');
        assert.ok(titleOf(html).length <= 60, `rent home title too long (${titleOf(html).length})`);
        assert.strictEqual(metaOf(html, 'og:title'), titleOf(html));
        assert.strictEqual(metaOf(html, 'twitter:title'), titleOf(html));
        const desc = metaOf(html, 'description');
        assert.ok(desc.startsWith('Apartments, houses and rooms for rent from every rental site'), desc);
        assert.ok(desc.length <= 160, `rent fallback description too long (${desc.length})`);
    });

    await check('the Homes home fallback title and description carry the searched buying words', () => {
        const html = page({ site: 'homes' });
        assert.strictEqual(titleOf(html), 'OpenVibe.Homes: Homes for Sale, Every Site One Search');
        assert.ok(titleOf(html).length <= 60, `homes home title too long (${titleOf(html).length})`);
        const desc = metaOf(html, 'description');
        assert.ok(desc.startsWith('Homes for sale: search every listing site in one place'), desc);
        assert.ok(desc.length <= 160, `homes fallback description too long (${desc.length})`);
    });

    await check('a short title still carries the site suffix', () => {
        const html = page({ title: 'Rent by city', path: '/in' });
        assert.strictEqual(titleOf(html), 'Rent by city · OpenVibe.Rent');
        assert.strictEqual(metaOf(html, 'twitter:title'), titleOf(html));
    });

    const LONG_LISTING = 'Sunny two bedroom apartment with balcony near the park';
    assert.ok(LONG_LISTING.length > 42 && LONG_LISTING.length <= 60, `fixture listing title ${LONG_LISTING.length} chars`);
    await check('a long listing title keeps its full text instead of a clipped suffix', () => {
        const html = page({ title: LONG_LISTING, path: '/listings/x' });
        assert.strictEqual(titleOf(html), LONG_LISTING);
        assert.strictEqual(metaOf(html, 'og:title'), LONG_LISTING);
        assert.ok(titleOf(html).length <= 60, 'long title within 60 chars');
    });

    // The home routes serve the searched metadata itself, whole (no second site suffix), not their own older titles.
    const RENT_TITLE = 'OpenVibe.Rent: Apartments, Houses & Rooms for Rent';
    const RENT_DESC = 'Apartments, houses and rooms for rent from every rental site in one search, with typical rents by city. OpenVibe handles no payments or deposits.';
    const HOMES_TITLE = 'OpenVibe.Homes: Homes for Sale, Every Site One Search';
    const HOMES_DESC = 'Homes for sale: search every listing site in one place, with Census median home values by city and links to county property records.';
    const assertHomeMeta = (text, title, desc, who) => {
        assert.strictEqual(titleOf(text), title, `${who} <title>`);
        assert.strictEqual(metaOf(text, 'og:title'), title, `${who} og:title`);
        assert.strictEqual(metaOf(text, 'twitter:title'), title, `${who} twitter:title`);
        assert.strictEqual(metaOf(text, 'description'), desc, `${who} description`);
        assert.strictEqual(metaOf(text, 'og:description'), desc, `${who} og:description`);
        assert.strictEqual(metaOf(text, 'twitter:description'), desc, `${who} twitter:description`);
    };
    await check('the Homes fallback describes Census estimates and county record links, not prices from records', () => {
        const desc = metaOf(page({ site: 'homes' }), 'description');
        assert.strictEqual(desc, HOMES_DESC);
        assert.ok(!/prices from public records/i.test(desc), desc);
    });

    await check('both real home routes serve the searched title and description (HTML, OG, X and llms-full)', async () => {
        const pages = await publicPages(null);
        const home = pages.find((p) => p.path === '/');
        assert.ok(home, 'home entry exists');
        assert.strictEqual(home.title, RENT_TITLE, 'Rent discovery home title matches the served Rent title');

        const t = await boot();
        try {
            const r = await t.get('/');
            assert.strictEqual(r.status, 200);
            assertHomeMeta(r.text, RENT_TITLE, RENT_DESC, 'Rent guest');
            assert.ok(r.text.includes('Every rental site.'), 'the Rent hero copy is unchanged');
            const signed = await t.get('/', { as: t.network.addUser('seo') });
            assert.strictEqual(signed.status, 200);
            assertHomeMeta(signed.text, RENT_TITLE, RENT_DESC, 'Rent signed in');
            const full = await t.get('/llms-full.txt');
            assert.strictEqual(full.status, 200);
            assert.ok(full.text.includes(RENT_TITLE), 'Rent llms-full carries the served home title');
            const inner = await t.get('/in');
            assert.ok(/ · OpenVibe\.Rent<\/title>/.test(inner.text), 'a city list page keeps its own suffixed title');
            assert.notStrictEqual(titleOf(inner.text), RENT_TITLE);
        } finally { await t.close(); }

        const th = await boot({ env: { RENT_HOMES_URL: 'https://openvibe.homes' } });
        // fetch() drops a Host header; the Homes host needs a plain http request (same pattern as homes.test.js).
        const homesGet = (path) => new Promise((resolve, reject) => {
            const u = new URL(th.base + path);
            require('http').get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: { Host: 'openvibe.homes' } }, (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
            }).on('error', reject);
        });
        try {
            const r = await homesGet('/');
            assert.strictEqual(r.status, 200, `homes home ${r.status}`);
            assertHomeMeta(r.text, HOMES_TITLE, HOMES_DESC, 'Homes');
            assert.ok(r.text.includes('Buying a home?'), 'the Homes hero copy is unchanged');
            const full = await homesGet('/llms-full.txt');
            assert.strictEqual(full.status, 200);
            assert.ok(full.text.includes(HOMES_TITLE), 'Homes llms-full carries the served home title');
            const inner = await homesGet('/in');
            assert.ok(/ · OpenVibe\.Homes<\/title>/.test(inner.text), 'the Homes city list keeps its own suffixed title');
        } finally { await th.close(); }
    });

    await check('both home summaries appear in discovery and every anonymous Markdown form', async () => {
        const t = await boot({ env: { RENT_HOMES_URL: 'https://openvibe.homes' } });
        const cookie = t.signIn(t.network.addUser('seo_twin'));
        const get = (host, path, { method = 'GET', accept = 'text/html', signed = false } = {}) => new Promise((resolve, reject) => {
            const headers = { Host: host, Accept: accept, ...(signed ? { Cookie: cookie } : {}) };
            const q = require('node:http').request(new URL(path, t.base), { method, headers }, (r) => {
                const chunks = [];
                r.on('data', (chunk) => chunks.push(chunk));
                r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, text: Buffer.concat(chunks).toString('utf8') }));
                r.on('error', reject);
            });
            q.on('error', reject);
            q.end();
        });
        try {
            for (const [host, title, desc, hero] of [
                ['openvibe.rent', RENT_TITLE, RENT_DESC, 'Every rental site.'],
                ['openvibe.homes', HOMES_TITLE, HOMES_DESC, 'Buying a home?'],
            ]) {
                const origin = `https://${host}`;
                const short = await get(host, '/llms.txt');
                assert.strictEqual(short.status, 200);
                assert.ok(short.text.includes(`- [${title}](${origin}/index.md): ${desc}`), `${host} llms.txt home link`);
                const full = await get(host, '/llms-full.txt');
                assert.strictEqual(full.status, 200);
                const fullLines = full.text.split('\n').map((line) => line.trim()).filter(Boolean);
                const homeIndex = fullLines.indexOf(`### ${title}`);
                assert.ok(homeIndex >= 0, `${host} llms-full home heading`);
                assert.deepStrictEqual(fullLines.slice(homeIndex + 1, homeIndex + 3), [`URL: ${origin}/`, desc]);
                const html = await get(host, '/');
                assert.ok(html.headers.vary.split(/,\s*/i).some((v) => /^accept$/i.test(v)), `${host} HTML varies on Accept`);
                for (const signed of [false, true]) {
                    for (const [path, accept] of [['/index.md', 'text/html'], ['/?format=markdown', 'text/html'], ['/', 'text/markdown']]) {
                        const md = await get(host, path, { accept, signed });
                        assert.strictEqual(md.status, 200, `${host}${path} ${accept}`);
                        assert.match(md.headers['content-type'], /^text\/markdown\b/);
                        assert.ok(md.text.includes(`title: ${JSON.stringify(title)}`));
                        assert.ok(md.text.includes(`canonical: ${JSON.stringify(`${origin}/`)}`));
                        assert.ok(md.text.includes(`\n\n${desc}\n\n`), `${host}${path} home description`);
                        assert.ok(md.text.includes(hero));
                        assert.ok(!md.text.includes('Signed in as'));
                        const head = await get(host, path, { method: 'HEAD', accept, signed });
                        assert.strictEqual(head.status, 200);
                        assert.strictEqual(head.text, '');
                    }
                }
                const city = await get(host, '/in.md');
                assert.strictEqual(city.status, 200);
                assert.ok(!city.text.includes(desc), `${host} city twin keeps its own text`);
            }
        } finally { await t.close(); }
    });

    if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
    console.log('\nall passed');
})().catch((e) => { console.error(e); process.exit(1); });
