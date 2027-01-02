'use strict';
// Size budgets for openvibe.rent's home page (roadmap WS-T task 1, openvibe-shared/perf-budget): the
// server as it runs (a fresh database), measured without a browser. Budgets sit about 10% above the
// 2026-10-08 measurement (see below); raising one is a decision to state in the commit.
//   node test/perf-budget.test.js
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { measure, check, format } = require('openvibe-shared/perf-budget');

// Budgets are set from the numbers measured on 2026-10-08 (the real ones, fresh database), rounded up with about 10%
// headroom; file counts are the measured counts and external files stay at 0.
//
// Raised on 2026-10-08 for the product's home page: it is no longer the skeleton's, so the measurement moved from
// 24.9/6.2 KB to 28.4/6.5 KB (search box, latest listings, how it works, where the listings come from, cta). The
// budget keeps the same ~10% headroom over the new measurement; the other lines are unchanged.
// Raised on 2026-10-22 for the curated home (the owner's "rich content on the home page"): counts, the kinds, the 12
// largest cities' rents, the cheapest and dearest big cities, every state, every site searched, HUD links, Homes, the
// product's questions, and ItemList + FAQPage JSON-LD. Measured 49.3/10.8 KB HTML and 25.5/5.9 KB CSS with one more
// file (css/home.css); the budgets keep about 10% headroom over that.
// Raised on 2026-10-29 for the short home (a taste and a door: the search first, rails, folds, a launcher; 14.6 -> 4.2
// screens at 390 px): the shared kit's stylesheets (kit.css, room.css) and their markup, measured 62.2 KB HTML and
// 78.3/17.4 KB CSS in 5 files; the budgets keep about 10% headroom over that.
const BUDGETS = {
    htmlRawKB: 102, // 102 openvibe-shared v4.531.0 (2026-12-26: measured 101.6, raised by pin-bump from 100.5); 100.5 openvibe-shared v4.515.0 (2026-12-24: measured 100.1, raised by pin-bump from 100); 100 openvibe-shared v4.492.0 (2026-12-23: measured 99.9, raised by pin-bump from 99); 99 openvibe-shared v4.479.0 (2026-12-21: measured 98.8, raised by pin-bump from 96); 96 openvibe-shared v4.422.0 (2026-12-13: measured 95.7, raised by pin-bump from 93); 93 openvibe-shared v4.405.0 (2026-12-11: measured 92.6, raised by pin-bump from 92); 92 openvibe-shared v4.391.0 (2026-12-10: measured 91.6, raised by pin-bump from 91.5); 91.5 openvibe-shared v4.345.0 (2026-11-28: measured 91.2, raised by pin-bump from 91); 91 openvibe-shared v4.336.0 (2026-11-21: measured 90.8, raised by pin-bump from 90); 90 openvibe-shared v4.295.0 (2026-11-17: measured 90, raised by pin-bump from 84.5); 84.5 the network section wrapped in its fold (2026-11-14: CI measured 83.8); 83.5 openvibe-shared v4.256.0 (2026-11-14: measured 83.4, raised by pin-bump from 68); 62.2 the short home (2026-10-29): the kit's cards (an icon each), folds and search pill around the same cities, states and sites, now folded; 55.4 openvibe-shared 4.15 footer: the compact footer opens into the whole one, and the pulse line; 49.3 on 2026-10-22 (the curated home); 31.0 before
    htmlBrotliKB: 17.5, // 17.5 openvibe-shared v4.531.0 (2026-12-26: measured 17.2, raised by pin-bump from 17); 17 openvibe-shared v4.479.0 (2026-12-21: measured 16.8, raised by pin-bump from 16.5); 16.5 openvibe-shared v4.422.0 (2026-12-13: measured 16.3, raised by pin-bump from 16); 16 openvibe-shared v4.357.0 (2026-11-30: measured 15.6, raised by pin-bump from 15.5); 15.5 openvibe-shared v4.295.0 (2026-11-17: measured 15.3, raised by pin-bump from 15); 15 openvibe-shared v4.256.0 (2026-11-14: measured 14.7, raised by pin-bump from 14); 12.1 openvibe-shared 4.15 footer: the compact footer opens into the whole one, and the pulse line; 10.8 on 2026-10-22; 8.1 on 2026-10-16 (Rent by city: the largest cities' rents where an empty "posted here" was); 7.4 before
    jsFiles: 7, // 7 openvibe-shared v4.583.0 (2026-12-30: measured 7, raised by pin-bump from 6); 6 openvibe-shared v4.576.0 (2026-12-29: measured 6, raised by pin-bump from 5); 5 (theme-loader, web-runtime, navbar, footer, boost: openvibe-shared/shell)
    jsRawKB: 394.5, // 394.5: measured 394.1 with openvibe-shared 4.197.0 (2026-11-10: the menu's row of places, the You tab's row, the Sign in mark, the tooltip); 393: measured 392.5 with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 376.7: measured 368.7 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    jsBrotliKB: 94, // 94: measured 93.7 KB brotli with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 89.8: measured 89.7 KB brotli with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 89.5: measured 87.5 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssFiles: 8, // 8 openvibe-shared v4.576.0 (2026-12-29: measured 8, raised by pin-bump from 6); 6 openvibe-shared v4.547.0 (2026-12-27: measured 6, raised by pin-bump from 5); 5 the short home (2026-10-29): + /shared/kit.css (numbers strip, search pill, folds) and /shared/room.css (cards, rails); 3 (app.css, the cached /shared/showcase.css, css/home.css)
    cssRawKB: 200.5, // 200.5 openvibe-shared v4.604.0 (2027-01-02: measured 200.1, raised by pin-bump from 200); 200 openvibe-shared v4.600.0 (2027-01-01: measured 199.9, raised by pin-bump from 199.5); 199.5 openvibe-shared v4.598.0 (2027-01-01: measured 199.1, raised by pin-bump from 199); 199 openvibe-shared v4.583.0 (2026-12-30: measured 198.7, raised by pin-bump from 198.5); 198.5 openvibe-shared v4.576.0 (2026-12-29: measured 198.2, raised by pin-bump from 189); 189 openvibe-shared v4.567.0 (2026-12-29: measured 189, raised by pin-bump from 188.5); 188.5 openvibe-shared v4.559.0 (2026-12-28: measured 188.2, raised by pin-bump from 186.5); 186.5 openvibe-shared v4.556.0 (2026-12-28: measured 186.3, raised by pin-bump from 186); 186 openvibe-shared v4.549.0 (2026-12-27: measured 185.8, raised by pin-bump from 185); 185 openvibe-shared v4.547.0 (2026-12-27: measured 184.8, raised by pin-bump from 158.5); 158.5 views on every listing (2026-12-26: the count places, measured 158.2 with openvibe-shared v4.531.0, from 158); 158 openvibe-shared v4.518.0 (2026-12-25: measured 157.7, raised by pin-bump from 157.5); 157.5 openvibe-shared v4.515.0 (2026-12-24: measured 157.3, raised by pin-bump from 156.5); 156.5 openvibe-shared v4.476.0 (2026-12-20: measured 156.4, raised by pin-bump from 154.5); 154.5 (2026-12-16: the home search focus ring, note #2109, on top of the 4.459.0 pin; measured 153.7 each); 154 openvibe-shared v4.459.0 (2026-12-17: measured 153.7, raised by pin-bump from 153.5); 153.5 (2026-12-16: measured 153.3, softer status pills, from 153); 153 openvibe-shared v4.444.0 (2026-12-16: measured 153, raised by pin-bump from 152.5); 152.5 openvibe-shared v4.434.0 (2026-12-14: measured 152.2, raised by pin-bump from 147.5); 147.5 openvibe-shared v4.388.0 (2026-12-10: measured 147.1, raised by pin-bump from 147); 147 openvibe-shared v4.386.0 (2026-12-09: measured 146.8, raised by pin-bump from 146.5); 146.5 the calculators side by side on a desktop (2026-12-09: measured 146, UI notes #124 #127); 145.5 the front-page search on phones (2026-12-09: measured 144.8, UI note #122); 144.5 Homes search Looking for row (2026-12-09: measured 143.6, UI note #125); 143.5 openvibe-shared v4.366.1 (2026-12-06: measured 143.3, raised by pin-bump from 141.5); 141.5 openvibe-shared v4.351.0 (2026-11-29: measured 141.1, raised by pin-bump from 141); 141 openvibe-shared v4.345.0 (2026-11-28: measured 140.7, raised by pin-bump from 140.5); 140.5 openvibe-shared v4.295.0 (2026-11-17: measured 140.1, raised by pin-bump from 133); 133 openvibe-shared v4.285.0 (2026-11-16: measured 132.8, raised by pin-bump from 131.5); 131.5 openvibe-shared v4.284.0 (2026-11-16: measured 131.4, raised by pin-bump from 129); 129 openvibe-shared v4.259.0 (2026-11-15: measured 128.6, raised by pin-bump from 128.5); 128.5 openvibe-shared v4.256.0 (2026-11-14: measured 128.4, raised by pin-bump from 127.5); 127.5 openvibe-shared v4.249.0 (2026-11-14: measured 127.1, raised by pin-bump from 125.5); 125.5 openvibe-shared v4.248.0 (2026-11-14: measured 125.2, raised by pin-bump from 124.9); 124.9: measured 119.9 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssBrotliKB: 38, // 38 openvibe-shared v4.576.0 (2026-12-29: measured 37.6, raised by pin-bump from 35.5); 35.5 openvibe-shared v4.559.0 (2026-12-28: measured 35.2, raised by pin-bump from 35); 35 openvibe-shared v4.547.0 (2026-12-27: measured 34.6, raised by pin-bump from 30); 30 openvibe-shared v4.515.0 (2026-12-24: measured 29.6, raised by pin-bump from 29.5); 29.5 (2026-12-16: measured 29.1, softer status pills, from 29); 29 openvibe-shared v4.434.0 (2026-12-14: measured 28.9, raised by pin-bump from 28.5); 28.5: measured 28.1 with the calculators side by side (2026-12-09, UI notes #124 #127); 28.0: measured 27.9 with openvibe-shared 4.197.0 (2026-11-10: the menu's row of places, the You tab's row, the Sign in mark, the tooltip); 27.8: measured 26.6 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    externalFiles: 0,   // 0
};

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

(async () => {
    // A database of its own (not the shared dev PGlite in data/pglite, and not whatever the caller's
    // DATABASE_URL names), so the measurement is the server on a fresh database and the run leaves nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-budget-'));
    const pgliteDir = path.join(dir, 'pglite');
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test',
            DATABASE_URL: '', DATABASE_DIRECT_URL: '', VALKEY_URL: '', RENT_PGLITE_DIR: pgliteDir,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const base = `http://127.0.0.1:${port}`;
    try {
        let up = false;
        for (let i = 0; i < 600 && !up; i++) {
            up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
            if (!up) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(up, `the server did not start:\n${stderr}`);
        assert.ok(fs.existsSync(pgliteDir), 'the server did not use the isolated database (RENT_PGLITE_DIR)');
        const m = await measure({ base });
        const over = check(m, BUDGETS);
        assert.deepStrictEqual(over, [], format(m, over));
        console.log(format(m));
        console.log('perf budget: all checks passed');
    } finally {
        child.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
