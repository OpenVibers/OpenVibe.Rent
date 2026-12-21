'use strict';
/**
 * Explicit feed withdrawals and restorations (Rent#509 FIX): a listing previously served by GET /api/v1/feed/public
 * that becomes hidden, removed, expired or past its deadline is returned in `withdrawn` so Network removes the stale
 * public copy — including the last item of a type, oldest item, empty feed, past the limit window and after 304
 * refreshes. Live listings outside the page limit stay; a restored or renewed listing returns inside the page at its
 * original id/time/position, or outside the page in `restored` with its original timestamp until it enters `items`.
 * Withdrawal always wins over items and restored on a read race, and only served items are recorded.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, post } = require('./helpers/rent');
const feedSource = require('../server/feed-source');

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
    const flagOf = async (id) => (await t.ctx.s.db.many('SELECT withdrawn FROM rent_feed_publications WHERE source_id = $1', [id]))[0];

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
            assert.deepStrictEqual(r.json().restored, []);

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
            assert.deepStrictEqual(r.json().restored, []);
            for (const gone of [oldest, expired, removed]) {
                assert.ok(!r.text.includes(gone.title), `${gone.title} must not leak from items or withdrawn`);
            }
            for (const gone of [oldest, expired, removed]) assert.strictEqual((await flagOf(gone.id)).withdrawn, true, `${gone.id} marked withdrawn`);

            // Expire the survivor by its deadline, hide the other: the feed empties and both are explicitly withdrawn.
            const past = new Date(Date.parse(t.ctx.s.iso()) - 3600_000).toISOString();
            await t.ctx.s.db.query('UPDATE rent_listings SET expires_at = $2 WHERE id = $1', [live.id, past]);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [hidden.id]);
            r = await feed(50);
            assert.deepStrictEqual(r.json().items, []);
            assert.deepStrictEqual(r.json().restored, []);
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
            assert.deepStrictEqual(r.json().restored, []);
            const etag = r.headers.get('etag');

            // Hide the older listing: old ETag is invalidated (200 with withdrawal), new ETag answers 304.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [older.id]);
            const changed = await feed(50, { 'If-None-Match': etag });
            assert.strictEqual(changed.status, 200, changed.text);
            assert.deepStrictEqual(changed.json().items.map((i) => i.id), [middle.id]);
            assert.deepStrictEqual(changed.json().withdrawn, [{ id: older.id, type: 'listing' }]);
            assert.deepStrictEqual(changed.json().restored, []);
            const newEtag = changed.headers.get('etag');
            assert.notStrictEqual(newEtag, etag);
            assert.strictEqual((await feed(50, { 'If-None-Match': newEtag })).status, 304);

            // A newer listing pushes older out of a limit=2 page, but older is still live and must not be withdrawn.
            const newer = await make(lee, { title: 'Newer listing', kind: 'house', city: 'Berlin', country: 'DE' });
            const page = await feed(2);
            assert.deepStrictEqual(page.json().items.map((i) => i.id), [newer.id, middle.id]);
            assert.deepStrictEqual(page.json().withdrawn, [{ id: older.id, type: 'listing' }], 'hidden old row still withdrawn; live history not added');
            assert.deepStrictEqual(page.json().restored, []);
            // Hide the middle listing too (now beyond the limit=2 page): still explicitly withdrawn via its binding.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'removed' WHERE id = $1", [middle.id]);
            const page2 = await feed(2);
            assert.deepStrictEqual(page2.json().items.map((i) => i.id), [newer.id]);
            assert.deepStrictEqual(page2.json().withdrawn, [
                { id: older.id, type: 'listing' }, { id: middle.id, type: 'listing' },
            ]);
            assert.deepStrictEqual(page2.json().restored, []);

            // Restore the older hidden listing: it returns live in its original older id/feed order and leaves withdrawn.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'active' WHERE id = $1", [older.id]);
            const restored = await feed(50);
            assert.deepStrictEqual(restored.json().items.map((i) => i.id), [newer.id, middle.id].filter((id) => id !== middle.id).concat([older.id]));
            assert.deepStrictEqual(restored.json().withdrawn, [{ id: middle.id, type: 'listing' }]);
            assert.deepStrictEqual(restored.json().restored, [], 'a restored listing inside the page is served in items only');
            assert.strictEqual((await flagOf(older.id)).withdrawn, true, 'a wider GET does not clear the pending restoration flag');
            assert.ok(restored.json().items.every((i) => !i.title.includes('contact-marker.invalid')));
        });

        await check('restored/renewed listings outside the page keep original timestamp and stable ETag, then move into items', async () => {
            await reset();
            const oldest = await make(kim, { title: 'Restored oldest outside window', kind: 'apartment', city: 'Lisbon', country: 'PT' });
            const middle = await make(kim, { title: 'Renewed middle outside window', kind: 'room', city: 'Porto', country: 'PT' });
            const newest = await make(lee, { title: 'Newest live page edge', kind: 'house', city: 'Berlin', country: 'DE' });
            // Give every row a known original creation instant that itemOf uses for at.
            const at = {
                [oldest.id]: '2026-01-01T01:00:00.000Z',
                [middle.id]: '2026-01-01T02:00:00.000Z',
                [newest.id]: '2026-01-01T03:00:00.000Z',
            };
            for (const id of [oldest.id, middle.id, newest.id]) {
                await t.ctx.s.db.query('UPDATE rent_listings SET created_at = $2, updated_at = $2 WHERE id = $1', [id, at[id]]);
            }
            let r = await feed(50);
            assert.strictEqual(r.status, 200, r.text);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [newest.id, middle.id, oldest.id]);
            const original = new Map(r.json().items.map((i) => [i.id, i]));
            assert.strictEqual(original.get(oldest.id).at, at[oldest.id]);
            assert.deepStrictEqual(r.json().restored, []);

            // Hide the oldest, then restore it: it was withdrawn and is live again outside the limit=1/2 window.
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [oldest.id]);
            r = await feed(50);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [newest.id, middle.id]);
            assert.deepStrictEqual(r.json().withdrawn, [{ id: oldest.id, type: 'listing' }]);
            assert.deepStrictEqual(r.json().restored, []);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'active' WHERE id = $1", [oldest.id]);

            const one = await feed(1);
            assert.strictEqual(one.status, 200, one.text);
            assert.deepStrictEqual(one.json().items.map((i) => i.id), [newest.id]);
            assert.deepStrictEqual(one.json().withdrawn, []);
            assert.deepStrictEqual(one.json().restored, [original.get(middle.id), original.get(oldest.id)], 'tracked active history and the restored listing replay outside the page at their original feed items/timestamps');
            assert.strictEqual((await flagOf(oldest.id)).withdrawn, true, 'flag stays while the restored listing is outside the page');
            const oneEtag = one.headers.get('etag');
            const oneAgain = await feed(1);
            assert.strictEqual(oneAgain.headers.get('etag'), oneEtag, 'restored response ETag is stable between polls');
            assert.strictEqual((await feed(1, { 'If-None-Match': oneEtag })).status, 304);

            const two = await feed(2);
            assert.deepStrictEqual(two.json().items.map((i) => i.id), [newest.id, middle.id]);
            assert.deepStrictEqual(two.json().withdrawn, []);
            assert.deepStrictEqual(two.json().restored, [original.get(oldest.id)]);

            // Widening the page moves it into items at its original timestamp/position; the flag stays so a
            // narrower reader still receives the restoration without needing the wider response.
            const wide = await feed(50);
            assert.deepStrictEqual(wide.json().items, [original.get(newest.id), original.get(middle.id), original.get(oldest.id)]);
            assert.deepStrictEqual(wide.json().withdrawn, []);
            assert.deepStrictEqual(wide.json().restored, []);
            assert.strictEqual((await flagOf(oldest.id)).withdrawn, true);

            // Narrowing again keeps still-active history and still offers the pending restoration at its old timestamp.
            const narrow = await feed(2);
            assert.deepStrictEqual(narrow.json().items.map((i) => i.id), [newest.id, middle.id]);
            assert.deepStrictEqual(narrow.json().withdrawn, []);
            assert.deepStrictEqual(narrow.json().restored, [original.get(oldest.id)], 'pending restoration stays for narrower polls');

            // Expire the middle listing (sweep shape), withdraw it, renew it through the owner API: it returns
            // outside the page in restored with its original timestamp, then in items when the page widens.
            const past = new Date(Date.parse(t.ctx.s.iso()) - 3600_000).toISOString();
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired', expires_at = $2 WHERE id = $1", [middle.id, past]);
            r = await feed(50);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [newest.id, oldest.id]);
            assert.deepStrictEqual(r.json().withdrawn, [{ id: middle.id, type: 'listing' }]);
            assert.deepStrictEqual(r.json().restored, []);
            const renewed = await t.get(`/api/v1/listings/${middle.id}/renew`, { method: 'POST', as: kim, headers: SAME });
            assert.strictEqual(renewed.status, 200, renewed.text);
            const afterRenew = await feed(1);
            assert.deepStrictEqual(afterRenew.json().items.map((i) => i.id), [newest.id]);
            assert.deepStrictEqual(afterRenew.json().withdrawn, []);
            assert.deepStrictEqual(afterRenew.json().restored, [original.get(middle.id), original.get(oldest.id)], 'renewed and still-pending restorations keep original at outside the page');
            const renewEtag = afterRenew.headers.get('etag');
            assert.strictEqual((await feed(1, { 'If-None-Match': renewEtag })).status, 304);
            const renewedWide = await feed(50);
            assert.deepStrictEqual(renewedWide.json().items, [original.get(newest.id), original.get(middle.id), original.get(oldest.id)]);
            assert.deepStrictEqual(renewedWide.json().withdrawn, []);
            assert.deepStrictEqual(renewedWide.json().restored, [], 'inside the page the restorations are served in items only');
            assert.strictEqual((await flagOf(middle.id)).withdrawn, true, 'pending restoration survives the wider page');
            const afterWideNarrow = await feed(1);
            assert.deepStrictEqual(afterWideNarrow.json().items.map((i) => i.id), [newest.id]);
            assert.deepStrictEqual(afterWideNarrow.json().restored, [original.get(middle.id), original.get(oldest.id)], 'narrow poll still receives both restorations after a wide GET');
        });

        await check('an active listing edited below the page limit carries current fields at its original position; description, city and region stay plain', async () => {
            await reset();
            const oldest = await make(kim, { title: 'Older title', description: 'Old plain description', price: 1000 });
            const middle = await make(kim, { title: 'Middle listing', description: 'Middle description', price: 1500 });
            const newest = await make(lee, { title: 'Newest page top', description: 'Newest description', price: 2000 });
            const at = {
                [oldest.id]: '2026-03-01T01:00:00.000Z',
                [middle.id]: '2026-03-01T02:00:00.000Z',
                [newest.id]: '2026-03-01T03:00:00.000Z',
            };
            for (const id of [oldest.id, middle.id, newest.id]) {
                await t.ctx.s.db.query('UPDATE rent_listings SET created_at = $2, updated_at = $2 WHERE id = $1', [id, at[id]]);
            }
            let r = await feed(50);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [newest.id, middle.id, oldest.id]);
            const narrowBefore = await feed(2);
            assert.deepStrictEqual(narrowBefore.json().items.map((i) => i.id), [newest.id, middle.id]);
            assert.deepStrictEqual(narrowBefore.json().restored.map((i) => i.id), [oldest.id]);
            assert.strictEqual(narrowBefore.json().restored[0].title, 'Older title');
            assert.ok(narrowBefore.json().restored[0].text.includes('1,000 EUR a month'));
            const oldEtag = narrowBefore.headers.get('etag');

            // Edit the active listing outside the 2-item page; its description, city and region include markdown
            // media that must be rendered as plain words, never a thumbnail or URL.
            await t.ctx.s.db.query(
                "UPDATE rent_listings SET title = 'Edited title', price = 1750, description = $2, city = $4, region = $5, updated_at = $3 WHERE id = $1",
                [oldest.id, 'New plain ![photo](https://evil.example/x.png) [site](https://evil.example/page) text.', '2026-03-02T00:00:00.000Z',
                    'Lisbon ![city](https://evil.example/city.png)', 'Lisboa [region](https://evil.example/region)'],
            );
            const editedNarrow = await feed(2, { 'If-None-Match': oldEtag });
            assert.strictEqual(editedNarrow.status, 200, 'an edit below the page limit invalidates the old ETag, never 304');
            assert.strictEqual(editedNarrow.json().restored.length, 1);
            const edited = editedNarrow.json().restored[0];
            assert.strictEqual(edited.id, oldest.id);
            assert.strictEqual(edited.title, 'Edited title');
            assert.strictEqual(edited.at, at[oldest.id], 'the edited listing keeps its original publication position');
            assert.ok(edited.text.includes('1,750 EUR a month'), edited.text);
            assert.ok(edited.text.includes('New plain photo site text.'), edited.text);
            assert.ok(edited.text.includes('Lisbon city, Lisboa region, PT'), edited.text);
            assert.ok(!edited.text.includes('evil.example') && !edited.text.includes('!['), 'markdown media URLs never survive in the plain description, city or region');
            assert.ok(!('picture' in edited), 'no implicit media is supplied for the listing');
            const editedEtag = editedNarrow.headers.get('etag');
            assert.strictEqual((await feed(2, { 'If-None-Match': editedEtag })).status, 304);

            // A wide reader sees the edit in items; a later narrow reader still gets the edited card outside its page.
            const wide = await feed(50);
            const wideItem = wide.json().items.find((i) => i.id === oldest.id);
            assert.strictEqual(wideItem.title, 'Edited title');
            assert.ok(wideItem.text.includes('1,750 EUR a month'));
            assert.ok(wideItem.text.includes('Lisbon city, Lisboa region, PT'), wideItem.text);
            assert.ok(!wideItem.text.includes('evil.example') && !wideItem.text.includes('!['), 'markdown media URLs never survive in the current card text');
            assert.ok(!('picture' in wideItem), 'no implicit media is supplied for the current card');
            assert.strictEqual(wideItem.at, at[oldest.id]);
            assert.deepStrictEqual(wide.json().restored, []);
            const afterWide = await feed(2);
            assert.deepStrictEqual(afterWide.json().items.map((i) => i.id), [newest.id, middle.id]);
            assert.deepStrictEqual(afterWide.json().restored.map((i) => [i.id, i.title]), [[oldest.id, 'Edited title']]);
            assert.strictEqual((await feed(2, { 'If-None-Match': afterWide.headers.get('etag') })).status, 304);
        });

        await check('withdrawal wins over items and restored in serve, recording candidates before the final withdrawal check', async () => {
            const idA = `rnt_${'0'.repeat(25)}1`;
            const idB = `rnt_${'0'.repeat(25)}2`;
            const idC = `rnt_${'0'.repeat(25)}3`;
            const rowOf = (id, title) => ({
                id, kind: 'apartment', title, description: `${title} secret description`,
                price: 1234, currency: 'EUR', period: 'month', city: 'Lisbon', region: '', country: 'PT',
                created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
            });
            const rowA = rowOf(idA, 'Race secret title A');
            const rowB = rowOf(idB, 'Race public title B');
            const rowC = rowOf(idC, 'Race secret restored C');
            const calls = [];
            const fakeS = {
                iso: () => '2026-02-01T00:00:00.000Z',
                db: {
                    tx: async (fn) => await fn(),
                    many: async (sql, values) => {
                        calls.push({ kind: 'many', sql, values });
                        if (/FROM rent_listings\s+WHERE state = 'active'/.test(sql)) return [rowA, rowB];
                        if (/LEFT JOIN rent_listings l/.test(sql)) return [{ source_id: idA }, { source_id: 'not-a-listing-id' }];
                        if (/JOIN rent_listings l ON l.id = p.source_id/.test(sql)) return [rowA, rowC];
                        return [];
                    },
                    query: async (sql, values) => {
                        calls.push({ kind: 'query', sql, values });
                        return { rows: [], rowCount: 0 };
                    },
                },
            };
            const out = await feedSource.serve(fakeS, { limit: 50 });
            assert.deepStrictEqual(out.items.map((i) => i.id), [idB], 'the listing also in withdrawn is omitted from items');
            assert.deepStrictEqual(out.withdrawn, [{ id: idA, type: 'listing' }]);
            assert.deepStrictEqual(out.restored.map((i) => i.id), [idC], 'restored overlapping withdrawn or items is omitted; clean restore stays');
            assert.ok(!out.restored.some((i) => i.id === idA), 'withdrawal wins over restored');
            const inserted = calls.find((c) => c.kind === 'query' && /INSERT INTO rent_feed_publications/.test(c.sql));
            assert.deepStrictEqual(inserted.values[0], [idA, idB], 'all current candidates are recorded before the final withdrawal check');
            const cleared = calls.find((c) => c.kind === 'query' && /SET withdrawn = false/.test(c.sql));
            assert.strictEqual(cleared, undefined, 'a wider read never clears withdrawn/restoration flags');
            const marked = calls.find((c) => c.kind === 'query' && /SET withdrawn = true/.test(c.sql));
            assert.ok(marked, 'the final withdrawal pass marks no-longer-live receipts withdrawn');
            const withdrawnQuery = calls.filter((c) => c.kind === 'many' && /LEFT JOIN rent_listings l/.test(c.sql));
            assert.ok(withdrawnQuery.length >= 1, 'final withdrawal query runs after the restored read');
        });

        await check('a candidate, known or restored listing hidden/expired during the read is withdrawn, not served', async () => {
            await reset();
            const race = await make(kim, { title: 'Race secret candidate', kind: 'apartment', city: 'Lisbon', country: 'PT' });
            const origQuery = t.ctx.s.db.query;
            let fired = false;
            t.ctx.s.db.query = async function patchedInsert(sql, params) {
                if (!fired && typeof sql === 'string' && sql.includes('INSERT INTO rent_feed_publications')) {
                    fired = true;
                    await origQuery.call(t.ctx.s.db, "UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [race.id]);
                }
                return await origQuery.call(t.ctx.s.db, sql, params);
            };
            try {
                let r = await feed(50);
                assert.strictEqual(fired, true, 'the read hook ran on candidate recording');
                assert.strictEqual(r.status, 200, r.text);
                assert.deepStrictEqual(r.json().items, [], 'new listing hidden during the read is not served');
                assert.deepStrictEqual(r.json().withdrawn, [{ id: race.id, type: 'listing' }]);
                assert.ok(!r.text.includes('Race secret candidate'));
                assert.strictEqual((await flagOf(race.id)).withdrawn, true);
            } finally {
                t.ctx.s.db.query = origQuery;
            }
            // Known active listing and restored listing both go hidden/expired before the final withdrawal pass.
            await reset();
            const known = await make(kim, { title: 'Known secret listing', kind: 'room', city: 'Porto', country: 'PT' });
            const restored = await make(lee, { title: 'Restored secret listing', kind: 'house', city: 'Berlin', country: 'DE' });
            let r = await feed(50);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [restored.id, known.id]);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired' WHERE id = $1", [restored.id]);
            r = await feed(50);
            assert.deepStrictEqual(r.json().withdrawn, [{ id: restored.id, type: 'listing' }]);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'active' WHERE id = $1", [restored.id]);
            let raced = false;
            t.ctx.s.db.query = async function patchedMark(sql, params) {
                if (!raced && typeof sql === 'string' && sql.includes('SET withdrawn = true')) {
                    raced = true;
                    await origQuery.call(t.ctx.s.db, "UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [known.id]);
                    await origQuery.call(t.ctx.s.db, "UPDATE rent_listings SET state = 'removed' WHERE id = $1", [restored.id]);
                }
                return await origQuery.call(t.ctx.s.db, sql, params);
            };
            try {
                r = await feed(50);
                assert.strictEqual(raced, true);
                assert.deepStrictEqual(r.json().items, [], 'known and restored listings made private during the read are not served');
                assert.deepStrictEqual(r.json().restored, [], 'restored listing made private during the read is not restored');
                assert.deepStrictEqual(r.json().withdrawn.map((w) => w.id).sort(), [known.id, restored.id].sort());
                assert.ok(!r.text.includes('Known secret listing') && !r.text.includes('Restored secret listing'));
            } finally {
                t.ctx.s.db.query = origQuery;
            }
        });

        await check('a 100-style wide GET does not clear pending renewals/restores before a narrow Network poll', async () => {
            await reset();
            const oldest = await make(kim, { title: 'Wide restored oldest', kind: 'apartment', city: 'Lisbon', country: 'PT' });
            const middle = await make(kim, { title: 'Wide renewed middle', kind: 'room', city: 'Porto', country: 'PT' });
            const newest = await make(lee, { title: 'Wide newest live', kind: 'house', city: 'Berlin', country: 'DE' });
            const at = {
                [oldest.id]: '2026-02-01T01:00:00.000Z',
                [middle.id]: '2026-02-01T02:00:00.000Z',
                [newest.id]: '2026-02-01T03:00:00.000Z',
            };
            for (const id of [oldest.id, middle.id, newest.id]) {
                await t.ctx.s.db.query('UPDATE rent_listings SET created_at = $2, updated_at = $2 WHERE id = $1', [id, at[id]]);
            }
            let r = await feed(50);
            const original = new Map(r.json().items.map((i) => [i.id, i]));
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [oldest.id]);
            r = await feed(50);
            assert.deepStrictEqual(r.json().withdrawn, [{ id: oldest.id, type: 'listing' }]);
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'active' WHERE id = $1", [oldest.id]);
            const past = new Date(Date.parse(t.ctx.s.iso()) - 3600_000).toISOString();
            await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired', expires_at = $2 WHERE id = $1", [middle.id, past]);
            r = await feed(50);
            assert.deepStrictEqual(r.json().withdrawn, [{ id: middle.id, type: 'listing' }]);
            const renewed = await t.get(`/api/v1/listings/${middle.id}/renew`, { method: 'POST', as: kim, headers: SAME });
            assert.strictEqual(renewed.status, 200, renewed.text);
            // Wide GET includes both pending restorations in items; a narrow Network poll must still receive both.
            r = await feed(3);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [newest.id, middle.id, oldest.id]);
            assert.deepStrictEqual(r.json().restored, []);
            r = await feed(1);
            assert.deepStrictEqual(r.json().items.map((i) => i.id), [newest.id]);
            assert.deepStrictEqual(r.json().restored, [original.get(middle.id), original.get(oldest.id)], 'wide GET did not consume either restoration');
            assert.deepStrictEqual(r.json().restored.map((i) => i.at), [at[middle.id], at[oldest.id]]);
            const etag = r.headers.get('etag');
            assert.strictEqual((await feed(1, { 'If-None-Match': etag })).status, 304);
        });

        await check('HTTP handler defensively filters normalized items and restored by validated withdrawals before ETag', async () => {
            const idA = `rnt_${'0'.repeat(24)}A1`;
            const idB = `rnt_${'0'.repeat(24)}B1`;
            const idC = `rnt_${'0'.repeat(24)}C1`;
            const idD = `rnt_${'0'.repeat(24)}D1`;
            const rowOf = (id, title, over = {}) => ({
                id, kind: 'room', title, description: `${title} description`,
                price: 987, currency: 'EUR', period: 'month', city: 'Lisbon', region: '', country: 'PT',
                created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
                ...over,
            });
            const itemA = feedSource.itemOf(rowOf(idA, 'Leak secret title A', { description: 'Leak secret description A', city: 'LeakCityA', price: 4321 }));
            const itemB = feedSource.itemOf(rowOf(idB, 'Public title B'));
            const itemC = feedSource.itemOf(rowOf(idC, 'Leak secret title C', { description: 'Leak secret description C', city: 'LeakCityC', price: 8765 }));
            const itemD = feedSource.itemOf(rowOf(idD, 'Restored public title D'));
            const fixed = { db: {}, iso: () => '2026-02-01T00:00:00.000Z' };
            const handler = feedSource.createRentFeedHandler({
                s: fixed,
                serve: async () => ({
                    items: [itemA, itemB, itemC],
                    withdrawn: [
                        { id: idA, type: 'listing' },
                        { id: idC, type: 'listing' },
                        { id: idA, type: 'listing' },
                        { id: 'not-a-listing-id', type: 'listing' },
                        { id: idB, type: 'post' },
                    ],
                    restored: [itemA, itemC, itemD],
                }),
            });
            const call = async (headers = {}) => {
                const res = {
                    headers: {}, statusCode: 200, body: '', ended: false,
                    set(k, v) { if (typeof k === 'object') Object.assign(this.headers, k); else this.headers[k] = v; return this; },
                    status(n) { this.statusCode = n; return this; },
                    send(b) { this.body = b; return this; },
                    end() { this.ended = true; return this; },
                };
                await handler({ query: { limit: '50' }, get: (name) => headers[name] || '' }, res);
                return res;
            };
            const first = await call();
            assert.strictEqual(first.statusCode, 200);
            const body = JSON.parse(first.body);
            assert.deepStrictEqual(body.items.map((i) => i.id), [idB], 'validated withdrawn listing removed from items; invalid withdrawn type does not hide B');
            assert.deepStrictEqual(body.withdrawn, [
                { id: idA, type: 'listing' }, { id: idC, type: 'listing' },
            ], 'withdrawn is validated, deduped and sorted');
            assert.deepStrictEqual(body.restored.map((i) => i.id), [idD], 'restored overlapping withdrawals or items is removed');
            for (const secret of [
                'Leak secret title A', 'Leak secret title C', 'Leak secret description A', 'Leak secret description C',
                'LeakCityA', 'LeakCityC', '4,321 EUR', '8,765 EUR',
            ]) {
                assert.ok(!first.body.includes(secret), `${secret} must not leak into the cached body`);
            }
            const etag = first.headers.ETag;
            assert.ok(etag, 'ETag set from the filtered body');
            const cached = await call({ 'if-none-match': etag });
            assert.strictEqual(cached.statusCode, 304);
            assert.strictEqual(cached.body, '');
            assert.strictEqual(cached.ended, true);
        });
    } finally {
        await t.close();
    }
    done();
})();
