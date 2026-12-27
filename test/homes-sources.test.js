'use strict';
/**
 * OpenVibe.Homes /sources (server/homes/sources-page.js): where each number comes from.
 *   - Census, FHFA and HUD each have their own card with what it measures, its method, what it covers and its terms;
 *   - the coverage is counted from the data held: the cities file, and the FHFA rows actually stored;
 *   - FHFA tells "not loaded" from "could not be checked": a failed query is never shown as none, and is not cached;
 *   - every listing site is tagged as a deep link, with what its link opens and how its address was checked;
 *   - the page is linked from the home, the search and each city page, and is in the sitemap and llms.txt.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');
const sites = require('../server/homes/sites');
const cities = require('../server/aggregate/cities');
const { fhfaCoverage } = require('../server/homes/sources-page');

const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
const nominatimSlc = [{
    lat: '40.7596198', lon: '-111.8867975', display_name: 'Salt Lake City, Salt Lake County, Utah, 84111, United States',
    boundingbox: ['40.6996', '40.8533', '-112.1015', '-111.7393'],
    address: { city: 'Salt Lake City', county: 'Salt Lake County', state: 'Utah', 'ISO3166-2-lvl4': 'US-UT', postcode: '84111', country: 'United States', country_code: 'us' },
}];
const housingFetchImpl = async (url) => (new URL(String(url)).pathname.endsWith('/search') ? json(nominatimSlc) : json({ features: [] }));

const client = (t) => (path) => new Promise((resolve, reject) => {
    const u = new URL(t.base + path);
    http.get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: { Host: 'openvibe.homes' } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
});
const cardOf = (text, id) => { const i = text.indexOf(`id="${id}"`); return i < 0 ? '' : text.slice(i, text.indexOf('</article>', i)); };

(async () => {
    await check('the FHFA coverage: off, empty, counted, and a failed query is not "none"', async () => {
        const on = { hpi: { enabled: true } };
        assert.deepStrictEqual(await fhfaCoverage({ hpi: { enabled: false } }, null), { state: 'off' });
        assert.deepStrictEqual(await fhfaCoverage(on, { db: { maybe: async () => ({ states: 0, metros: 0, first: null, latest: null }) } }), { state: 'empty' });
        assert.deepStrictEqual(await fhfaCoverage(on, { db: { maybe: async () => { throw new Error('connection refused'); } } }), { state: 'error' });
    });

    // ── The index off (as in development): the Census card is counted, FHFA says it is not loaded ──
    const t = await boot({ housingFetchImpl, env: { RENT_HOMES_URL: 'https://openvibe.homes', RENT_HPI: 'false' } });
    const homes = client(t);
    try {
        await check('each dataset has its own card: measures, method, covers, terms', async () => {
            const r = await homes('/sources');
            assert.strictEqual(r.status, 200, r.text.slice(0, 300));
            assert.ok(r.text.includes('<h1>Where the numbers come from</h1>'));
            for (const id of ['census', 'fhfa', 'hud']) {
                const card = cardOf(r.text, id);
                for (const label of ['Measures', 'Method', 'Covers', 'Terms']) assert.ok(card.includes(`<dt>${label}</dt>`), `${id} says ${label}`);
                assert.ok(/no key/.test(card), `${id} needs no key`);
            }
            const census = cardOf(r.text, 'census');
            const valued = cities.cities.filter((c) => c.value != null).length;
            assert.ok(census.includes(`${valued.toLocaleString('en-US')} US cities with a home value, in ${cities.states().length} states and territories`), census);
            assert.ok(census.includes(cities.SOURCE.years) && census.includes(`Built on ${cities.SOURCE.built}`));
            assert.ok(/90% margin of error/.test(census));
            assert.ok(/an index, not a price/.test(cardOf(r.text, 'fhfa')));
            assert.ok(/40th percentile/.test(cardOf(r.text, 'hud')) && /not on OpenVibe\.Homes/.test(cardOf(r.text, 'hud')), 'HUD is named where it is shown');
            assert.match(cardOf(r.text, 'fhfa'), /data-state="off">Not loaded on this server yet/);
            assert.match(r.text, /<meta name="robots" content="index, follow">/);
        });

        await check('every listing site is a deep link, with what it opens and how it was checked', async () => {
            const r = await homes('/sources');
            for (const x of sites.SITES) {
                const at = r.text.indexOf(`<tr id="site-${x.id}">`);
                assert.ok(at > 0, `${x.id} is listed`);
                const rowText = r.text.slice(at, r.text.indexOf('</tr>', at));
                assert.ok(rowText.includes('<span class="src-tag">Deep link</span>'), `${x.id} is tagged`);
                assert.ok(['results', 'wall'].includes(x.checked), `${x.id} has a check`);
            }
            const row = (id) => { const at = r.text.indexOf(`<tr id="site-${id}">`); return r.text.slice(at, r.text.indexOf('</tr>', at)); };
            assert.ok(row('redfin').includes('A US ZIP code only') && row('redfin').includes('showed results'));
            assert.ok(row('hud').includes('The whole state') && row('auction').includes('The whole state'));
            assert.ok(row('zillow').includes('blocks automated checks, so it was not opened'), 'a bot wall is said, not passed off as checked');
            assert.ok(row('netr').includes('County property records'));
            assert.ok(r.text.includes(`Addresses were checked on ${sites.CHECKED_ON}`));
            assert.ok(/copies no listing, runs no scraper/.test(r.text));
        });

        await check('linked from the home, the search and each city page; in the sitemap and llms.txt', async () => {
            assert.ok((await homes('/')).text.includes('href="/sources#h-links"'), 'the home\'s sites fold');
            assert.ok((await homes('/search?q=Salt+Lake+City&kind=home')).text.includes('href="/sources"'), 'the search');
            assert.ok((await homes('/in/tx/austin')).text.includes('href="/sources"'), 'a city page');
            assert.ok((await homes('/sitemap.xml')).text.includes('<loc>https://openvibe.homes/sources</loc>'));
            assert.ok((await homes('/llms.txt')).text.includes('https://openvibe.homes/sources'));
            const md = await homes('/sources.md');
            assert.strictEqual(md.status, 200, 'llms.txt links its Markdown twin');
            assert.ok(/^text\/markdown/.test(md.headers['content-type']) && md.text.includes('Where the numbers come from') && md.text.includes('Deep link'));
            const rent = await t.get('/sources');
            assert.strictEqual(rent.status, 200);
            assert.ok(cardOf(rent.text, 'bls') && !cardOf(rent.text, 'fhfa'), 'Rent has its own sources, not the Homes page');
        });
    } finally { await t.close(); }

    // ── The index on: counted from the stored rows; a failed query says so and is not cached ──
    const u = await boot({ env: { RENT_HOMES_URL: 'https://openvibe.homes', RENT_HPI: 'true' } });
    const homes2 = client(u);
    try {
        await check('FHFA coverage is counted from the stored rows', async () => {
            const db = u.ctx.s.db;
            const put = (level, id, name, st, yr, q) => db.query(
                'INSERT INTO area_price_index (level, place_id, place_name, states, yr, quarter, index_nsa, fetched_at) VALUES ($1, $2, $3, $4, $5, $6, 100, $7)',
                [level, id, name, st, yr, q, '2026-12-01T03:00:00.000Z']);
            await put('state', 'UT', 'Utah', 'UT', 2021, 1);
            await put('state', 'UT', 'Utah', 'UT', 2026, 2);
            await put('state', 'CO', 'Colorado', 'CO', 2026, 2);
            await put('msa', '41620', 'Salt Lake City-Murray, UT', 'UT', 2026, 2);
            const r = await homes2('/sources');
            assert.match(cardOf(r.text, 'fhfa'), /data-state="counted">2 states and 1 metro area, Q1 2021 to Q2 2026, read from FHFA on 2026-12-01\./);
            assert.ok(r.headers['cache-control'] && /max-age=300/.test(r.headers['cache-control']), r.headers['cache-control']);
        });

        await check('a failed FHFA query reads "could not be checked", never "not loaded", and is not cached', async () => {
            // The query is made to fail in the store, not by DDL: on PostgreSQL the service role does not own the table.
            const db = u.ctx.s.db;
            const realMaybe = db.maybe;
            let failed = 0;
            db.maybe = (text, values) => {
                if (/\bFROM area_price_index\b/.test(String(text))) { failed++; return Promise.reject(new Error('relation "area_price_index" is unreachable (test)')); }
                return realMaybe(text, values);
            };
            try {
                const r = await homes2('/sources');
                assert.strictEqual(failed, 1, 'the page asked the store for the FHFA coverage');
                assert.strictEqual(r.status, 200);
                assert.match(cardOf(r.text, 'fhfa'), /data-state="error">Could not be checked just now/);
                assert.ok(!/Not loaded/.test(cardOf(r.text, 'fhfa')));
                assert.ok(!/max-age=300/.test(String(r.headers['cache-control'] || '')), `not cached: ${r.headers['cache-control']}`);
            } finally { db.maybe = realMaybe; }
        });
    } finally { await u.close(); }
    done();
})();
