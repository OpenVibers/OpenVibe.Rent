'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');

if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
    console.log('rent-sources-chrome: skipped (no Chrome)');
    process.exit(0);
}

(async () => {
    const t = await boot();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rent-sources-'));
    let browser;
    try {
        browser = await h.launch({ tmpDir: tmp });
        for (const width of [390, 1280]) for (const theme of ['paper', 'vibe']) {
            const context = await browser.newContext();
            const p = await h.openPage(browser, context, { width, height: 844, block: ['https://*', 'ws://*', 'wss://*'] });
            try {
                await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme === 'paper' ? 'light' : 'dark' }] });
                await p.goto(t.base + '/sources', { maxMs: 10000 });
                const result = JSON.parse(await p.evaluate(`(() => {
                    document.documentElement.dataset.theme = ${JSON.stringify(theme)};
                    const links = [...document.querySelectorAll('.rent-sources a')];
                    links[0].focus();
                    const within = el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; };
                    return JSON.stringify({ headings: document.querySelectorAll('.rent-sources article h3').length,
                        rows: document.querySelectorAll('.rent-source-sites li').length,
                        width: document.documentElement.scrollWidth,
                        targets: links.every(el => el.getBoundingClientRect().height >= 44 && within(el)),
                        on: document.activeElement === links[0],
                        fit: [...document.querySelectorAll('.rent-sources article,.rent-source-sites li')].every(within) });
                })()`));
                assert.equal(result.headings, 3); assert.equal(result.rows, 19);
                assert.ok(result.width <= width + 1 && result.fit && result.targets && result.on, JSON.stringify({ width, theme, result }));
                await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
                await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
                assert.ok(await p.evaluate("document.activeElement === document.querySelector('#hud a')"), 'Tab advances from Census to HUD');
                if (width === 390) {
                    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
                    const pos = JSON.parse(await p.evaluate(`(() => {
                        const link = document.querySelector('.rent-sources a[href="/everywhere"]');
                        link.scrollIntoView({ block: 'center' }); const r = link.getBoundingClientRect();
                        return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
                    })()`));
                    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pos] });
                    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    let opened = false;
                    for (let i = 0; i < 40; i++) {
                        if (await p.evaluate("location.pathname === '/everywhere'").catch(() => false)) { opened = true; break; }
                        await new Promise((resolve) => setTimeout(resolve, 50));
                    }
                    assert.ok(opened, 'touch opens the local rental-site search');
                }
                process.stdout.write(`rent-sources-chrome: ${width}px ${theme}, coverage rows, fit, keyboard and targets pass\n`);
            } finally { await p.close(); }
        }
    } finally {
        if (browser) await browser.close();
        await t.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
})().catch((err) => { process.stderr.write(err.stack + '\n'); process.exit(1); });
