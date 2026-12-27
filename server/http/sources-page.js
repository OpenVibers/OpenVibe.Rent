'use strict';

const cache = require('openvibe-shared/cache-policy');
const { html } = require('../render/html');
const cities = require('../aggregate/cities');
const { SITES, KIND_TEXT } = require('../aggregate/everywhere');
const { HUD_URL } = require('../housing/fair-market-rents');
const { BLS_URL, NATIONAL, METROS, NOTE } = require('../housing/rent-cpi');

const n = (count) => Number(count).toLocaleString('en-US');
const countOf = (count, noun) => n(count) + ' ' + noun + (Number(count) === 1 ? '' : 's');
const series = [NATIONAL, ...METROS].map((entry) => entry.series);
const measured = cities.cities.filter((city) => city.rent.all != null);
const states = new Set(measured.map((city) => city.state)).size;

// Read stored data only. A failed read is not empty coverage and does not hide a healthy sibling.
async function coverage(db, sql, params = []) {
    try { return await db.maybe(sql, params); } catch { return null; }
}
const unavailable = 'Could not check coverage just now. Try again later.';
const card = (id, title, method, covers, source) => html`<article id="${id}" class="homes-card"><h3>${title}</h3><dl class="src-list">
<div class="src-row"><dt>Method</dt><dd>${method}</dd></div>
<div class="src-row"><dt>Covers</dt><dd>${covers}</dd></div>
<div class="src-row"><dt>Source</dt><dd>${source}</dd></div></dl></article>`;

function mountRentSources(r, { s, page }) {
    r.get('/sources', async (req, res) => {
        const [hud, bls] = await Promise.all([
            coverage(s.db, 'SELECT COUNT(*) AS areas FROM rent_fmr_areas'),
            coverage(s.db, `SELECT COUNT(*) AS points, COUNT(DISTINCT series_id) FILTER (WHERE series_id <> $1) AS metros,
                COUNT(*) FILTER (WHERE series_id = $1) AS national FROM rent_cpi_points WHERE series_id = ANY($2::text[])`, [NATIONAL.series, series]),
        ]);
        const hudText = !hud ? unavailable : Number(hud.areas) === 0 ? 'No HUD rent areas are stored here yet.'
            : countOf(hud.areas, 'HUD rent area') + ' stored. City pages show a figure only when their area and home size match.';
        const blsText = !bls ? unavailable : Number(bls.points) === 0 ? 'No BLS rent index points are stored here yet.'
            : countOf(bls.points, 'monthly observation') + ' stored; ' + n(bls.metros) + ' metro series; national series ' + (Number(bls.national) ? 'loaded.' : 'not loaded.');
        return page(req, res, {
            title: 'Where rent numbers come from', index: true,
            description: 'What Census rents, HUD Fair Market Rents and the BLS rent index measure, what data Rent holds and how rental search links were checked.',
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Sources' }],
            cache: hud && bls ? cache.htmlHeaders({ maxAge: 300 }) : null,
            localStyles: ['css/homes.css', 'css/rent-sources.css'],
            body: html`<h1>Where rent numbers come from</h1>
<p class="sc-lede">A typical rent, a voucher benchmark and a change in rents answer different questions. We show each separately, never as an average.</p>
<section class="sc-sec rent-sources" aria-labelledby="rent-data"><h2 id="rent-data">The numbers</h2><div class="homes-cards">
${card('census', 'Census median gross rent', html`The Census Bureau surveys households over five years (${cities.SOURCE.years}). Half pay less than the median and half pay more, including utilities paid by the renter. City pages break this down by bedrooms and show the 90% margin of error where published.`,
    html`${n(measured.length)} cities with an overall median gross rent in ${n(states)} states and territories. Built on ${cities.SOURCE.built}; unpublished figures are left blank.`,
    html`<a href="${cities.SOURCE.url}">U.S. Census Bureau, American Community Survey</a> · public domain`)}
${card('hud', 'HUD Fair Market Rents', 'HUD estimates gross rent for a modest rental from a studio to four bedrooms. For most areas this is the 40th percentile, not the city median. HUD sets the benchmark each October.', hudText,
    html`<a href="${HUD_URL}">HUD User: Fair Market Rents</a> · public domain, read through OpenVibe.Sources`)}
${card('bls', 'BLS rent index', 'Rent of primary residence tracks price change, not dollars per month. A yearly change compares the same month a year earlier. Without a local series, city pages label the national line if it is available.', blsText,
    html`<a href="${BLS_URL}${NATIONAL.series}">BLS rent of primary residence</a>. ${NOTE}`)}
</div></section>
<section class="sc-sec rent-sources" aria-labelledby="site-links"><h2 id="site-links">The ${SITES.length} rental search sites</h2>
<p><a href="/everywhere">Search every site</a> opens each site's own search. These are deep links, not listings we collect. The checks below are from 2026-10-15, not a live availability check.</p>
<ul class="rent-source-sites">${SITES.map((site) => html`<li id="site-${site.id}"><strong>${site.name}</strong> <span class="src-tag">Deep link</span><p>${site.kinds.map((kind) => KIND_TEXT[kind]).join(', ')}</p><p class="small muted">${site.check === 'wall' ? 'Public URL pattern; the site blocked automated checks, so results were not verified.' : site.check === 'browser' ? 'Browser-checked URL pattern for several city names.' : 'No check recorded.'}</p></li>`)}</ul></section>`,
        });
    });
}
module.exports = { mountRentSources };
