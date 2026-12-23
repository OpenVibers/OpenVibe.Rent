'use strict';

/**
 * GET /sources on OpenVibe.Homes: where each number comes from, how it is made, and what it covers, counted from the
 * data this server holds (never a claim written by hand). Census, FHFA and HUD measure different things, so each has
 * its own card and none is averaged with another. Every listing site is a deep link: its own search opens, nothing is
 * fetched or copied, and the page says how each address was checked.
 *
 * The FHFA card says which of three states it is in: counted rows, "not loaded on this server yet" (no rows, or the
 * index switched off), or "could not be checked just now" (the query failed). A failed query is never shown as none.
 */
const cache = require('openvibe-shared/cache-policy');
const { html } = require('../render/html');
const cities = require('../aggregate/cities');
const housingHpi = require('../housing/hpi');
const { HUD_URL } = require('../housing/fair-market-rents');
const sites = require('./sites');

const CHECK_TEXT = {
    results: 'Opened in a browser and showed results',
    wall: 'A public address; the site blocks automated checks, so it was not opened',
};
const n = (x) => Number(x).toLocaleString('en-US');

/** The FHFA coverage line: counted, not loaded, or not checkable. Exported for the test. */
async function fhfaCoverage(config, s) {
    if (!(config.hpi && config.hpi.enabled)) return { state: 'off' };
    try {
        const c = await housingHpi.coverage(s);
        return c ? { state: 'counted', ...c } : { state: 'empty' };
    } catch {
        return { state: 'error' };
    }
}

function mountHomesSources(r, { config, s, page }) {
    const rentBase = String(config.baseUrl).replace(/\/+$/, '');
    r.get('/sources', (req, res, next) => sourcesPage(req, res).catch(next));

    async function sourcesPage(req, res) {
        const fhfa = await fhfaCoverage(config, s);
        const valued = cities.cities.filter((c) => c.value != null).length;
        const stateCount = cities.states().length;
        const row = (label, value) => html`<div class="src-row"><dt>${label}</dt><dd>${value}</dd></div>`;
        const fhfaCovers = fhfa.state === 'counted'
            ? html`${n(fhfa.states)} ${fhfa.states === 1 ? 'state' : 'states'} and ${n(fhfa.metros)} ${fhfa.metros === 1 ? 'metro area' : 'metro areas'}, ${fhfa.first} to ${fhfa.latest}${fhfa.fetchedAt ? html`, read from FHFA on ${fhfa.fetchedAt}` : ''}.`
            : fhfa.state === 'error' ? 'Could not be checked just now. Try again in a few minutes.'
                : 'Not loaded on this server yet, so no price trend is shown.';
        return page(req, res, {
            title: 'Where the numbers come from',
            description: 'How OpenVibe.Homes gets each number: Census home values, the FHFA price index and HUD rents, what each measures and covers, and how each link to a listing site was checked.',
            index: true, cache: fhfa.state === 'error' ? null : cache.htmlHeaders({ maxAge: 300 }),
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Sources' }],
            localStyles: ['css/homes.css'],
            body: html`<h1>Where the numbers come from</h1>
<p class="sc-lede">Each number here comes from a public dataset that needs no key or account, and is named next to the number. The datasets measure different things, so they are shown apart and never averaged.</p>
<section class="sc-sec" aria-labelledby="h-data"><h2 id="h-data">The numbers</h2><div class="homes-cards src-cards">
<article class="homes-card src-card" id="census"><h3>Census home values</h3><dl class="src-list">
${row('Measures', 'What owners think their home would sell for (the median), and the median gross rent: rent plus utilities.')}
${row('Method', html`A survey of households, pooled over five years (${cities.SOURCE.years}). The ± is its 90% margin of error. Homes worth $2,000,000 or more are shown as a range, not a price.`)}
${row('Covers', html`${n(valued)} US cities with a home value, in ${n(stateCount)} states and territories: every city of ${n(cities.MIN_POPULATION)} people or more, and each state's largest. Built on ${cities.SOURCE.built}.`)}
${row('Terms', html`Public domain, no key. <a href="${cities.SOURCE.url}" rel="noopener">${cities.SOURCE.name}</a>`)}
</dl></article>
<article class="homes-card src-card" id="fhfa"><h3>FHFA price trend</h3><dl class="src-list">
${row('Measures', 'How much the same homes went up or down in price: an index, not a price.')}
${row('Method', 'Repeat sales of the same homes, plus refinance appraisals (the all-transactions index), each quarter, not seasonally adjusted.')}
${row('Covers', html`<span class="src-cover" data-state="${fhfa.state}">${fhfaCovers}</span>`)}
${row('Terms', html`${housingHpi.ATTRIBUTION.license}, no key. <a href="${housingHpi.SOURCE.url}" rel="noopener">${housingHpi.SOURCE.name}</a>`)}
</dl></article>
<article class="homes-card src-card" id="hud"><h3>HUD Fair Market Rents</h3><dl class="src-list">
${row('Measures', 'What a modest rental costs, set by HUD each October for housing vouchers.')}
${row('Method', 'The 40th percentile of gross rent for most areas, by HUD\'s estimate: lower than the Census median on purpose.')}
${row('Covers', html`Shown on <a href="${rentBase}/in">OpenVibe.Rent's city pages</a>, beside the Census median, not on OpenVibe.Homes.`)}
${row('Terms', html`Public domain, no key, read through OpenVibe.Sources. <a href="${HUD_URL}" rel="noopener">HUD User</a>`)}
</dl></article>
</div></section>
<section class="sc-sec" aria-labelledby="h-links"><h2 id="h-links">Links to listing sites</h2>
<p>Every site below is a <b>deep link</b>: it opens that site's own search for your place in a new tab. OpenVibe.Homes copies no listing, runs no scraper, and nobody pays us for these links. Addresses were checked on ${sites.CHECKED_ON}.</p>
<div class="table-wrap"><table class="homes-table src-table"><caption class="sr-only">Each listing site, what its link opens and how it was checked</caption>
<thead><tr><th scope="col">Site</th><th scope="col">Opens</th><th scope="col">Checked</th></tr></thead>
<tbody>${sites.SITES.map((x) => html`<tr id="site-${x.id}"><th scope="row">${x.name} <span class="src-tag">Deep link</span></th><td data-label="Opens">${sites.WHERE_TEXT[x.where]} · ${x.kinds.map((k) => sites.KIND_TEXT[k]).join(', ')}</td><td data-label="Checked">${CHECK_TEXT[x.checked]}</td></tr>`)}
<tr id="site-netr"><th scope="row">NETR Online <span class="src-tag">Deep link</span></th><td data-label="Opens">The whole state · County property records</td><td data-label="Checked">${CHECK_TEXT.results}</td></tr></tbody></table></div>
<p class="small muted">Outside the United States no site is linked yet. Your board and saved searches live on <a href="${rentBase}/board">OpenVibe.Rent</a> under your own sign-in; only you can see them.</p></section>`,
        });
    }
}

module.exports = { mountHomesSources, fhfaCoverage, CHECK_TEXT };
