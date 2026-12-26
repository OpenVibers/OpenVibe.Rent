'use strict';
/**
 * Views on every listing (the owner, 12-25: "add the views feature to everything else, like pastes and posts"), through
 * openvibe-shared ov-views.js and nothing of Rent's own:
 *   - every listing card (the home rail, /listings, Homes' "Posted by people on OpenVibe.Rent") names its listing with
 *     data-ov-view="rent:listing:<id>" and has one <span data-ov-view-count> in its meta line, after the time;
 *   - the listing's page says what it shows on <main> (data-ov-view-open), once, with its number by the posted time, and
 *     no script of Rent's own opens it;
 *   - the pinned openvibe-shared client, run on that page as served, sends the open itself (4.532.0: <main data-ov-view-open>);
 *   - a hidden, removed or expired listing (its owner or staff can still open it), and one whose 30 days ran out while
 *     the sweep has not marked it yet, carries neither, on the page and on a card;
 *   - a listing whose 30 days ran out is gone for everyone else at the deadline, as in search, even while the sweep has
 *     not marked it yet: the page, the API and a report answer 404.
 */
const assert = require('assert');
const vm = require('vm');
const { parseHTML } = require('linkedom');
const { boot, check, done } = require('./helpers/boot');
const { post, SAME } = require('./helpers/rent');

/**
 * Runs the ov-views.js this server serves (/shared, the pinned openvibe-shared) on a page's HTML, as a browser on
 * openvibe.rent would, with no real timer and no network: answers the events it posts to Media once the page is left.
 */
function viewsClientOn(pageHtml, clientJs) {
    const { document } = parseHTML(pageHtml);
    const posted = [];
    const listeners = {};
    const ctx = vm.createContext({
        document,
        location: { hostname: 'openvibe.rent' },
        navigator: {},
        sessionStorage: { getItem: () => null, setItem: () => {} },
        crypto: require('crypto').webcrypto,
        setTimeout: () => 0, clearTimeout: () => {},   // nothing runs later: only what the page does at once, then pagehide
        addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener: () => {},
        fetch: (url, init) => { posted.push({ url: String(url), init }); return new Promise(() => {}); },
    });
    vm.runInContext(clientJs, ctx);
    return {
        leave() {
            for (const fn of listeners.pagehide || []) fn({ type: 'pagehide', persisted: false });
            return posted.filter((p) => p.url === 'https://openvibe.media/api/v1/views' && p.init && p.init.method === 'POST')
                .flatMap((p) => JSON.parse(p.init.body).events.map((e) => ({ ...e, credentials: p.init.credentials, auth: (p.init.headers || {}).Authorization })));
        },
    };
}

const nominatimSlc = [{
    lat: '40.7596198', lon: '-111.8867975', display_name: 'Salt Lake City, Salt Lake County, Utah, 84111, United States',
    boundingbox: ['40.6996', '40.8533', '-112.1015', '-111.7393'],
    address: { city: 'Salt Lake City', county: 'Salt Lake County', state: 'Utah', 'ISO3166-2-lvl4': 'US-UT', postcode: '84111', country: 'United States', country_code: 'us' },
}];
const housingFetchImpl = async (url) => {
    const u = new URL(String(url));
    const body = u.pathname.endsWith('/search') ? nominatimSlc : { features: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const refOf = (id) => `rent:listing:${id}`;
const count = (s, re) => (s.match(re) || []).length;
const VIEW_MARKS = /data-ov-view(?:-count|-open)?=|data-ov-view-count>/;

(async () => {
    let clock = Date.now();
    const t = await boot({ housingFetchImpl, now: () => clock, env: { RENT_HOMES_URL: 'https://openvibe.homes' } });
    const homes = (path) => new Promise((resolve, reject) => {
        const u = new URL(t.base + path);
        require('http').get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: { Host: 'openvibe.homes' } }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        }).on('error', reject);
    });
    const kim = t.network.addUser('kim');
    const ada = t.network.addUser('ada', { role: 'admin' });
    const sale = { kind: 'house', period: 'once', currency: 'USD', country: 'US', city: 'Salt Lake City', region: 'UT', price: 450000, bedrooms: 3 };
    const make = async (over) => {
        const r = await post(t, kim, { ...sale, ...over });
        assert.strictEqual(r.status, 201, r.text);
        return r.json().id;
    };
    const open = await make({ title: 'Craftsman bungalow with a big yard' });
    const second = await make({ title: 'Corner condo by the library', kind: 'apartment' });
    const hidden = await make({ title: 'A house hidden by reports' });
    const removed = await make({ title: 'A house staff removed' });
    const lapsed = await make({ title: 'A house whose days are up' });
    const db = t.ctx.s.db;
    await db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [hidden]);
    await db.query("UPDATE rent_listings SET state = 'removed' WHERE id = $1", [removed]);
    // Its 30 days are up, and the sweep has not said so yet: the row still says active.
    await db.query('UPDATE rent_listings SET expires_at = $2 WHERE id = $1', [lapsed, new Date(clock - 1000).toISOString()]);

    try {
        await check('the home rail: every card names its listing and has one count place after the time', async () => {
            const r = await t.get('/');
            const rail = (/<section class="ovk-rail[^"]*" id="latest"[\s\S]*?<\/section>/.exec(r.text) || [''])[0];
            const cards = rail.split('<article ').slice(1);
            assert.strictEqual(cards.length, 2, 'the two public listings');
            for (const card of cards) {
                const id = /href="\/listings\/([^"]+)"/.exec(card)[1];
                assert.ok(card.startsWith(`data-ov-view="${refOf(id)}" class="ovk-card`), `the card names its own listing: ${card.slice(0, 80)}`);
                assert.match(card, /<p class="ovk-card-meta"><time [^>]*>[^<]*<\/time><span data-ov-view-count><\/span><\/p>/, 'the count stands after the time, in the meta line');
                assert.strictEqual(count(card, /data-ov-view-count/g), 1);
                assert.ok(!/data-ov-views=/.test(card), 'Rent does not know the number: no data-ov-views');
            }
            assert.ok(!/data-ov-view-open/.test(r.text), 'the home is not an item');
        });

        await check('/listings: every row is a card of its listing with one count place by its posted time', async () => {
            for (const as of [null, kim]) {
                const r = await t.get('/listings', as ? { as } : {});
                const rows = r.text.split('<li class="listing ').slice(1);
                assert.strictEqual(rows.length, 2, 'the two public listings');
                for (const row of rows) {
                    const id = /href="\/listings\/([^"]+)"/.exec(row)[1];
                    assert.match(row, new RegExp(`^kind-[a-z]+" data-ov-view="${refOf(id)}">`), 'the row names its own listing');
                    assert.match(row, /<span class="listing-age">posted <time [^>]*>[^<]*<\/time><span data-ov-view-count><\/span><\/span><\/span>/, 'the count after the posted time');
                    assert.strictEqual(count(row, /data-ov-view-count/g), 1);
                }
                assert.ok(!/data-ov-view-open/.test(r.text));
            }
        });

        await check('a public listing\'s page: <main> says what it shows, once, and the number stands by the posted time', async () => {
            for (const as of [null, kim, ada]) {
                const r = await t.get(`/listings/${open}`, as ? { as } : {});
                assert.strictEqual(r.status, 200);
                assert.ok(r.text.includes(`<main id="main" class="page" data-ov-view-open="${refOf(open)}">`), 'the page names its listing on <main>');
                assert.strictEqual(count(r.text, /data-ov-view-open=/g), 1, 'one open');
                assert.match(r.text, new RegExp(`posted <time [^>]*>[^<]*</time> · expires <time [^>]*>[^<]*</time><span class="listing-views-at"> · <span data-ov-view-count="${refOf(open)}"></span></span></p>`), 'the number at the end of the dates line');
                assert.ok(!/OpenVibeViews\.open/.test(r.text), 'no script of Rent\'s own opens it');
            }
        });

        await check('a direct visit to a public listing: the pinned openvibe-shared client sends its open, once, with no sign-in', async () => {
            const client = await t.get('/shared/ov-views.js');
            assert.strictEqual(client.status, 200, 'the pinned client is served');
            const r = await t.get(`/listings/${open}`);
            const events = viewsClientOn(r.text, client.text).leave();
            const opens = events.filter((e) => e.how === 'open');
            assert.ok(opens.length >= 1, `the page's open is sent: ${JSON.stringify(events)}`);
            assert.deepStrictEqual({ ...opens[0], session: undefined }, {
                ref: { service: 'rent', kind: 'listing', id: open, site: 'rent' }, how: 'open', seconds: 0,
                session: undefined, credentials: 'omit', auth: undefined,
            }, 'at once, for this listing only, no cookie and no token');
            assert.ok(events.every((e) => e.how === 'open' && e.ref.id === open), 'nothing but this listing\'s open');
            assert.strictEqual(opens.filter((e) => e.seconds === 0).length, 2, 'the open at once and the one on leaving; no second open');

            // A listing its owner opens after it was hidden sends nothing.
            const mine = await t.get(`/listings/${hidden}`, { as: kim });
            assert.deepStrictEqual(viewsClientOn(mine.text, client.text).leave(), [], 'a listing nobody else may see is not counted');
        });

        await check('Homes shows the same listing under the same ref, with its count place', async () => {
            const r = await homes('/search?q=Salt+Lake+City&kind=home');
            assert.strictEqual(r.status, 200);
            const at = r.text.indexOf('id="h-posted"');
            const section = r.text.slice(at, r.text.indexOf('</section>', at));
            const cards = section.split('<li class="homes-card"').slice(1);
            assert.strictEqual(cards.length, 2, 'the two public listings');
            for (const card of cards) {
                const id = /\/listings\/([^"]+)"/.exec(card)[1];
                assert.ok(card.startsWith(` data-ov-view="${refOf(id)}">`), 'one item, one ref on every site');
                assert.match(card, /Posted on OpenVibe\.Rent<span class="listing-views-at"> · <span data-ov-view-count><\/span><\/span><\/p>/);
            }
        });

        await check('hidden, removed and lapsed listings are not counted and say nothing, to their owner and to staff', async () => {
            for (const id of [hidden, removed, lapsed]) {
                for (const as of [kim, ada]) {
                    const r = await t.get(`/listings/${id}`, { as });
                    assert.strictEqual(r.status, 200, `${id} opens for ${as.username || 'them'}`);
                    assert.ok(!VIEW_MARKS.test(r.text), `${id}: no ref, no open and no count place`);
                }
            }
            for (const id of [hidden, removed, lapsed]) {
                assert.ok(!(await t.get('/')).text.includes(refOf(id)));
                assert.ok(!(await t.get('/listings', { as: kim })).text.includes(refOf(id)));
            }
        });

        await check('past its 30 days and not yet swept: gone for everyone but its owner and staff, as in search', async () => {
            const lee = t.network.addUser('lee');
            for (const as of [null, lee]) {
                const who = as ? 'a signed-in stranger' : 'a visitor';
                const pageR = await t.get(`/listings/${lapsed}`, as ? { as } : {});
                assert.strictEqual(pageR.status, 404, `${who}: the page`);
                assert.ok(!pageR.text.includes('A house whose days are up'), `${who}: not a word of it`);
                assert.strictEqual((await t.get(`/api/v1/listings/${lapsed}`, as ? { as } : {})).status, 404, `${who}: the API`);
            }
            const report = await t.get(`/api/v1/listings/${lapsed}/reports`, { as: lee, json: { reason: 'scam' }, headers: SAME });
            assert.strictEqual(report.status, 404, 'nor can it be reported');
            const reportForm = await t.get(`/listings/${lapsed}/reports`, { as: lee, form: { reason: 'scam' }, headers: SAME });
            assert.strictEqual(reportForm.status, 404, 'nor through the page');
            for (const as of [kim, ada]) {
                const api = await t.get(`/api/v1/listings/${lapsed}`, { as });
                assert.strictEqual(api.status, 200, 'its owner and staff still read it');
                const pageR = await t.get(`/listings/${lapsed}`, { as });
                assert.ok(/<meta name="robots" content="noindex/.test(pageR.text), 'and their page of it is not indexed');
                assert.ok(!/Report this listing<\/button>/.test(pageR.text), 'and offers no report it would refuse');
            }
            // A listing inside its days is still open to anyone.
            assert.strictEqual((await t.get(`/listings/${second}`)).status, 200);
            assert.strictEqual((await t.get(`/api/v1/listings/${second}`)).status, 200);
        });

        await check('when the clock passes a listing\'s 30 days, its page stops being counted at once', async () => {
            clock += 31 * 24 * 3600 * 1000;
            const r = await t.get(`/listings/${second}`, { as: kim });
            assert.strictEqual(r.status, 200, 'the row still says active, so it still opens');
            assert.ok(!VIEW_MARKS.test(r.text), 'but it is not counted');
            assert.strictEqual((await t.get(`/listings/${second}`)).status, 404, 'and nobody else opens it any more');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
