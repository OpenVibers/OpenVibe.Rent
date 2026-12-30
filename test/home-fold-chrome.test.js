'use strict';
// The home draws the network's 61 sites (showcase.network, 1,100 elements far below the first screen) when the reader gets
// near them (server/http/pages.js fold: true, openvibe-shared docs/fold.md). The served HTML is whole: <main> is the fold's
// root for / only and the network section is its block; nothing above it is one, and no other page folds. In real Chrome at
// 390 (touch), 768 and 1280: the block is folded at the load and its insides are not styled; a hard swipe to the bottom
// shows it folded in two frames at most; the page shifts no more than the same page unfolded as it loads, never scrolls
// sideways, keeps the block's place for the next visit, and is not folded on a reload. A link to a #section inside the
// block opens it and goes there, an address with one never folds, and a Boost move to the home opens it.
//   node test/home-fold-chrome.test.js
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const shared = require('openvibe-shared/serve');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');

// test/helpers/boot.js keeps console.* for itself: what this file says goes straight out.
const say = (line) => process.stdout.write(`${line}\n`);

const STATE = `(() => {
    const b = document.querySelector('[data-ov-fold-root] [data-ov-fold="network"]'), r = b.getBoundingClientRect();
    return { folding: document.documentElement.hasAttribute('data-ov-folding'), vh: innerHeight, top: r.top + scrollY, height: r.height,
        open: !document.documentElement.hasAttribute('data-ov-folding') || b.hasAttribute('data-ov-open'),
        shown: [...b.children].some((c) => getComputedStyle(c).display !== 'none'), cls: Math.round(window.__cls * 1000) / 1000,
        wide: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        kept: (() => { try { return JSON.parse(localStorage.getItem('ov_fold') || '{}')['/'] || null; } catch { return null; } })() };
})()`;
const WATCH = `(() => { window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); })()`;
// Every frame of a swipe: a folded block on the screen.
const SAMPLE = `(() => { window.__seen = []; window.__frames = 0; window.__sampling = true;
    const tick = () => { if (!window.__sampling) return; window.__frames++;
        for (const b of document.querySelectorAll('[data-ov-fold-root] [data-ov-fold]:not([data-ov-open])')) { const r = b.getBoundingClientRect(); if (document.documentElement.hasAttribute('data-ov-folding') && r.height && r.top < innerHeight && r.bottom > 0) window.__seen.push(Math.round(scrollY)); }
        requestAnimationFrame(tick); };
    requestAnimationFrame(tick); })()`;
const frame = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';

(async () => {
    const t = await boot();
    let html, other;
    try {
        html = (await t.get('/')).text;
        other = (await t.get('/in')).text;
    } finally { await t.close(); }

    // The served HTML: the root on <main> for / only, the network section its block, everything still there.
    assert.match(html, /<main id="main" class="page" data-ov-fold-root="\/">/, 'the home names <main> its fold root, for / only');
    const blocks = (html.match(/data-ov-fold="[a-z0-9-]+"/g) || []).map((m) => m.slice(14, -1));
    assert.deepEqual(blocks.filter((b) => !['ov-shipped', 'ov-footer'].includes(b)), ['network'], 'the network is the home\'s one block of its own');
    assert.match(html, /<section data-ov-fold="network" class="sc-sec sc-network sc-onenet"/, 'the block is the network section');
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    const above = main.slice(0, main.indexOf('data-ov-fold="network"'));
    for (const part of ['class="sc-hero', 'class="ovk-stats', 'home-cities', 'id="places"', 'id="h-faq"']) assert.ok(above.includes(part), `${part} is above the block, never folded`);
    assert.ok((html.match(/class="sc-onenet-site"/g) || []).length >= 50, 'every site of the network is in the HTML');
    const line = `<script src="${shared.url('ov-fold-first.js')}"></script>`;
    const head = html.slice(0, html.indexOf('</head>'));
    assert.ok(head.includes(line) && head.indexOf(line) > head.lastIndexOf('rel="stylesheet"'), 'the head line comes after the stylesheets, in <head>, not deferred');
    assert.ok(html.includes("addEventListener('ov:boost:load', function () { if (window.OVFold) OVFold.openAll(); })"), 'a Boost move opens what is folded');
    assert.ok(!other.includes('data-ov-fold-root="/') && !/<main[^>]*data-ov-fold-root/.test(other), 'another page is no fold root');
    if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
        if (process.env.OV_REQUIRE_BROWSER === '1') throw new Error('home-fold-chrome requires Chrome');
        say('home-fold-chrome: browser part skipped (no Chrome)');
        return;
    }

    const serve = (page) => {
        const app = express();
        app.get('/', (_req, res) => res.type('html').send(page));
        app.use('/shared', shared.handler());
        app.use(express.static(path.join(__dirname, '..', 'public')));
        return new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); s.once('error', reject); });
    };
    const folded = await serve(html), unfolded = await serve(html.replace(line, ''));
    const url = (s, rest = '') => `http://127.0.0.1:${s.address().port}/${rest}`;
    const b = await h.launch({ tmpDir: process.env.TMPDIR });
    try {
        for (const width of [390, 768, 1280]) {
            const where = `${width}px`, height = width < 700 ? 844 : 900;
            const tab = async () => {
                const p = await h.openPage(b, await b.newContext(), { width, height, block: ['https://*', 'ws://*', 'wss://*'] });
                if (width < 700) await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
                await p.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
                return p;
            };
            // A load, then a hard swipe to the bottom at 6000 px/s (the part reads the scroll's speed, whatever moves it).
            const visit = async (p, to) => {
                await p.goto(to, { maxMs: 20000 });
                const loaded = await p.evaluate(STATE);
                await p.evaluate(SAMPLE);
                const total = await p.evaluate('document.documentElement.scrollHeight');
                await p.send('Input.synthesizeScrollGesture', { x: Math.round(width / 2), y: Math.round(height * 0.7), yDistance: -total, speed: 6000 }, 30000);
                await p.evaluate(frame);
                const swipe = await p.evaluate('(() => { window.__sampling = false; return { seen: window.__seen, frames: window.__frames, y: scrollY }; })()');
                return { loaded, swipe, after: await p.evaluate(STATE) };
            };
            const p = await tab();
            try {
                const { loaded: s, swipe, after } = await visit(p, url(folded));
                assert.equal(s.folding, true, `${where}: a fresh visit folds`);
                assert.ok(s.top > s.vh * 2, `${where}: the network starts far below the first screen (top ${Math.round(s.top)})`);
                assert.ok(!s.open && !s.shown, `${where}: the network is folded at the load and its insides are not styled`);
                assert.equal(s.wide, false, `${where}: no sideways scroll`);
                assert.ok(swipe.frames >= 5 && swipe.y > 1000, `${where}: the swipe ran (${swipe.frames} frames, at ${swipe.y})`);
                // Two frames at most, as on OpenVibe.Network and OpenVibe.Live: a loaded machine draws one now and then.
                assert.ok(swipe.seen.length <= 2, `${where}: a hard swipe never shows the folded block: ${swipe.seen}`);
                assert.ok(after.open && after.shown, `${where}: the block passed is open`);
                assert.equal(after.wide, false, `${where}: no sideways scroll once open`);

                // The same page unfolded: the folded page shifts no more as it loads.
                const q = await tab();
                let plain;
                try { await q.goto(url(unfolded), { maxMs: 20000 }); plain = await q.evaluate(STATE); } finally { await q.close(); }
                assert.equal(plain.folding, false);
                assert.ok(s.cls <= plain.cls + 0.005, `${where}: layout shift at the load ${s.cls} folded, ${plain.cls} unfolded`);
                // The first-visit place (home.css) is about the height it takes open, so the page is as long folded.
                assert.ok(Math.abs(s.height - plain.height) <= 120, `${where}: the first-visit place is about the open height (${Math.round(s.height)} folded, ${Math.round(plain.height)} open)`);

                // Leaving keeps the block's place, and the next visit takes it.
                const next = (await visit(p, url(folded))).loaded;
                const mine = (next.kept || {})[`w${width}`];
                assert.ok(next.folding && mine && mine.network, `${where}: the block's place is kept for the next visit (${JSON.stringify(next.kept)})`);
                if (!next.open) assert.ok(Math.abs(next.height - mine.network[0]) <= 1, `${where}: folded again, it takes the place it took open (${Math.round(next.height)}, ${mine.network[0]})`);
                await p.send('Page.reload');
                await h.eventually(async () => assert.equal(await p.evaluate('document.readyState'), 'complete'), { timeout: 15000 });
                const again = await p.evaluate(STATE);
                assert.ok(!again.folding && again.shown, `${where}: a reload is not folded`);
                say(`home-fold-chrome ${where}: ok (network at ${Math.round(s.top)} of a ${s.vh} px screen, folded in ${Math.round(s.height)} px of ${Math.round(plain.height)}; swipe ${swipe.frames} frames, folded in ${swipe.seen.length}; shift at load ${s.cls} vs ${plain.cls} unfolded)`);
            } finally { await p.close(); }
        }

        // A link to a #section inside the folded block opens it and goes there; an address with one never folds; a Boost
        // move to the home (a new <main> nobody watches) opens what is folded. At 390, where the network's own fold is closed
        // too: the browser opens that one as it goes to the link.
        const p = await h.openPage(b, await b.newContext(), { width: 390, height: 844, block: ['https://*', 'ws://*', 'wss://*'] });
        try {
            const target = "document.getElementById('sc-onenet-g-play')";
            const inView = `(() => { const r = ${target}.getBoundingClientRect(); return r.height > 0 && r.top < innerHeight && r.bottom > 0; })()`;
            await p.goto(url(folded), { maxMs: 20000 });
            assert.equal((await p.evaluate(STATE)).open, false, 'jump: folded before the link');
            await p.evaluate(`(() => { const a = document.createElement('a'); a.href = '#sc-onenet-g-play'; a.textContent = 'Play'; document.querySelector('.sc-hero').prepend(a); a.click(); })()`);
            await h.eventually(async () => assert.ok((await p.evaluate(STATE)).shown && await p.evaluate(inView), 'jump: a link to a #section inside the block opens it and shows it'), { timeout: 5000 });
            await p.goto('about:blank', { maxMs: 5000 });
            await p.goto(url(folded, '#sc-onenet-g-play'), { maxMs: 20000 });
            assert.equal((await p.evaluate(STATE)).folding, false, 'an address with a #section never folds');
            assert.ok(await p.evaluate(inView), 'an address with a #section shows it');

            await p.goto(url(folded), { maxMs: 20000 });
            assert.equal((await p.evaluate(STATE)).open, false, 'boost: folded before the move');
            await p.evaluate("document.dispatchEvent(new CustomEvent('ov:boost:load'))");
            assert.equal((await p.evaluate(STATE)).shown, true, 'boost: a move to the home opens the block');
            say('home-fold-chrome links and boost: ok');
        } finally { await p.close(); }
    } finally {
        await b.close();
        folded.close(); unfolded.close();
    }
    say('home-fold-chrome: ok');
})().then(() => process.exit(0), (e) => { process.stderr.write(`${e.stack || e}\n`); process.exit(1); });
