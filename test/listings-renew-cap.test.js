'use strict';
/**
 * Renewing an expired listing makes it active again, so it counts against the 10-active cap under the same
 * per-person lock as posting: through POST /api/v1/listings/:id/renew and the form's POST /listings/:id/renew,
 * alone, at once, and mixed with new posts. An ordinary renewal (room to spare, or a listing that is already active)
 * works as before.
 *
 * The active count is slowed a little, as on a busy database, so renewals that arrive together surely overlap
 * between reading the count and writing the row.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, listing, post } = require('./helpers/rent');
const store = require('../server/listings/store');

const LONG_AGO = '2020-01-01T00:00:00.000Z';

(async () => {
    const t = await boot();
    const real = store.countActiveByOwner;
    store.countActiveByOwner = async (...a) => { const n = await real(...a); await new Promise((r) => setTimeout(r, 20)); return n; };

    const owner = (user) => `user:${user.subject}`;
    const active = (user) => t.ctx.s.db.value("SELECT count(*) FROM rent_listings WHERE owner = $1 AND state = 'active'", [owner(user)]).then(Number);
    const stateOf = (id) => t.ctx.s.db.value('SELECT state FROM rent_listings WHERE id = $1', [id]);
    const newDay = (user) => t.ctx.s.db.query('UPDATE rent_listings SET created_at = $2 WHERE owner = $1', [owner(user), LONG_AGO]);

    /** A person with `on` active listings and `off` expired ones; returns the expired ids. */
    async function seed(user, on, off) {
        const gone = [];
        for (let i = 0; i < on + off; i++) {
            if (i && i % 5 === 0) await newDay(user);
            const r = await post(t, user, { title: `Seeded listing ${String.fromCharCode(65 + i)}` });
            assert.strictEqual(r.status, 201, r.text.slice(0, 200));
            if (i < off) {
                gone.push(r.json().id);
                await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired', expires_at = $2 WHERE id = $1", [r.json().id, LONG_AGO]);
            }
        }
        await newDay(user);
        return gone;
    }

    const viaApi = (user, id) => t.get(`/api/v1/listings/${id}/renew`, { method: 'POST', as: user, json: {}, headers: SAME });
    const viaForm = (user, id) => t.get(`/listings/${id}/renew`, { method: 'POST', as: user, headers: SAME, form: {} });
    const renewed = (r) => r.status === 200 || r.status === 303;

    await check('an ordinary renewal through each door brings an expired listing back', async () => {
        const who = t.network.addUser('renew-one');
        const [a, b] = await seed(who, 1, 2);
        const api = await viaApi(who, a);
        assert.strictEqual(api.status, 200, api.text.slice(0, 200));
        assert.strictEqual(api.json().state, 'active');
        const form = await viaForm(who, b);
        assert.strictEqual(form.status, 303, form.text.slice(0, 200));
        assert.strictEqual(form.headers.get('location'), `/listings/${b}`);
        assert.strictEqual(await stateOf(b), 'active');
        assert.strictEqual(await active(who), 3);
    });

    await check('at 10 active, renewing an expired one is refused through each door, and an active one still renews', async () => {
        const who = t.network.addUser('renew-full');
        const [a] = await seed(who, 10, 1);
        const api = await viaApi(who, a);
        assert.strictEqual(api.status, 429, api.text.slice(0, 200));
        assert.strictEqual(api.json().code, 'listing.limit_active');
        assert.match(api.json().detail, /already have 10 active listings/);
        const form = await viaForm(who, a);
        assert.strictEqual(form.status, 429, form.text.slice(0, 200));
        assert.match(form.text, /Not renewed/);
        assert.match(form.text, /already have 10 active listings/);
        assert.strictEqual(await stateOf(a), 'expired');
        assert.strictEqual(await active(who), 10);

        const live = await t.ctx.s.db.value("SELECT id FROM rent_listings WHERE owner = $1 AND state = 'active' LIMIT 1", [owner(who)]);
        const again = await viaApi(who, live);
        assert.strictEqual(again.status, 200, again.text.slice(0, 200));
        assert.strictEqual(again.json().state, 'active');
    });

    for (const doors of ['api', 'form', 'both']) {
        await check(`renewals at once (${doors}): with 8 active, 4 expired renewed together bring back exactly 2`, async () => {
            const who = t.network.addUser(`renew-race-${doors}`);
            const gone = await seed(who, 8, 4);
            const rs = await Promise.all(gone.map((id, i) => {
                const api = doors === 'api' || (doors === 'both' && i % 2 === 0);
                return (api ? viaApi : viaForm)(who, id);
            }));
            assert.strictEqual(rs.filter(renewed).length, 2, rs.map((r) => r.status).join(','));
            assert.strictEqual(await active(who), 10, 'ten active, not more');
            for (const r of rs.filter((x) => !renewed(x))) {
                assert.strictEqual(r.status, 429, r.text.slice(0, 200));
                if (r.headers.get('content-type').includes('json')) assert.strictEqual(r.json().code, 'listing.limit_active');
                assert.match(r.text, /already have 10 active listings/);
            }
        });
    }

    await check('renewals and new posts at once share the cap: with 8 active, 2 renewals and 2 posts leave exactly 10', async () => {
        const who = t.network.addUser('renew-mixed');
        const gone = await seed(who, 8, 2);
        const f = listing({ title: 'A new post among renewals' });
        const rs = await Promise.all([
            viaApi(who, gone[0]),
            post(t, who, { title: 'Another new post among renewals' }),
            viaForm(who, gone[1]),
            t.get('/post', { as: who, headers: SAME, form: { ...f, price: String(f.price), bedrooms: String(f.bedrooms) } }),
        ]);
        assert.strictEqual(rs.filter((r) => [200, 201, 303].includes(r.status)).length, 2, rs.map((r) => r.status).join(','));
        assert.strictEqual(await active(who), 10, 'ten active, not more');
    });

    await check('a listing staff removed still cannot be renewed', async () => {
        const who = t.network.addUser('renew-removed');
        const [a] = await seed(who, 0, 1);
        await t.ctx.s.db.query("UPDATE rent_listings SET state = 'removed' WHERE id = $1", [a]);
        const api = await viaApi(who, a);
        assert.strictEqual(api.status, 409, api.text.slice(0, 200));
        assert.strictEqual(api.json().code, 'listing.removed');
        assert.strictEqual((await viaForm(who, a)).status, 303);
        assert.strictEqual(await stateOf(a), 'removed');
    });

    done();
})();
