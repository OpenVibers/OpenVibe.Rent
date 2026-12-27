'use strict';

const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');
const cities = require('../server/aggregate/cities');
const { SITES } = require('../server/aggregate/everywhere');
const { NATIONAL, METROS } = require('../server/housing/rent-cpi');
const card = (text, id) => text.match(new RegExp('<article id="' + id + '"[^>]*>([\\s\\S]*?)</article>'))?.[1] || '';

(async () => {
    const t = await boot();
    try {
        await check('Rent sources separates measured datasets and distinguishes no rows from no evidence', async () => {
            const response = await t.get('/sources');
            assert.equal(response.status, 200, 'Rent /sources must answer on its own host');
            for (const id of ['census', 'hud', 'bls']) {
                const section = card(response.text, id);
                for (const term of ['Method', 'Covers', 'Source']) assert.ok(section.includes('<dt>' + term + '</dt>'), id + ': ' + term);
            }
            const withRent = cities.cities.filter((city) => city.rent.all != null);
            assert.ok(card(response.text, 'census').includes(withRent.length.toLocaleString('en-US') + ' cities with an overall median gross rent'));
            assert.ok(card(response.text, 'census').includes(cities.SOURCE.years));
            assert.match(card(response.text, 'hud'), /No HUD rent areas are stored here yet/);
            assert.match(card(response.text, 'bls'), /No BLS rent index points are stored here yet/);

            await t.ctx.s.db.query("INSERT INTO rent_fmr_areas (code,item_id,revision,name,fmr_0br,retrieved_at) VALUES ('example','fixture',1,'Fixture',100,'2026-08-01')");
            const put = (series, period, item) => t.ctx.s.db.query('INSERT INTO rent_cpi_points (series_id,year,period,value,item_id,revision,retrieved_at) VALUES ($1,2025,$2,101,$3,1,$4)', [series, period, item, '2026-08-01']);
            await put(METROS[0].series, 'M01', 'one');
            await put(METROS[0].series, 'M02', 'two');
            let rsp = await t.get('/sources');
            assert.match(card(rsp.text, 'hud'), /1 HUD rent area stored/);
            assert.match(card(rsp.text, 'bls'), /2 monthly observations.*1 metro series.*national series not loaded/s);
            await put(NATIONAL.series, 'M01', 'three');
            rsp = await t.get('/sources');
            assert.match(card(rsp.text, 'bls'), /3 monthly observations.*1 metro series.*national series loaded/s);
            assert.match(rsp.headers.get('cache-control'), /max-age=300/);

            const db = t.ctx.s.db, saved = db.maybe;
            try {
                for (const [table, id, sibling] of [['rent_fmr_areas', 'hud', 'bls'], ['rent_cpi_points', 'bls', 'hud']]) {
                    db.maybe = (sql, values) => sql.includes('FROM ' + table) ? Promise.reject(new Error('fixture unavailable')) : saved(sql, values);
                    const failed = await t.get('/sources');
                    assert.equal(failed.status, 200);
                    assert.match(card(failed.text, id), /Could not check coverage/);
                    assert.doesNotMatch(card(failed.text, sibling), /Could not check coverage/);
                    assert.doesNotMatch(failed.headers.get('cache-control') || '', /public|max-age=300/);
                }
            } finally { db.maybe = saved; }
        });
        await check('every rental search site has its own dated deep-link check, including blocked checks', async () => {
            const { text } = await t.get('/sources');
            assert.equal(SITES.length, 19);
            const blocked = new Set(['zillow', 'apartments', 'hotpads', 'trulia', 'realtor', 'loopnet']);
            for (const site of SITES) {
                const entry = text.match(new RegExp('<li id="site-' + site.id + '">([\\s\\S]*?)</li>'))?.[1];
                assert.ok(entry && entry.includes(site.name) && entry.includes('Deep link'), site.name);
                assert.match(entry, blocked.has(site.id) ? /blocked automated checks/ : /Browser-checked URL pattern/);
            }
            assert.ok(text.includes('2026-10-15') && text.includes('not a live availability check'));
            assert.ok((await t.get('/everywhere')).text.includes('href="/sources#site-links"'));
            assert.ok((await t.get('/in/tx/austin')).text.includes('href="/sources"'));
            assert.ok((await t.get('/')).text.includes('href="/sources#site-links"'));
            assert.ok((await t.get('/sitemap.xml')).text.includes('https://openvibe.rent/sources'));
            const md = await t.get('/sources.md');
            assert.equal(md.status, 200);
            assert.match(md.text, /BLS rent index/);
        });
    } finally { await t.close(); }
    done();
})();
