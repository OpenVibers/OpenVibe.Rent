'use strict';
// RSS/Atom feeds for the newest active rental listings (seo.feedXml), ETag and 304, head links, llms Feeds line.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, post } = require('./helpers/rent');

const atomProblems = (xml) => {
    const out = [];
    if (!/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/.test(xml)) out.push('Atom root');
    for (const [name, re] of [['id', /<id>[^<]+<\/id>/], ['title', /<title>[^<]+<\/title>/], ['updated', /<updated>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z<\/updated>/], ['feed author', /<author><name>OpenVibe\.Rent<\/name><uri>https:\/\/openvibe\.rent\/<\/uri><\/author>/]]) {
        if (!re.test(xml)) out.push(name);
    }
    for (const entry of xml.match(/<entry>[\s\S]*?<\/entry>/g) || []) {
        for (const [name, re] of [['entry id', /<id>[^<]+<\/id>/], ['entry title', /<title>[^<]+<\/title>/], ['entry link', /<link href="https:\/\/openvibe\.rent\/listings\/rnt_[^"]+"\/>/], ['entry updated', /<updated>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z<\/updated>/]]) {
            if (!re.test(entry)) out.push(name);
        }
    }
    return out;
};

(async () => {
    const t = await boot();
    const kim = t.network.addUser('kim');
    try {
        await check('empty feed: valid Atom with a feed-level author and a stable ETag', async () => {
            const a = await t.get('/feed.atom');
            const b = await t.get('/feed.atom');
            assert.strictEqual(a.status, 200, a.text);
            assert.strictEqual(a.text, b.text, 'empty feed is byte-identical between calls');
            assert.deepStrictEqual(atomProblems(a.text), []);
            assert.strictEqual(a.headers.get('cache-control'), 'public, max-age=300');
            assert.strictEqual((await t.get('/feed.atom', { headers: { 'if-none-match': a.headers.get('etag') } })).status, 304);
            const rss = await t.get('/feed.xml');
            assert.strictEqual(rss.status, 200);
            assert.match(rss.headers.get('content-type'), /^application\/rss\+xml/);
            assert.ok(rss.text.includes('<rss version="2.0"') && !rss.text.includes('<item>'));
        });

        const active = await post(t, kim, { title: 'Sunny <script>alert("xss")</script> flat', description: 'Plenty of light near the park.', city: 'Lisbon', country: 'PT' });
        assert.strictEqual(active.status, 201, active.text);
        const hidden = await post(t, kim, { title: 'Hidden Room Secret', description: 'Should never be in a feed.', city: 'Lisbon', country: 'PT', kind: 'room' });
        assert.strictEqual(hidden.status, 201, hidden.text);
        const patch = await t.get(`/api/v1/listings/${hidden.json().id}`, { method: 'PATCH', as: kim, json: { state: 'hidden' }, headers: SAME });
        assert.strictEqual(patch.status, 200, patch.text);
        const expired = await post(t, kim, { title: 'Expired Listing Secret', description: 'Gone now.', city: 'Porto', country: 'PT', kind: 'house' });
        assert.strictEqual(expired.status, 201, expired.text);
        await t.ctx.s.db.query("UPDATE rent_listings SET state = 'expired' WHERE id = $1", [expired.json().id]);

        await check('RSS and Atom list active listings only, with validators and head links', async () => {
            const rss = await t.get('/feed.xml');
            assert.strictEqual(rss.status, 200, rss.text);
            assert.match(rss.headers.get('content-type'), /^application\/rss\+xml/);
            assert.strictEqual(rss.headers.get('cache-control'), 'public, max-age=300');
            assert.ok(rss.headers.get('etag'));
            assert.ok(rss.text.includes('<rss version="2.0"') && rss.text.includes('<lastBuildDate>'));
            assert.ok(rss.text.includes('Sunny &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; flat'), 'escaped active listing');
            assert.ok(rss.text.includes(`https://openvibe.rent/listings/${active.json().id}`));
            assert.ok(!rss.text.includes('Hidden Room Secret') && !rss.text.includes('Expired Listing Secret'), 'hidden and expired listings stay out');
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': rss.headers.get('etag') } })).status, 304);
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': '"stale"' } })).status, 200);

            const atom = await t.get('/feed.atom');
            assert.strictEqual(atom.status, 200, atom.text);
            assert.match(atom.headers.get('content-type'), /^application\/atom\+xml/);
            assert.deepStrictEqual(atomProblems(atom.text), []);
            assert.ok(atom.text.includes('Sunny &lt;script&gt;') && !atom.text.includes('<script>alert'));
            assert.ok(!atom.text.includes('Hidden Room Secret') && !atom.text.includes('Expired Listing Secret'));
            assert.strictEqual((await t.get('/feed.atom', { headers: { 'if-none-match': atom.headers.get('etag') } })).status, 304);
        });

        await check('active-state listings past their deadline never reach the feed before the sweep', async () => {
            const now = t.ctx.s.iso();
            const past = new Date(Date.parse(now) - 60_000).toISOString();
            const future = new Date(Date.parse(now) + 30 * 86_400_000).toISOString();
            const owner = `user:${kim.subject}`;
            for (let i = 0; i < 50; i++) {
                await t.ctx.s.db.query(
                    `INSERT INTO rent_listings (id, owner, kind, title, description, price, currency, period, city, region, country, neighbourhood, bedrooms, available_from, contact_url, state, report_count, created_at, updated_at, expires_at)
                     VALUES ($1, $2, 'apartment', $3, 'Live for the feed limit test.', 1000, 'EUR', 'month', 'Lisbon', '', 'PT', 'Alfama', 2, NULL, 'https://example.com/rent', 'active', 0, $4, $4, $5)`,
                    [`rnt_A${String(i).padStart(4, '0')}`, owner, `Feed live ${i}`, now, future]);
            }
            await t.ctx.s.db.query(
                `INSERT INTO rent_listings (id, owner, kind, title, description, price, currency, period, city, region, country, neighbourhood, bedrooms, available_from, contact_url, state, report_count, created_at, updated_at, expires_at)
                 VALUES ($1, $2, 'apartment', $3, 'Past deadline but not swept yet.', 1000, 'EUR', 'month', 'Lisbon', '', 'PT', 'Alfama', 2, NULL, 'https://example.com/rent', 'active', 0, $4, $4, $5)`,
                ['rnt_Z0000', owner, 'Expired Active Secret', now, past]);
            const feed = await t.get('/feed.xml');
            assert.strictEqual(feed.status, 200, feed.text);
            assert.ok(!feed.text.includes('Expired Active Secret'), 'the newest active row past its deadline is filtered before LIMIT');
            assert.strictEqual((feed.text.match(/<item>/g) || []).length, 50, 'the 50 newest live listings fill the feed');
            assert.ok(feed.text.includes('Feed live 0'), 'the older live listing past the would-be limit is present');
        });

        await check('head links on home and listings, and llms.txt Feeds line', async () => {
            for (const path of ['/', '/listings']) {
                const page = await t.get(path);
                assert.strictEqual(page.status, 200, path);
                assert.ok(page.text.includes('type="application/rss+xml"') && page.text.includes('href="/feed.xml"'), `${path}: RSS link`);
                assert.ok(page.text.includes('type="application/atom+xml"') && page.text.includes('href="/feed.atom"'), `${path}: Atom link`);
            }
            const llms = await t.get('/llms.txt');
            assert.ok(llms.text.includes('https://openvibe.rent/feed.xml'));
            assert.ok(llms.text.includes('https://openvibe.rent/feed.atom'));
            assert.ok(/Feeds/.test(llms.text));
        });
    } finally { await t.close(); }
    done();
})();
