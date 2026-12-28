'use strict';
/**
 * The security walk (roadmap WS-R task 5), through the shared walker (openvibe-sdk/testing crawlRoutes): every route
 * x method of the booted app is asked as four people, with real ids and nonsense ones, and no answer may carry what
 * that person must never see. Planted here: the service's OAuth client secret (a sentinel, for everyone); the
 * developer's board, saved search and session (for everyone else); a listing's contact link (for a stranger); a
 * report's note and reporter (for everyone but staff); the report count of a listing (for everyone but its owner
 * and staff, as on the pages); the developer's board share link (for everyone else); and the notes on another person's
 * shared board (for everyone but its owner: the shared page never shows notes). Sharing is switched on here, so the
 * shared page is walked with a real link and nonsense ones. The /auth routes sit behind the Rent/Homes host switch, which the walker cannot list,
 * so they are asked by name with a few unknown paths. The database and the log lines carry no sentinel either.
 *
 *   node test/security-secrets.test.js
 */
const assert = require('assert');
const { crawlRoutes } = require('openvibe-sdk/testing');
const appModule = require('../server/app');
let app = null;
const realCreate = appModule.createApp;
appModule.createApp = async (...a) => { const built = await realCreate(...a); app = built.app; return built; };
const { boot, check, done } = require('./helpers/boot');
const { SAME, listing } = require('./helpers/rent');
const board = require('../server/board/board');

const OAUTH = 'sentinel-not-a-secret-oauth-client';
const CONTACT = 'https://example.com/rooms/planted-contact-7c1e';
const BOARD_URL = 'https://example.org/planted-board-3f9a';
const BOARD_NOTES = 'planted-board-notes-51b2';
const SAVED_Q = 'planted-saved-q-8d4e';
const REPORT_NOTE = 'planted-report-note-2c7d';
const REPORT_COUNT = '"report_count"';
const SHARED_NOTES = 'planted-shared-notes-9e3a';
const NONSENSE = ['nope', '\'"<x>'];
// The walk asks /api/v1/everywhere and /api/v1/housing with q=x, and both geocode: a stand-in answers for Nominatim
// and HUD, so the walk never reaches the real hosts (a CI runner they refuse would read as a 502 from this site).
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
const upstreamAsked = [];
const housingFetchImpl = async (url) => {
    const u = new URL(String(url));
    upstreamAsked.push(u.host);
    if (u.pathname.endsWith('/search')) {
        return json([{
            lat: '30.2711286', lon: '-97.7436995', display_name: 'Austin, Travis County, Texas, United States', boundingbox: ['30.0986', '30.5168', '-97.9384', '-97.5614'],
            address: { city: 'Austin', county: 'Travis County', state: 'Texas', 'ISO3166-2-lvl4': 'US-TX', postcode: '78701', country: 'United States', country_code: 'us' },
        }]);
    }
    return json({ features: [] });
};

(async () => {
    const t = await boot({ housingFetchImpl, env: { OV_OAUTH_CLIENT_SECRET: OAUTH, RENT_BOARD_SHARING: '1' } });
    const [dev, other, reporter] = ['dev', 'other', 'reporter'].map((name) => t.network.addUser(name));
    const staff = t.network.addUser('root', { role: 'admin' });
    const devToken = t.network.userToken(dev);

    // Real rows of the developer's, and one report of somebody else's on the listing.
    const L = (await t.get('/api/v1/listings', { as: dev, json: listing({ contact_url: CONTACT }), headers: SAME })).json().id;
    const B = (await t.get('/api/v1/board', { as: dev, json: { url: BOARD_URL, title: 'Kept', notes: BOARD_NOTES }, headers: SAME })).json().id;
    const S = (await t.get('/api/v1/saved-searches', { as: dev, json: { q: SAVED_Q, city: 'Lisbon' }, headers: SAME })).json().id;
    const R = (await t.get(`/api/v1/listings/${L}/reports`, { as: reporter, json: { reason: 'scam', note: REPORT_NOTE }, headers: SAME })).json().report;
    // Both boards are shared: the developer's link is theirs alone; the other person's is the real link the walk opens.
    await t.get('/api/v1/board', { as: other, json: { url: 'https://example.org/other-find', title: 'Theirs', notes: SHARED_NOTES }, headers: SAME });
    const DEV_SHARE = (await board.startSharing(t.ctx.s, `user:${dev.subject}`)).token;
    const OTHER_SHARE = (await board.startSharing(t.ctx.s, `user:${other.subject}`)).token;

    const devOnly = { board_url: BOARD_URL, board_notes: BOARD_NOTES, saved_query: SAVED_Q, dev_session: devToken, dev_share: DEV_SHARE };
    const reportOnly = { report_note: REPORT_NOTE, reporter: R.reporter.id };
    const SECRETS = {
        OV_OAUTH_CLIENT_SECRET: OAUTH,
        anonymous: { ...devOnly, ...reportOnly, contact_url: CONTACT, report_count: REPORT_COUNT, shared_notes: SHARED_NOTES },
        dev: { ...reportOnly, shared_notes: SHARED_NOTES },
        other: { ...devOnly, ...reportOnly, report_count: REPORT_COUNT },
        staff: { ...devOnly, shared_notes: SHARED_NOTES },
    };
    const IDENTITIES = {
        anonymous: null,
        dev: { cookie: `rent_at=${devToken}` },
        other: { cookie: t.signIn(other) },
        staff: { cookie: t.signIn(staff) },
    };
    const params = (name, route) => {
        if (name === 'state') return ['tx', ...NONSENSE];
        if (name === 'city') return ['austin', ...NONSENSE];
        if (name === 'token') return [OTHER_SHARE, 'a'.repeat(32), ...NONSENSE];
        if (name === 'id') return [/\/board\//.test(route.path) ? B : /\/saved/.test(route.path) ? S : L, ...NONSENSE];
        return undefined;
    };
    const walk = (writes) => crawlRoutes(app, {
        identities: IDENTITIES,
        secrets: SECRETS,
        fixtures: { params, query: 'q=x&code=forged&state=forged&next=%2F' },
        // Writes look like the browser's own (the site's origin), and a report is well-formed, so the answer to the
        // person reporting is really read.
        writes: writes && { origin: t.config.baseUrl, body: (route) => (/\/reports$/.test(route.path) ? { reason: 'scam', note: 'walk' } : {}) },
    });
    const findings = (report) => report.cells.filter((c) => c.leaks.length || (c.status >= 500 && c.route !== '/api/ready'))
        .map((c) => `${c.identity} ${c.method} ${c.path} → ${c.status} ${c.leaks.join(',')}`);

    // What the people allowed to see the planted values read, before the walk's writes delete the rows.
    const shown = {
        owner: (await t.get(`/api/v1/listings/${L}`, { as: dev })).text,
        mine: (await t.get('/api/v1/board', { as: dev })).text + (await t.get('/api/v1/saved-searches', { as: dev })).text,
        devBoard: (await t.get('/board', { as: dev })).text,
        otherBoard: (await t.get('/api/v1/board', { as: other })).text,
        queue: (await t.get('/api/v1/staff/reports?state=all', { as: staff })).text,
    };
    // Reads first, on the real rows; then every write too (the developer's deletes come last).
    const reads = await walk(false);
    const all = await walk(true);

    await check('the walk is wired to this site: its routes, four real people, real ids and secrets a route really shows', async () => {
        const has = (method, path) => reads.routes.some((r) => r.method === method && r.path === path);
        assert.ok(has('GET', '/api/v1/listings/:id') && has('GET', '/listings/:id') && has('GET', '/in/:state/:city'), 'API and page routes are walked');
        assert.ok(all.routes.some((r) => r.method === 'POST' && r.path === '/api/v1/listings/:id/reports'), 'the write routes too');
        const cell = (who, path) => reads.cells.find((c) => c.identity === who && c.path === `${path}?q=x&code=forged&state=forged&next=%2F`);
        assert.strictEqual(cell('anonymous', `/api/v1/listings/${L}`).status, 200, 'a real listing id');
        assert.strictEqual(cell('anonymous', '/api/v1/board').status, 401, 'anonymous is nobody');
        assert.strictEqual(cell('dev', '/api/v1/board').status, 200, 'dev is signed in');
        assert.strictEqual(cell('other', '/api/v1/staff/reports').status, 403, 'other is not staff');
        assert.strictEqual(cell('staff', '/api/v1/staff/reports').status, 200, 'staff is');
        assert.ok(reads.routes.some((r) => r.method === 'GET' && r.path === '/board/shared/:token'), 'the shared board page is walked');
        assert.strictEqual(cell('anonymous', `/board/shared/${OTHER_SHARE}`).status, 200, 'a real share link opens the board');
        assert.strictEqual(cell('anonymous', `/board/shared/${'a'.repeat(32)}`).status, 404, 'an unknown one does not');
        // The geocoding routes are really answered, through the stand-in Nominatim and never the real one.
        assert.strictEqual(cell('anonymous', '/api/v1/everywhere').status, 200, 'search everywhere geocodes the place');
        assert.ok(upstreamAsked.length > 0, 'the walk geocoded through the stand-in');
        // Each planted secret is one a route really answers to the person allowed to see it.
        assert.ok(shown.owner.includes(CONTACT) && shown.owner.includes(REPORT_COUNT), 'the owner reads the contact link and the count');
        assert.ok([BOARD_URL, BOARD_NOTES, SAVED_Q].every((v) => shown.mine.includes(v)), 'dev reads their board and searches');
        assert.ok(shown.devBoard.includes(`/board/shared/${DEV_SHARE}`), 'dev reads their own share link');
        assert.ok(shown.otherBoard.includes(SHARED_NOTES), 'the other person reads the notes on their own board');
        assert.ok(shown.queue.includes(REPORT_NOTE) && shown.queue.includes(R.reporter.id), 'staff read the note and the reporter');
    });

    await check('every route x method, as four people, with real and nonsense ids: every cell asked, nothing leaks', async () => {
        for (const report of [reads, all]) {
            report.assert();
            assert.deepStrictEqual(findings(report), [], 'a secret in an answer, or a server error');
            assert.deepStrictEqual(report.leaked, []);
        }
        process.stdout.write(`  ${reads.cells.length} reads, ${all.cells.length} reads and writes, as ${all.identities.length} people\n`);
    });

    await check('the /auth routes and unknown paths, as four people: nothing leaks', async () => {
        const paths = ['/auth/login?next=%2F', '/auth/callback?code=forged&state=forged', '/auth/logout', '/auth/me', '/auth/navbar-token', '/api/nope', '/nope', '/.env', '/api/%'];
        const found = [];
        for (const [who, as] of Object.entries({ anonymous: null, dev, other, staff })) {
            const secrets = Object.entries({ OAUTH, ...(typeof SECRETS[who] === 'object' ? SECRETS[who] : {}) });
            for (const p of paths) {
                for (const method of ['GET', 'POST']) {
                    const r = await t.get(p, { method, ...(as ? { as } : {}), headers: { origin: t.config.baseUrl, ...SAME } });
                    const text = r.text + [...r.headers.entries()].join('\n');
                    for (const [name, value] of secrets) if (text.includes(value)) found.push(`${who} ${method} ${p} carries ${name}`);
                    if (r.status >= 500) found.push(`${who} ${method} ${p} → ${r.status}`);
                }
            }
        }
        assert.deepStrictEqual(found, []);
    });

    await check('the database and the captured log lines carry no sentinel', async () => {
        assert.ok(!(await t.dbDump() + t.logs()).includes(OAUTH), 'the OAuth client secret in the database or the logs');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
