'use strict';
/**
 * Every page carries the openvibe-shared boost marker and self-starting script (plan T11), so a
 * same-site click swaps <main> in place without a reload. The marker names the layout's release,
 * which the app sets from openvibe-shared/release (a swap only happens between pages of the same
 * release; across a deploy it is a normal load), the boost tag names #main in data-main, and the
 * shared navbar's sign-in follows the current page through the {path} template.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const MARKER = /<meta name="ov-boost" content="(rent@[0-9A-Za-z._+-]{1,64})">/;
const BOOST = /<script src="\/shared\/boost\.js\?v=[0-9a-f]{12}" data-main="#main" defer><\/script>/;

(async () => {
    const t = await boot();
    const user = t.network.addUser('kim');
    const release = (await t.get('/release.json')).json().release;

    await check('every rendered page carries the ov-boost marker (the app\'s release) and the data-main boost script', async () => {
        for (const p of ['/', '/updates']) {
            const r = await t.get(p);
            assert.strictEqual(r.status, 200, p);
            const m = r.text.match(MARKER);
            assert.ok(m, `${p}: no ov-boost marker`);
            assert.strictEqual(m[1], `rent@${release}`, `${p}: the marker is not the app's release`);
            assert.match(r.text, BOOST, `${p}: no boost script with data-main`);
            assert.match(r.text, /<main id="main"/, `${p}: the page's main is not #main`);
        }
        const signedIn = await t.get('/updates', { as: user });
        assert.strictEqual(signedIn.status, 200);
        assert.match(signedIn.text, MARKER, '/updates signed in: no ov-boost marker');
        assert.match(signedIn.text, BOOST, '/updates signed in: no boost script');
    });

    await check('the home page head comes from openvibe-shared/shell with the same title, canonical, robots and JSON-LD', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200);
        const head = r.text.slice(0, r.text.indexOf('</head>'));
        assert.strictEqual((r.text.match(/<title>/g) || []).length, 1, 'exactly one <title>');
        assert.ok(head.includes('<title>OpenVibe.Rent: Apartments, Houses &amp; Rooms for Rent</title>'), 'home title');
        assert.ok(head.includes('<link rel="canonical" href="https://openvibe.rent/">'), 'canonical');
        assert.ok(head.includes('<meta name="robots" content="index, follow">'), 'robots');
        const ld = [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])['@type']);
        assert.deepStrictEqual(ld, ['WebSite', 'WebApplication', 'WebPage', 'ItemList', 'FAQPage', 'Organization'], 'the home JSON-LD (the largest cities\' rents and the questions shown on the page)');
        for (const tag of ['<meta property="og:title"', 'data-ov-icon="rent"', '/css/app.css?v=', '/shared/theme-loader.js', '/shared/navbar.js', '/shared/footer.js', '<meta name="referrer"']) {
            assert.ok(head.includes(tag), `head has ${tag}`);
        }
        assert.ok(r.text.includes('id="ov-footer"'), 'the server-rendered footer');
        assert.ok(r.text.includes('OpenVibeFooter.init(window.__OV_PAGE.footer)'), 'the footer is initialised');
    });

    await check('the navbar config uses the {path} login template, not the path baked in', async () => {
        const r = await t.get('/updates');
        assert.match(r.text, /"loginUrl":"\/auth\/login\?next=\{path\}"/);
        assert.ok(!/"loginUrl":"\/auth\/login\?next=%2F/.test(r.text), 'loginUrl still has the current path baked in');
    });

    await check('the home page shows the service name and the tagline server-side, with no local path', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        assert.match(r.headers.get('content-type'), /^text\/html/);
        assert.ok(r.text.includes('OpenVibe.Rent'), 'the service name is on the page');
        // The tagline is the hero's one heading (an eyebrow saying it again above it was left out).
        assert.ok(r.text.includes('<h1>Every rental site.<span class="sc-accent"> One search.</span></h1>'), 'the tagline is on the page');
        assert.ok(r.text.includes('/shared/showcase.css'), 'the showcase stylesheet');
        // Only the shared pieces the home draws: the kit's numbers, search and folds (kit.css), its cards and rails
        // (room.css); no Kit 2 file and no kit script (no menus on these cards; wide screens wrap the rails).
        assert.ok(/\/shared\/kit\.css\?v=/.test(r.text) && /\/shared\/room\.css\?v=/.test(r.text), 'kit.css and room.css');
        assert.ok(!/\/shared\/kit-data\.css|\/shared\/kit-web\.js|\/shared\/kit-data-web\.js/.test(r.text), 'nothing the home does not draw');
        assert.ok(r.text.includes('<dl class="ovk-stats"') && /<form class="ovk-find[ "]/.test(r.text), 'the numbers as one strip; the search as the kit\'s pill');
        // UI note #122 (12-08): the place keeps its own prompt (no rotating one), and the button says what it does on phones.
        assert.ok(r.text.includes('<input id="home-q" data-ov-trending="off" '), 'the place field keeps "City or ZIP"');
        assert.match(r.text, /<span class="home-go">Search every site<\/span><\/button>/, 'the button\'s word');
        assert.ok(!r.text.includes('/home/') && !r.text.includes('/mnt/'), 'no local filesystem path on the page');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
