'use strict';
/**
 * Searched titles (M6-1): both brands this layout serves lead their home/fallback titles and descriptions
 * with the words people search for (apartments/houses/rooms for rent; homes for sale) instead of the bare
 * slogan; a short page title still carries the site suffix; a long listing title keeps its full text. The
 * llms-full home title matches the served home title. Per-listing titles live in the held http/pages.js
 * (Rent #504 glossary) and are unchanged here.
 */
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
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

    await check('the llms-full home title matches the served home title', async () => {
        const pages = await publicPages(null);
        const home = pages.find((p) => p.path === '/');
        assert.ok(home, 'home entry exists');
        assert.strictEqual(home.title, 'OpenVibe.Rent: Apartments, Houses & Rooms for Rent');
    });

    if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
    console.log('\nall passed');
})().catch((e) => { console.error(e); process.exit(1); });
