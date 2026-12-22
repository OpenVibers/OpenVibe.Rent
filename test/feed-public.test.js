'use strict';
/**
 * The public network feed source (openvibe-shared/feed-source, plan 10c): Rent's newest public, active, non-expired
 * listings at GET /api/v1/feed/public, in the feed.item@1 shape Network's site-feeds reads from every open site.
 *
 * Listings are posted through the real listing API, with direct-row edits only for the expired/removed/expired-
 * deadline/malformed cases the API itself cannot create.
 */
const assert = require('assert');
const { normaliseItem, FEED_PATH } = require('openvibe-shared/feed-source');
const { boot, check, done } = require('./helpers/boot');
const { SAME, post } = require('./helpers/rent');

const ORIGIN = 'https://openvibe.rent';
const CONTACT = 'https://contact-marker.invalid/never-in-feed';
const HTML = /<script|window\.__rentPwned|<\/?[a-z][^>]*>/i;

(async () => {
    const t = await boot();
    const kim = t.network.addUser('kim');
    const lee = t.network.addUser('lee');
    const OWNERS = [`user:${kim.subject}`, `user:${lee.subject}`];

    const make = async (user, over = {}) => {
        const r = await post(t, user, { contact_url: CONTACT, ...over });
        assert.strictEqual(r.status, 201, r.text);
        return r.json();
    };

    try {
        await check('empty store: an empty public feed with the shared envelope and headers', async () => {
            const r = await t.get(FEED_PATH);
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            assert.deepStrictEqual(Object.keys(body).sort(), ['generated_at', 'items', 'restored', 'site', 'site_name', 'withdrawn']);
            assert.deepStrictEqual(body.withdrawn, []);
            assert.deepStrictEqual(body.restored, []);
            assert.strictEqual(body.site, 'rent');
            assert.strictEqual(body.site_name, 'Rent');
            assert.deepStrictEqual(body.items, []);
            assert.ok(Number.isFinite(Date.parse(body.generated_at)), 'generated_at is an instant');
            assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=60');
            assert.ok(r.headers.get('etag'));
        });

        const older = await make(kim, {
            title: 'Older sunlit apartment',
            description: 'Quiet corner with plenty of light <b>near</b> the park.',
            price: 1200, currency: 'EUR', period: 'month',
            city: 'Lisbon', region: 'Lisboa', country: 'PT', kind: 'apartment',
        });
        const middle = await make(kim, {
            title: 'Furnished room near the river',
            description: 'A calm room with a desk and a shared kitchen.',
            price: 650, currency: 'USD', period: 'week',
            city: 'Porto', region: 'Norte', country: 'PT', kind: 'room',
        });
        const hostile = await make(kim, {
            title: 'Hostile <script>alert("xss")</script> house',
            description: '<p>Bright place.</p><script>window.__rentPwned = true</script><p>Keep <b>plain</b> text.</p>',
            price: 2500, currency: 'EUR', period: 'month',
            city: 'Berlin', region: 'Berlin', country: 'DE', kind: 'house',
            contact_url: `${CONTACT}/hostile`,
        });
        const hidden = await make(kim, { title: 'Hidden listing secret', description: 'Never in the feed.', kind: 'room' });
        const hide = await t.get(`/api/v1/listings/${hidden.id}`, { method: 'PATCH', as: kim, json: { state: 'hidden' }, headers: SAME });
        assert.strictEqual(hide.status, 200, hide.text);

        const expired = await make(lee, { title: 'Expired listing secret', description: 'Gone now.', kind: 'house' });
        await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired' WHERE id = $1", [expired.id]);
        const removed = await make(lee, { title: 'Removed listing secret', description: 'Taken down.', kind: 'parking' });
        await t.ctx.s.db.query("UPDATE rent_listings SET state = 'removed' WHERE id = $1", [removed.id]);
        const pastDeadline = await make(lee, { title: 'Past deadline active secret', description: 'Active but expired.', kind: 'apartment' });
        await t.ctx.s.db.query('UPDATE rent_listings SET expires_at = $2 WHERE id = $1', [pastDeadline.id, '2020-01-01T00:00:00.000Z']);

        // Give every posted row its own creation time, in the same ascending order as its ULID: newer rows have
        // newer dates, so feed ordering and /api/v1/listings ordering can be compared directly.
        const seeded = await t.ctx.s.db.many('SELECT id FROM rent_listings ORDER BY id ASC');
        const start = Date.parse(t.ctx.s.iso()) - 24 * 3600_000;
        for (let i = 0; i < seeded.length; i++) {
            const at = new Date(start + i * 3600_000).toISOString();
            await t.ctx.s.db.query('UPDATE rent_listings SET created_at = $2, updated_at = $2 WHERE id = $1', [seeded[i].id, at]);
        }

        let feedIds = [];

        await check('newest public active non-expired listings as feed.item@1, in /api/v1/listings order, no sign-in', async () => {
            const r = await t.get(`${FEED_PATH}?limit=100`);
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            assert.deepStrictEqual(Object.keys(body).sort(), ['generated_at', 'items', 'restored', 'site', 'site_name', 'withdrawn']);
            assert.deepStrictEqual(body.withdrawn, []);
            assert.deepStrictEqual(body.restored, []);
            assert.strictEqual(body.site, 'rent');
            assert.strictEqual(body.site_name, 'Rent');
            assert.match(body.generated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
            assert.strictEqual(body.items.length, 3, 'the three active listings, not hidden/expired/removed/past-deadline');
            const listings = (await t.get('/api/v1/listings?limit=100')).json().listings;
            assert.deepStrictEqual(body.items.map((i) => i.id), listings.map((l) => l.id), 'same deterministic newest-first order as /api/v1/listings');
            feedIds = body.items.map((i) => i.id);

            for (const row of [hidden, expired, removed, pastDeadline]) {
                assert.ok(!feedIds.includes(row.id), `${row.title} must not be in the feed`);
            }
            for (const marker of ['Hidden listing secret', 'Expired listing secret', 'Removed listing secret', 'Past deadline active secret']) {
                assert.ok(!r.text.includes(marker), `${marker} must not leak into the feed`);
            }

            for (const item of body.items) {
                assert.deepStrictEqual(Object.keys(item).sort(), ['at', 'id', 'kind', 'text', 'title', 'type', 'url']);
                assert.strictEqual(item.type, 'listing');
                assert.strictEqual(item.kind, 'update');
                assert.match(item.id, /^rnt_[0-9A-HJKMNP-TV-Z]{26}$/);
                assert.strictEqual(item.url, `${ORIGIN}/listings/${item.id}`);
                assert.ok(item.title.length > 0 && item.title.length <= 300);
                assert.ok(item.text.length > 0 && item.text.length <= 500);
                assert.ok(Number.isFinite(Date.parse(item.at)));
                assert.strictEqual(item.at, new Date(item.at).toISOString());
                assert.ok(!('actor' in item) && !('picture' in item) && !('counts' in item) && !('visibility' in item));
                assert.deepStrictEqual(normaliseItem(item, { origin: ORIGIN }), item, 'the item is what Network normaliseItem accepts');
            }
            for (const key of ['contact_url', 'owner', 'state', 'report_count', 'expires_at', 'reporter', 'saved_searches', 'board']) {
                assert.ok(!r.text.includes(`"${key}"`), `${key} must not leak into the public feed`);
            }
            assert.ok(!r.text.includes('contact-marker.invalid'), 'contact_url values never appear');
            for (const owner of OWNERS) assert.ok(!r.text.includes(owner), 'owner identities never appear');

            const oldItem = body.items.find((i) => i.id === older.id);
            assert.ok(oldItem, 'the older listing is present');
            assert.strictEqual(oldItem.title, older.title);
            assert.ok(oldItem.text.includes('Apartment'));
            assert.ok(oldItem.text.includes('1,200 EUR a month'));
            assert.ok(oldItem.text.includes('Lisbon, Lisboa, PT'));
            assert.ok(oldItem.text.includes('Quiet corner with plenty of light near the park.'), 'stored markup is cleaned to plain text');

            const middleItem = body.items.find((i) => i.id === middle.id);
            assert.strictEqual(middleItem.text, 'Room · 650 USD a week · Porto, Norte, PT · A calm room with a desk and a shared kitchen.');

            const hostileItem = body.items.find((i) => i.id === hostile.id);
            assert.ok(hostileItem, 'the hostile listing is present');
            assert.strictEqual(hostileItem.title, 'Hostile house', 'script content is stripped from the title');
            assert.strictEqual(hostileItem.text, 'House · 2,500 EUR a month · Berlin, Berlin, DE · Bright place. Keep plain text.');
            assert.ok(!HTML.test(`${hostileItem.title} ${hostileItem.text}`), 'no raw HTML or script survives');

            const page = await t.get(`/listings/${older.id}`);
            assert.strictEqual(page.status, 200, 'the canonical listing page path exists');
            assert.ok(page.text.includes(older.title));
        });

        await check('limit is respected and bad or oversized values clamp', async () => {
            const bodyOf = async (q) => {
                const r = await t.get(`${FEED_PATH}${q}`);
                assert.strictEqual(r.status, 200, r.text);
                return r.json();
            };
            const two = await bodyOf('?limit=2');
            assert.deepStrictEqual(Object.keys(two).sort(), ['generated_at', 'items', 'restored', 'site', 'site_name', 'withdrawn']);
            const itemIds = new Set(two.items.map((i) => i.id));
            assert.ok(Array.isArray(two.restored) && two.restored.every((i) => !itemIds.has(i.id)), 'tracked active history outside the page is restored without duplication');
            assert.deepStrictEqual(two.items.map((i) => i.id), feedIds.slice(0, 2));
            assert.deepStrictEqual((await bodyOf('?limit=0')).items.map((i) => i.id), feedIds.slice(0, 1));
            assert.deepStrictEqual((await bodyOf('?limit=-5')).items.map((i) => i.id), feedIds.slice(0, 1));
            assert.deepStrictEqual((await bodyOf('?limit=9999')).items.map((i) => i.id), feedIds);
            assert.deepStrictEqual((await bodyOf('?limit=nonsense')).items.map((i) => i.id), feedIds);
        });

        await check('CORS *, 60-second cache, ETag and If-None-Match 304', async () => {
            const r = await t.get(`${FEED_PATH}?limit=2`);
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=60');
            assert.match(r.headers.get('content-type'), /^application\/json; charset=utf-8$/i);
            assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
            const etag = r.headers.get('etag');
            assert.ok(etag && /^"[A-Za-z0-9_-]+"$/.test(etag), `unexpected etag ${etag}`);
            const again = await t.get(`${FEED_PATH}?limit=2`);
            assert.strictEqual(again.headers.get('etag'), etag, 'stable ETag between identical calls');
            const cached = await t.get(`${FEED_PATH}?limit=2`, { headers: { 'if-none-match': etag } });
            assert.strictEqual(cached.status, 304);
            assert.strictEqual(cached.text, '');
            assert.strictEqual((await t.get(`${FEED_PATH}?limit=2`, { headers: { 'if-none-match': `W/${etag}` } })).status, 304);
            assert.strictEqual((await t.get(`${FEED_PATH}?limit=2`, { headers: { 'if-none-match': '"stale"' } })).status, 200);
        });

        await check('invalid dates and titles are skipped, and missing created_at falls back to updated_at', async () => {
            const rawId = (n) => `rnt_${'0'.repeat(25)}${n}`;
            const goodId = rawId(1);
            const badDateId = rawId(2);
            const blankId = rawId(3);
            const insert = `INSERT INTO rent_listings
                (id, owner, kind, title, description, price, currency, period, city, region, country, neighbourhood, bedrooms, available_from, contact_url, state, report_count, created_at, updated_at, expires_at)
                VALUES ($1, $2, 'apartment', $3, 'Direct feed fixture.', 1000, 'EUR', 'month', 'Lisbon', '', 'PT', 'Alfama', 2, NULL, $4, 'active', 0, $5, $6, $7)`;
            const future = new Date(Date.parse(t.ctx.s.iso()) + 30 * 86_400_000).toISOString();
            const fallbackAt = new Date(Date.parse(t.ctx.s.iso()) - 86_400_000).toISOString();
            await t.ctx.s.db.query(insert, [goodId, `user:${lee.subject}`, 'Fallback Date Listing', CONTACT, 'not-a-date', fallbackAt, future]);
            await t.ctx.s.db.query(insert, [badDateId, `user:${lee.subject}`, 'Bad Date Secret', CONTACT, 'not-a-date', 'also-not-a-date', future]);
            await t.ctx.s.db.query(insert, [blankId, `user:${lee.subject}`, '<script>alert("x")</script>', CONTACT, fallbackAt, fallbackAt, future]);
            try {
                const r = await t.get(`${FEED_PATH}?limit=100`);
                assert.strictEqual(r.status, 200, r.text);
                const items = r.json().items;
                const good = items.find((i) => i.id === goodId);
                assert.ok(good, 'a listing without a usable created_at should use updated_at');
                assert.strictEqual(good.at, fallbackAt);
                assert.ok(!items.some((i) => i.id === badDateId), 'a listing with no valid date should be skipped');
                assert.ok(!items.some((i) => i.id === blankId), 'a listing whose title is empty after cleaning should be skipped');
                assert.ok(items.some((i) => i.id === older.id), 'a malformed row does not break the rest of the list');
                for (const item of items) assert.deepStrictEqual(normaliseItem(item, { origin: ORIGIN }), item);
            } finally {
                await t.ctx.s.db.query('DELETE FROM rent_listings WHERE id IN ($1, $2, $3)', [goodId, badDateId, blankId]);
            }
        });

        await check('a failing store answers 503 feed.unavailable instead of crashing', async () => {
            // Break the list read itself rather than renaming the table: hosted Postgres runs tests as a role that
            // does not own rent_listings, so DDL fails before the route is reached. The handler must turn a store
            // rejection into the shared feed-source 503.
            const many = t.ctx.s.db.many;
            t.ctx.s.db.many = async () => { throw new Error('feed store unavailable'); };
            try {
                const r = await t.get(FEED_PATH);
                assert.strictEqual(r.status, 503, r.text);
                assert.strictEqual(r.json().code, 'feed.unavailable');
                assert.strictEqual(r.headers.get('cache-control'), 'no-store');
                assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
            } finally {
                t.ctx.s.db.many = many;
            }
            const recovered = await t.get(FEED_PATH);
            assert.strictEqual(recovered.status, 200, recovered.text);
            assert.ok(Array.isArray(recovered.json().items), 'the feed recovers once the store answers again');
        });
    } finally { await t.close(); }
    done();
})();
