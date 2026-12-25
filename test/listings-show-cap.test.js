'use strict';
/**
 * Showing a hidden listing again makes it active, so it counts against the 10-active cap under the same per-person
 * lock as posting and renewing: through PATCH /api/v1/listings/:id {state:'active'} and the form's
 * POST /listings/:id/visibility. Hiding one to make room, posting a tenth, then showing the hidden one must not leave
 * eleven active. Renewal answers only to the owner.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, post } = require('./helpers/rent');
const { signJwt } = require('./helpers/mocks');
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

    /** Post `n` listings for a person (a new day every five), answering their ids. */
    async function seed(user, n) {
        const ids = [];
        for (let i = 0; i < n; i++) {
            if (i && i % 5 === 0) await newDay(user);
            const r = await post(t, user, { title: `Seeded listing ${String.fromCharCode(65 + i)}` });
            assert.strictEqual(r.status, 201, r.text.slice(0, 200));
            ids.push(r.json().id);
        }
        await newDay(user);
        return ids;
    }

    const hideApi = (user, id) => t.get(`/api/v1/listings/${id}`, { method: 'PATCH', as: user, json: { state: 'hidden' }, headers: SAME });
    const showApi = (user, id) => t.get(`/api/v1/listings/${id}`, { method: 'PATCH', as: user, json: { state: 'active' }, headers: SAME });
    const showForm = (user, id) => t.get(`/listings/${id}/visibility`, { method: 'POST', as: user, headers: SAME, form: { state: 'active' } });

    await check('hide one at 10, post a tenth, show the hidden one: refused through each door, ten stay active', async () => {
        const who = t.network.addUser('show-full');
        const ids = await seed(who, 10);
        assert.strictEqual((await hideApi(who, ids[0])).status, 200);
        const tenth = await post(t, who, { title: 'The tenth again after hiding one' });
        assert.strictEqual(tenth.status, 201, tenth.text.slice(0, 200));
        assert.strictEqual(await active(who), 10);

        const api = await showApi(who, ids[0]);
        assert.strictEqual(api.status, 429, api.text.slice(0, 200));
        assert.strictEqual(api.json().code, 'listing.limit_active');
        assert.match(api.json().detail, /already have 10 active listings/);
        const form = await showForm(who, ids[0]);
        assert.strictEqual(form.status, 429, form.text.slice(0, 200));
        assert.match(form.text, /Not shown/);
        assert.match(form.text, /already have 10 active listings/);
        assert.strictEqual(await stateOf(ids[0]), 'hidden');
        assert.strictEqual(await active(who), 10);

        // Editing the words of the hidden one (no state) still works, and leaves it hidden.
        const edit = await t.get(`/api/v1/listings/${ids[0]}`, { method: 'PATCH', as: who, json: { title: 'New words for the hidden one' }, headers: SAME });
        assert.strictEqual(edit.status, 200, edit.text.slice(0, 200));
        assert.strictEqual(edit.json().state, 'hidden');
        // An active one sent state active again is no change, not a refusal.
        const same = await showApi(who, ids[1]);
        assert.strictEqual(same.status, 200, same.text.slice(0, 200));
    });

    await check('with room, showing a hidden listing again works through each door', async () => {
        const who = t.network.addUser('show-room');
        const ids = await seed(who, 3);
        await hideApi(who, ids[0]);
        await hideApi(who, ids[1]);
        const api = await showApi(who, ids[0]);
        assert.strictEqual(api.status, 200, api.text.slice(0, 200));
        assert.strictEqual(api.json().state, 'active');
        const form = await showForm(who, ids[1]);
        assert.strictEqual(form.status, 303, form.text.slice(0, 200));
        assert.strictEqual(await stateOf(ids[1]), 'active');
    });

    await check('shows and posts at once: with 8 active and 4 hidden, 4 shows and 2 posts leave exactly 10', async () => {
        const who = t.network.addUser('show-race');
        const ids = await seed(who, 10);
        for (const id of ids.slice(0, 4)) assert.strictEqual((await hideApi(who, id)).status, 200);
        ids.push(...await seed(who, 2));
        assert.strictEqual(await active(who), 8);
        const rs = await Promise.all([
            showApi(who, ids[0]), showForm(who, ids[1]),
            post(t, who, { title: 'A new post among shows one' }),
            showApi(who, ids[2]), showForm(who, ids[3]),
            post(t, who, { title: 'A new post among shows two' }),
        ]);
        assert.strictEqual(rs.filter((r) => [200, 201, 303].includes(r.status)).length, 2, rs.map((r) => r.status).join(','));
        assert.strictEqual(await active(who), 10, 'ten active, not more');
    });

    await check('only the owner renews: another person, a signed-out caller, an app token and a cross-site form are refused', async () => {
        const who = t.network.addUser('renew-owner');
        const other = t.network.addUser('renew-other');
        const [id] = await seed(who, 1);
        await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired', expires_at = $2 WHERE id = $1", [id, LONG_AGO]);
        const byOther = await t.get(`/api/v1/listings/${id}/renew`, { method: 'POST', as: other, json: {}, headers: SAME });
        assert.ok([403, 404].includes(byOther.status), byOther.text.slice(0, 200));
        assert.strictEqual((await t.get(`/listings/${id}/renew`, { method: 'POST', as: other, headers: SAME, form: {} })).status, 403);
        assert.strictEqual(await stateOf(id), 'expired');
        const anon = await t.get(`/api/v1/listings/${id}/renew`, { method: 'POST', json: {}, headers: SAME });
        assert.strictEqual(anon.status, 401, anon.text.slice(0, 200));
        const anonForm = await t.get(`/listings/${id}/renew`, { method: 'POST', headers: SAME, form: {} });
        assert.ok([302, 303, 401].includes(anonForm.status), String(anonForm.status));
        const now = Math.floor(Date.now() / 1000);
        const app = signJwt({
            iss: t.network.url, sub: 'app:app_01JABCDEFGHJKMNPQRSTVWXYZ0', actor_type: 'app', aud: ['openvibe.rent'],
            cap: ['rent.listing.renew'], project_id: 'prj_01JABCDEFGHJKMNPQRSTVWXYZ0', env: 'production',
            iat: now, exp: now + 300, jti: 'tok_test_renew_app',
        }, t.network.privatePem);
        assert.strictEqual((await t.get(`/api/v1/listings/${id}/renew`, { method: 'POST', bearer: app, json: {}, headers: SAME })).status, 403);
        const cross = await t.get(`/listings/${id}/renew`, { method: 'POST', as: who, headers: { 'sec-fetch-site': 'cross-site' }, form: {} });
        assert.notStrictEqual(cross.status, 303, 'a cross-site form does not renew');
        const crossApi = await t.get(`/api/v1/listings/${id}/renew`, { method: 'POST', as: who, json: {}, headers: { 'sec-fetch-site': 'cross-site' } });
        assert.ok(crossApi.status >= 400, String(crossApi.status));
        assert.strictEqual(await stateOf(id), 'expired');
        const deleted = await t.get(`/api/v1/listings/${id}`, { method: 'DELETE', as: who, headers: SAME });
        assert.strictEqual(deleted.status, 204);
        assert.strictEqual((await t.get(`/api/v1/listings/${id}/renew`, { method: 'POST', as: who, json: {}, headers: SAME })).status, 404);
    });

    done();
})();
