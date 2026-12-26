'use strict';
/**
 * Sharing a board (server/board/board.js, /board/share, /board/shared/:token): off unless RENT_BOARD_SHARING; only the
 * owner makes or stops the link, from this site and from a page made for the account signed in now (not one opened
 * before the browser switched accounts); two clicks at once make one link; the shared page is read only, without
 * notes, forms, referrer, cache or index; a stopped link answers 404 at once and sharing again makes a new one.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME } = require('./helpers/rent');
const board = require('../server/board/board');

const CL = 'https://saltlakecity.craigslist.org/apa/d/salt-lake-city-sunny-2br/7790000001.html';
const ZL = 'https://www.zillow.com/homedetails/123-Main-St-Salt-Lake-City-UT-84111/1_zpid/';
const NOTE = 'Landlord said 1300 if we sign this week';

const keep = (t, as, json) => t.get('/api/v1/board', { as, json, headers: SAME });
const linkOf = (text) => {
    const m = /\/board\/shared\/([A-Za-z0-9_-]{32})"/.exec(text);
    return m ? `/board/shared/${m[1]}` : null;
};

(async () => {
    await check('switched off (the default): no share section, no link can be made, a link-shaped path is 404', async () => {
        const t = await boot();
        try {
            const kim = t.network.addUser('kim');
            await keep(t, kim, { url: CL, title: 'Sunny 2BR' });
            const page = await t.get('/board', { as: kim });
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('Share your board'));
            await t.get('/board/share', { as: kim, method: 'POST', form: { go: '1' }, headers: SAME });
            assert.strictEqual(await board.shareOf(t.ctx.s, `user:${kim.subject}`), null, 'nothing was made');
            assert.strictEqual((await t.get(`/board/shared/${'a'.repeat(32)}`)).status, 404);
        } finally { await t.close(); }
    });

    const t = await boot({ env: { RENT_BOARD_SHARING: '1' } });
    try {
        const kim = t.network.addUser('kim');
        const lee = t.network.addUser('lee');
        const kimSubject = `user:${kim.subject}`;
        const leeSubject = `user:${lee.subject}`;
        await keep(t, kim, { url: CL, title: 'Sunny 2BR', price: 1450, period: 'month', place: 'Downtown', notes: NOTE });
        const zl = (await keep(t, kim, { url: ZL, title: 'House with a yard' })).json();
        await t.get(`/api/v1/board/${zl.id}`, { as: kim, method: 'PATCH', json: { status: 'viewing' }, headers: SAME });
        await keep(t, lee, { url: 'https://example.com/lee-only', title: 'Lee\'s own find' });

        let first;
        await check('the owner makes one link, from this site only; two clicks at once give one link', async () => {
            const before = await t.get('/board', { as: kim });
            assert.ok(before.text.includes('Make a share link') && before.text.includes('action="/board/share"'));
            assert.strictEqual(linkOf(before.text), null, 'no link before the owner asks');

            assert.strictEqual((await t.get('/board/share', { method: 'POST', form: { board: kimSubject }, headers: SAME })).status, 401);
            assert.strictEqual((await t.get('/board/share', { as: kim, method: 'POST', form: { board: kimSubject }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
            assert.strictEqual(await board.shareOf(t.ctx.s, kimSubject), null, 'a cross-site form made nothing');

            const both = await Promise.all([1, 2].map(() => t.get('/board/share', { as: kim, method: 'POST', form: { board: kimSubject }, headers: SAME })));
            assert.deepStrictEqual(both.map((r) => r.status), [303, 303]);
            assert.strictEqual(Number(await t.ctx.s.db.value('SELECT count(*)::int FROM rent_board_shares WHERE subject = $1', [kimSubject])), 1);

            const after = await t.get('/board', { as: kim });
            first = linkOf(after.text);
            assert.ok(first, 'the owner sees the link');
            assert.ok(after.text.includes(`value="https://openvibe.rent${first}"`));
            assert.ok(after.text.includes('action="/board/share/stop"'));
            await t.get('/board/share', { as: kim, method: 'POST', form: { board: kimSubject }, headers: SAME });
            assert.strictEqual(linkOf((await t.get('/board', { as: kim })).text), first, 'asking again keeps the same link');
            assert.ok(!(await t.get('/board', { as: lee })).text.includes(first), 'nobody else sees it');
        });

        await check('a page made for one account, pressed after the browser switched to another, shares and stops nothing', async () => {
            const asLee = await t.get('/board/share', { as: lee, method: 'POST', form: { board: kimSubject }, headers: SAME });
            assert.strictEqual(asLee.status, 409);
            assert.ok(asLee.text.includes('signed in as someone else'));
            assert.strictEqual(await board.shareOf(t.ctx.s, leeSubject), null, 'kim\'s form did not share lee\'s board');
            assert.strictEqual((await t.get('/board/share', { as: lee, method: 'POST', form: {}, headers: SAME })).status, 409, 'a form without its account');
            assert.strictEqual(await board.shareOf(t.ctx.s, leeSubject), null);

            assert.strictEqual((await t.get('/board/share', { as: lee, method: 'POST', form: { board: leeSubject }, headers: SAME })).status, 303);
            const leeLink = linkOf((await t.get('/board', { as: lee })).text);
            assert.ok(leeLink);
            assert.strictEqual((await t.get('/board/share/stop', { as: lee, method: 'POST', form: { board: kimSubject }, headers: SAME })).status, 409);
            assert.strictEqual((await t.get(leeLink)).status, 200, 'kim\'s stop button did not stop lee\'s link');
            assert.strictEqual((await t.get(first)).status, 200, 'nor kim\'s');
            assert.strictEqual((await t.get('/board/share/stop', { as: lee, method: 'POST', form: { board: leeSubject }, headers: SAME })).status, 303);
            assert.strictEqual((await t.get(leeLink)).status, 404);
            assert.ok((await t.get('/board', { as: kim })).text.includes(`name="board" value="${kimSubject}"`), 'the form names its account');
        });

        await check('the shared page: the listings read only, no notes, no forms, no referrer, not cached or indexed', async () => {
            const r = await t.get(first);
            assert.strictEqual(r.status, 200, r.text.slice(0, 300));
            assert.ok(r.text.includes('Sunny 2BR') && r.text.includes('House with a yard'));
            assert.ok(r.text.includes('Viewing booked'), 'how far the owner got');
            assert.ok(r.text.includes(`href="${CL}" target="_blank" rel="noopener noreferrer nofollow ugc"`));
            assert.ok(!r.text.includes(NOTE) && !r.text.includes('1300'), 'the notes stay private');
            assert.ok(!r.text.includes('Lee&#39;s own find') && !r.text.includes('lee-only'), 'only the shared board');
            assert.ok(!/action="\/board/.test(r.text), 'nothing to change');
            assert.ok(r.text.includes('<meta name="referrer" content="no-referrer">'));
            assert.ok(r.text.includes('noindex'));
            assert.strictEqual(r.headers.get('cache-control'), 'no-store');
            assert.strictEqual(r.headers.get('x-robots-tag'), 'noindex, nofollow');
            assert.strictEqual((await t.get(first, { as: lee })).status, 200, 'anyone with the link');
            assert.strictEqual((await t.get('/board/shared/not-a-token')).status, 404);
            assert.strictEqual((await t.get(`/board/shared/${'A'.repeat(32)}`)).status, 404);
        });

        await check('it shows the board as it is now, and stopping turns the link off at once; sharing again is a new link', async () => {
            await keep(t, kim, { url: 'https://www.apartments.com/x/abc/', title: 'Kept after sharing' });
            assert.ok((await t.get(first)).text.includes('Kept after sharing'));

            await t.get('/board/share/stop', { as: lee, method: 'POST', form: { board: leeSubject }, headers: SAME });
            assert.strictEqual((await t.get(first)).status, 200, 'someone else cannot stop it');
            assert.strictEqual((await t.get('/board/share/stop', { as: kim, method: 'POST', form: { board: kimSubject }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
            assert.strictEqual((await t.get(first)).status, 200);

            assert.strictEqual((await t.get('/board/share/stop', { as: kim, method: 'POST', form: { board: kimSubject }, headers: SAME })).status, 303);
            const gone = await t.get(first);
            assert.strictEqual(gone.status, 404);
            assert.ok(gone.text.includes('This link does not work') && !gone.text.includes('Sunny 2BR'));
            assert.strictEqual(gone.headers.get('cache-control'), 'no-store');
            const page = await t.get('/board', { as: kim });
            assert.ok(page.text.includes('Make a share link') && linkOf(page.text) === null);

            await t.get('/board/share', { as: kim, method: 'POST', form: { board: kimSubject }, headers: SAME });
            const second = linkOf((await t.get('/board', { as: kim })).text);
            assert.ok(second && second !== first, 'a new link');
            assert.strictEqual((await t.get(first)).status, 404, 'the old one stays off');
            assert.strictEqual((await t.get(second)).status, 200);
        });

        await check('an empty board that is not shared offers no link', async () => {
            const nia = t.network.addUser('nia');
            assert.ok(!(await t.get('/board', { as: nia })).text.includes('Share your board'));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
