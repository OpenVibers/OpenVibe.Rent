'use strict';
/**
 * The edit form (POST /listings/:id/edit) changes a listing's words, never its state. It read the row, then wrote the
 * state it had read back with the words: when the owner hid it from another tab and posted a tenth, the sweep expired
 * it, or staff removed it in between, the form's save made it active again — an eleventh active listing past the
 * 10-active cap, an expired one back without a renewal, or a staff removal undone.
 *
 * The interleaving is made exact, not timed: the hook below runs the other change right after the form's request has
 * read its row, before it writes.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, listing, post } = require('./helpers/rent');
const store = require('../server/listings/store');

const LONG_AGO = '2020-01-01T00:00:00.000Z';

(async () => {
    const t = await boot();
    const owner = (user) => `user:${user.subject}`;
    const active = (user) => t.ctx.s.db.value("SELECT count(*) FROM rent_listings WHERE owner = $1 AND state = 'active'", [owner(user)]).then(Number);
    const rowOf = (id) => t.ctx.s.db.maybe('SELECT * FROM rent_listings WHERE id = $1', [id]);
    const newDay = (user) => t.ctx.s.db.query('UPDATE rent_listings SET created_at = $2 WHERE owner = $1', [owner(user), LONG_AGO]);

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

    /** Run `between` once, right after the next read of listing `id`, and answer what was read before it. */
    const realGet = store.get;
    let pending = null;
    store.get = async (s, id) => {
        const row = await realGet(s, id);
        if (pending && pending.id === id) {
            const run = pending.between;
            pending = null;
            await run();
        }
        return row;
    };
    const editForm = (user, id, between, over = {}) => {
        pending = { id, between };
        const b = listing({ title: 'New words from the edit form', ...over });
        const form = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, String(v)]));
        return t.get(`/listings/${id}/edit`, { method: 'POST', as: user, headers: SAME, form });
    };
    const hideApi = (user, id) => t.get(`/api/v1/listings/${id}`, { method: 'PATCH', as: user, json: { state: 'hidden' }, headers: SAME });

    await check('hidden from another tab and a tenth posted while the form saves: the save keeps it hidden, ten stay active', async () => {
        const who = t.network.addUser('edit-form-cap');
        const ids = await seed(who, 10);
        const r = await editForm(who, ids[0], async () => {
            assert.strictEqual((await hideApi(who, ids[0])).status, 200);
            const tenth = await post(t, who, { title: 'The tenth after hiding one' });
            assert.strictEqual(tenth.status, 201, tenth.text.slice(0, 200));
        });
        assert.strictEqual(r.status, 303, r.text.slice(0, 200));
        const after = await rowOf(ids[0]);
        assert.strictEqual(after.title, 'New words from the edit form', 'the words are saved');
        assert.strictEqual(after.state, 'hidden', 'the save does not show it again');
        assert.strictEqual(await active(who), 10, 'ten active, not eleven');
    });

    await check('expired by the sweep while the form saves: it stays expired (only a renewal brings it back)', async () => {
        const who = t.network.addUser('edit-form-expired');
        const [id] = await seed(who, 1);
        const r = await editForm(who, id, async () => {
            await t.ctx.s.db.query('UPDATE rent_listings SET expires_at = $2 WHERE id = $1', [id, LONG_AGO]);
            assert.ok(await store.expireListings(t.ctx.s) >= 1);
        });
        assert.strictEqual(r.status, 303, r.text.slice(0, 200));
        assert.strictEqual((await rowOf(id)).state, 'expired');
    });

    await check('removed by staff while the form saves: the removal stands and the words are not changed', async () => {
        const who = t.network.addUser('edit-form-removed');
        const [id] = await seed(who, 1);
        const r = await editForm(who, id, async () => {
            await store.setState(t.ctx.s, id, 'removed');
        });
        assert.ok(r.status >= 400, `refused, not saved: ${r.status}`);
        const after = await rowOf(id);
        assert.strictEqual(after.state, 'removed');
        assert.notStrictEqual(after.title, 'New words from the edit form');
    });

    await check('a plain edit still saves the words and keeps the state it has', async () => {
        const who = t.network.addUser('edit-form-plain');
        const [a, b] = await seed(who, 2);
        assert.strictEqual((await hideApi(who, b)).status, 200);
        assert.strictEqual((await editForm(who, a, async () => {})).status, 303);
        assert.strictEqual((await editForm(who, b, async () => {}, { title: 'New words for the hidden one' })).status, 303);
        assert.deepStrictEqual([(await rowOf(a)).state, (await rowOf(a)).title], ['active', 'New words from the edit form']);
        assert.deepStrictEqual([(await rowOf(b)).state, (await rowOf(b)).title], ['hidden', 'New words for the hidden one']);
    });

    done();
})();
