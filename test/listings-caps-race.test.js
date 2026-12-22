'use strict';
/**
 * The posting caps hold when one person's submissions arrive at the same moment: 5 new listings a day and 10 active
 * ones, through both doors that post (POST /api/v1/listings and the /post form), alone or mixed. Every request past
 * the cap gets the same refusal a lone one gets, another person is never held up by the first one's lock, and a
 * single ordinary submission is answered as before.
 *
 * The two counts the caps read are slowed a little, as on a busy database, so the requests surely overlap between
 * reading the counts and writing the row: without one lock per person around both, more than the cap get through.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, listing, post } = require('./helpers/rent');
const store = require('../server/listings/store');

const LONG_AGO = '2020-01-01T00:00:00.000Z';

(async () => {
    const t = await boot();
    for (const name of ['countActiveByOwner', 'countCreatedToday']) {
        const real = store[name];
        store[name] = async (...a) => { const n = await real(...a); await new Promise((r) => setTimeout(r, 20)); return n; };
    }
    const owner = (user) => `user:${user.subject}`;
    const count = (sql, user) => t.ctx.s.db.value(sql, [owner(user)]).then(Number);
    const active = (user) => count("SELECT count(*) FROM rent_listings WHERE owner = $1 AND state = 'active'", user);
    const total = (user) => count('SELECT count(*) FROM rent_listings WHERE owner = $1', user);
    /** Send every row this person posted back in time, so a new UTC day begins for them. */
    const newDay = (user) => t.ctx.s.db.query('UPDATE rent_listings SET created_at = $2 WHERE owner = $1', [owner(user), LONG_AGO]);

    const viaApi = (user, i) => post(t, user, { title: `Race listing ${i} by the API` });
    const viaForm = (user, i) => {
        const f = listing({ title: `Race listing ${i} by the form` });
        return t.get('/post', { as: user, headers: SAME, form: { ...f, price: String(f.price), bedrooms: String(f.bedrooms) } });
    };
    const posted = (r) => r.status === 201 || r.status === 303;
    /** n submissions at once, alternating the API and the form when `doors` is 'both'. */
    const burst = (user, n, doors) => Promise.all(Array.from({ length: n }, (_, i) => {
        const api = doors === 'api' || (doors === 'both' && i % 2 === 0);
        return (api ? viaApi : viaForm)(user, i);
    }));
    const refusals = (rs) => rs.filter((r) => !posted(r));

    await check('one ordinary submission through each door is posted as before', async () => {
        const one = t.network.addUser('one');
        const api = await viaApi(one, 1);
        assert.strictEqual(api.status, 201, api.text.slice(0, 200));
        assert.match(api.headers.get('location'), /^\/api\/v1\/listings\/rnt_/);
        const form = await viaForm(one, 2);
        assert.strictEqual(form.status, 303, form.text.slice(0, 200));
        assert.match(form.headers.get('location'), /^\/listings\/rnt_/);
        assert.strictEqual(await total(one), 2);
    });

    for (const doors of ['api', 'form', 'both']) {
        await check(`daily cap (${doors}): 8 at once from a fresh person post exactly 5`, async () => {
            const who = t.network.addUser(`day-${doors}`);
            const rs = await burst(who, 8, doors);
            assert.strictEqual(rs.filter(posted).length, 5, rs.map((r) => r.status).join(','));
            assert.strictEqual(await total(who), 5, 'five rows, not more');
            for (const r of refusals(rs)) {
                assert.strictEqual(r.status, 429, r.text.slice(0, 200));
                if (r.headers.get('content-type').includes('json')) assert.strictEqual(r.json().code, 'listing.limit_daily');
                assert.match(r.text, /posted 5 listings today/);
            }
        });

        await check(`active cap (${doors}): with 8 active, 5 at once post exactly 2`, async () => {
            const who = t.network.addUser(`active-${doors}`);
            for (let i = 0; i < 8; i++) {
                if (i === 5) await newDay(who);
                assert.strictEqual((await viaApi(who, `seed ${i}`)).status, 201);
            }
            await newDay(who);
            assert.strictEqual(await active(who), 8);
            const rs = await burst(who, 5, doors);
            assert.strictEqual(rs.filter(posted).length, 2, rs.map((r) => r.status).join(','));
            assert.strictEqual(await active(who), 10, 'ten active, not more');
            for (const r of refusals(rs)) {
                assert.strictEqual(r.status, 429, r.text.slice(0, 200));
                if (r.headers.get('content-type').includes('json')) assert.strictEqual(r.json().code, 'listing.limit_active');
                assert.match(r.text, /already have 10 active listings/);
            }
        });
    }

    await check('two people posting at once each get their own 5', async () => {
        const a = t.network.addUser('pair-a');
        const b = t.network.addUser('pair-b');
        const [ra, rb] = await Promise.all([burst(a, 6, 'both'), burst(b, 6, 'both')]);
        assert.strictEqual(ra.filter(posted).length, 5);
        assert.strictEqual(rb.filter(posted).length, 5);
        assert.strictEqual(await total(a), 5);
        assert.strictEqual(await total(b), 5);
    });

    done();
})();
