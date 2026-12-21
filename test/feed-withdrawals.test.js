'use strict';
/**
 * Explicit feed withdrawals (Rent#509 FIX): a listing previously served by GET /api/v1/feed/public that becomes
 * hidden, removed, expired or past its deadline is returned in `withdrawn` so Network removes the stale public
 * copy — including the last item of a type, oldest item, empty feed, past the limit window and after 304 refreshes.
 * Live listings outside the page limit stay; a restored listing returns at its original id/feed position.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, post } = require('./helpers/rent');

(async () => {
    const t = await boot();
    const kim = t.network.addUser('kim');
    const lee = t.network.addUser('lee');
    const make = async (user, over = {}) => {
        const r = await post(t, user, { contact_url: 'https://contact-marker.invalid/x', ...over });
        assert.strictEqual(r.status, 201, r.text);
        return r.json();
    };
    const reset = async () => {
        await t.ctx.s.db.query('DELETE FROM rent_feed_publications');
        await t.ctx.s.db.query('DELETE FROM rent_listings');
    };
    const feed = async (limit = 50, headers = {}) => {
        const r = await t.get(`/api/v1/feed/public?limit=${limit}`, { headers });
        return r;
    };

    try {
        await check('hidden, removed, expired and past-deadline withdrawals around live survivors, ending empty', async () => {
            await reset();
            const oldest = await make(kim, { title: 'Oldest live listing', kind: 'apartment', city: 'Lisbon', country: 'PT' });
            const hidden = await make(kim, { title: 'Hidden later listing', kind: 'room', city: 'Porto', country: 'PT' });
            const expired = await make(lee, { title: 'Expired later listing', kind: 'house', city: 'Berlin', country: 'DE' });
            const removed = await make(lee, { title: 'Removed later listing', kind: 'parking', city: 'Paris', country: 'FR' });
            const live = await make(kim, { title: 'Still live newest listing', kind: 'apartment', city: 'Rome', country: 'IT' });
            let r = await feed(50);
            assert.strictEqual(r.status, 200, r.text);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [live.id, removed.id, expired.id, hidden.id, oldest.id]);
            assert.deepStrictEqual(r.json().withdrawn, []);

            // Hide the oldest (at the oldest edge), expire one by state, remove one; keep one live survivor.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [oldest.id]);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired' WHERE id = $1", [expired.id]);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'removed' WHERE id = $1", [removed.id]);
            r = await feed(50);
            assert.strictEqual(r.status, 200, r.text);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [live.id, hidden.id], 'only live listings remain in items');
            assert.deepStrictEqual(r.json().withdrawn, [
                { id: oldest.id, type: 'listing' }, { id: expired.id, type: 'listing' }, { id: removed.id, type: 'listing' },
            ], 'withdrawals cover hidden/oldest, removed and expired rows for both owners');
            for (const gone of [oldest, expired, removed]) {
                assert.ok(!r.text.includes(gone.title), `${gone.title} must not leak from items or withdrawn`);
            }

            // Expire the survivor by its deadline, hide the other: the feed empties and both are explicitly withdrawn.
            const past = new Date(Date.parse(t.ctx.s.iso()) - 3600_000).toISOString();
            await t.ctx.s.db.query('UPDATE rent_listings SET expires_at = $2 WHERE id = $1', [live.id, past]);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [hidden.id]);
            r = await feed(50);
            assert.deepStrictEqual(r.json().items, []);
            assert.deepStrictEqual(r.json().withdrawn.map((w) => w.id), [oldest.id, hidden.id, expired.id, removed.id, live.id].sort());
            assert.ok(r.json().withdrawn.every((w) => w.type === 'listing'));
        });

        await check('ETag/304 refresh, live history outside the page limit and restoration at original position', async () => {
            await reset();
            const older = await make(kim, { title: 'Older listing', kind: 'room', city: 'Porto', country: 'PT' });
            const middle = await make(kim, { title: 'Middle listing', kind: 'apartment', city: 'Lisbon', country: 'PT' });
            let r = await feed(50);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [middle.id, older.id]);
            assert.deepStrictEqual(r.json().withdrawn, []);
            const etag = r.headers.get('etag');

            // Hide the older listing: old ETag is invalidated (200 with withdrawal), new ETag answers 304.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [older.id]);
            const changed = await feed(50, { 'If-None-Match': etag });
            assert.strictEqual(changed.status, 200, changed.text);
            assert.deepStrictEqual(changed.json().items.map((i) => i.id), [middle.id]);
            assert.deepStrictEqual(changed.json().withdrawn, [{ id: older.id, type: 'listing' }]);
            const newEtag = changed.headers.get('etag');
            assert.notStrictEqual(newEtag, etag);
            assert.strictEqual((await feed(50, { 'If-None-Match': newEtag })).status, 304);

            // A newer listing pushes older out of a limit=2 page, but older is still live and must not be withdrawn.
            const newer = await make(lee, { title: 'Newer listing', kind: 'house', city: 'Berlin', country: 'DE' });
            const page = await feed(2);
            assert.deepStrictEqual(page.json().items.map((i) => i.id), [newer.id, middle.id]);
            assert.deepStrictEqual(page.json().withdrawn, [{ id: older.id, type: 'listing' }], 'hidden old row still withdrawn; live history not added');
            // Hide the middle listing too (now beyond the limit=2 page): still explicitly withdrawn via its binding.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'removed' WHERE id = $1", [middle.id]);
            const page2 = await feed(2);
            assert.deepStrictEqual(page2.json().items.map((i) => i.id), [newer.id]);
            assert.deepStrictEqual(page2.json().withdrawn, [
                { id: older.id, type: 'listing' }, { id: middle.id, type: 'listing' },
            ]);

            // Restore the older hidden listing: it returns live in its original older id/feed order and leaves withdrawn.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'active' WHERE id = $1", [older.id]);
            const restored = await feed(50);
            assert.deepStrictEqual(restored.json().items.map((i) => i.id), [newer.id, middle.id].filter((id) => id !== middle.id).concat([older.id]));
            assert.deepStrictEqual(restored.json().withdrawn, [{ id: middle.id, type: 'listing' }]);
            assert.ok(restored.json().items.every((i) => !i.title.includes('contact-marker.invalid')));
        });
    } finally {
        await t.close();
    }
    done();
})();
