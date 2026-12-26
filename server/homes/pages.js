'use strict';

/**
 * OpenVibe.Homes (https://openvibe.homes): buying a home, the owning side of OpenVibe.Rent (the owner's 09-28 ask:
 * "the homes and property and records version of openvibe.rent… interconnect them"). Served by Rent's process for its
 * own host (server/app.js); every page is server-rendered and works without JavaScript.
 *
 *   /             what Homes is, and the search
 *   /search       one place → every for-sale site's own search, foreclosures and government homes, the county's
 *                 records, the FHFA price index for the area, and Rent's search for the same place
 *   /records      each state's county assessor and recorder sites (NETR Online's directory), and what they hold
 *   /mortgage     the monthly cost of a loan, from what you type (server/homes/mortgage.js)
 *   /in, /in/:state, /in/:state/:city   homes by city: median home values and every for-sale site (./city-pages.js)
 *   /robots.txt /sitemap.xml /llms.txt
 *
 * Nothing is fetched from the listing sites; the place search spends the same per-caller budget as Rent's
 * (rent.housing.search, the OpenStreetMap geocode).
 */
const express = require('express');
const cache = require('openvibe-shared/cache-policy');
const glyphs = require('openvibe-shared/glyphs');
const showcase = require('openvibe-shared/showcase');
const kit = require('openvibe-shared/kit');
const seo = require('openvibe-shared/seo');
const HOMES_SUMMARY = 'Buying a home: one search across Zillow, Realtor.com, Redfin, Homes.com, Trulia and Craigslist, with HUD and Fannie Mae homes, foreclosure auctions and county property records.';
const { send, HOME_META } = require('../render/layout');
const { html, raw, render, notice } = require('../render/html');
const sites = require('./sites');
const { monthly } = require('./mortgage');
const { postedFor, rentFilters } = require('./posted');
const listingRules = require('../listings/listings');
const housingPlaces = require('../housing/places');
const housingHpi = require('../housing/hpi');
const cities = require('../aggregate/cities');
const { US_STATE_NAMES } = require('../aggregate/everywhere');
const { mountHomesCityPages, cityPaths } = require('./city-pages');
const { mountHomesSources } = require('./sources-page');
const home = require('../render/home-blocks');
const { products } = require('openvibe-contracts');

const STATE_TITLE = Object.fromEntries(Object.entries(US_STATE_NAMES).map(([code, s]) => [code, s.split('-').map((w) => (w === 'of' ? w : w[0].toUpperCase() + w.slice(1))).join(' ')]));
const money = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const str = (v, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function createHomesRoutes(ctx) {
    const { config, s } = ctx;
    const r = express.Router();
    const PUBLIC_CACHE = cache.htmlHeaders({ maxAge: 300 });
    const base = String(config.homes.url).replace(/\/+$/, '');
    const page = (req, res, o, status = 200) => send(res, status, { viewer: { kind: 'anonymous' }, config, path: req.originalUrl, site: 'homes', ...o });
    const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

    const searchForm = (v) => html`<form class="search-form everywhere-form" method="get" action="/search" role="search">
<div class="field"><label for="hq">Where</label><input id="hq" name="q" type="search" data-ov-trending="off" autocomplete="off" required maxlength="120" placeholder="A city and state, or a ZIP code" value="${v.q || ''}" autocomplete="off"></div>
<div class="field-row">
<div class="field"><label for="hk">Looking for</label><select id="hk" name="kind">${sites.KINDS.map((k) => html`<option value="${k}"${k === v.kind ? raw(' selected') : ''}>${sites.KIND_TEXT[k]}</option>`)}</select></div>
<div class="field"><label for="hm">Up to</label><input id="hm" name="max" type="number" min="1" max="100000000" step="1" inputmode="numeric" placeholder="Any price" value="${v.max || ''}"></div>
<div class="field"><label for="hb">Bedrooms</label><select id="hb" name="beds"><option value="">Any</option>${[1, 2, 3, 4, 5].map((n) => html`<option value="${n}"${String(n) === String(v.beds || '') ? raw(' selected') : ''}>${n}+</option>`)}</select></div>
</div>
<p><button class="sc-btn sc-primary" type="submit">Search every site</button></p></form>`;

    // ── The update log (every OpenVibe site has one): this repository's, shared with OpenVibe.Rent ──
    r.get('/updates', (req, res) => page(req, res, {
        index: true, cache: PUBLIC_CACHE,
        title: 'What shipped on OpenVibe.Homes',
        description: 'Every change deployed to OpenVibe.Homes and OpenVibe.Rent, newest first, from the OpenVibe network\'s shared update log.',
        body: raw(require('openvibe-shared/frame').updatesBody({ service: 'rent', siteName: 'OpenVibe.Homes' }) + `<script src="${require('openvibe-shared/serve').url('shipped.js')}" defer></script>`),
    }));

    // ── Home ─────────────────────────────────────────────────
    // Real rows only: the for-sale sites the search opens, Census home values for the same cities as Rent, and the
    // FHFA index's past year for every state and metro area. A block with nothing to show is left out.
    const FAQ = ((products.get('openvibe.homes') || {}).faq || []);
    const pctText = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(Math.round(n * 10) / 10).toFixed(1)}%`;
    /** "Denver-Aurora-Centennial, CO" → the first city's page when it is one of ours, so a metro opens its city. */
    const metroCity = (m) => {
        const [names, st] = String(m.place_name || '').split(',');
        const first = String(names || '').split('-')[0].trim();
        const state = String(st || '').trim().split('-')[0];
        return first && state ? cities.match(`${first}, ${state}`) : null;
    };
    const metroRow = (m) => { const c = metroCity(m); return { name: m.place_name, href: c ? c.path : null, value: pctText(m.year_change_pct) }; };
    async function homePage(req, res) {
        let moves = null;
        try { moves = await housingHpi.areaMoves(s); } catch { moves = null; }
        const largest = home.bigCities(0).slice(0, 12);
        const big = home.bigCities(250000).filter((c) => c.value != null && c.value < 2000001);
        const byValue = [...big].sort((a, b) => a.value - b.value);
        const valueRow = (c) => ({ name: `${c.name}, ${c.state}`, href: c.path, value: cities.valueText(c.value) });
        const withValue = cities.cities.filter((c) => c.value != null).length;
        const stateRow = (st) => ({ name: st.place_name, href: `/in/${String(st.place_id).toLowerCase()}`, value: pctText(st.year_change_pct) });
        const trend = moves && moves.metros.length >= 12;
        // A taste and a door, as on OpenVibe.Rent: the search first, one strip of numbers, the largest cities as a rail,
        // the parts read once folded, the site's places as a launcher.
        return page(req, res, {
            index: true, cache: PUBLIC_CACHE,
            title: HOME_META.homes.title, fullTitle: true,
            jsonLd: [
                seo.jsonLd.website({ name: 'OpenVibe.Homes', url: base, description: HOMES_SUMMARY }),
                seo.jsonLd.webPage({ name: HOME_META.homes.title, url: `${base}/`, description: HOME_META.homes.description, siteUrl: base }),
                seo.jsonLd.itemList('Median home value in the largest US cities', largest.filter((c) => c.value != null).map((c) => ({ name: c.name, url: `${base}${c.path}` })), { url: `${base}/in` }),
                FAQ.length ? seo.jsonLd.faq(FAQ.map((f) => ({ q: f.question, a: f.answer }))) : null,
            ],
            description: HOME_META.homes.description,
            styles: [showcase.STYLESHEET, ...home.STYLES], localStyles: ['css/home.css'],
            body: html`${raw(showcase.hero({
                title: 'Buying a home?', accent: 'Search every site at once.',
                lede: 'Type a place once and Zillow, Realtor.com, Redfin, Homes.com, Trulia and Craigslist search it, next to HUD and Fannie Mae homes, foreclosure auctions and the county\'s records.',
                aside: { html: render(html`${home.search({ action: '/search', placeholder: 'City or ZIP', kinds: sites.KINDS, kindText: sites.KIND_TEXT, kind: 'home', go: 'Search every site' })}
${home.doors([{ href: '/in', label: 'Homes by city' }, { href: '/mortgage', label: 'Mortgage calculator' }])}
<p class="home-note">Nobody pays us to send you anywhere, and we sell no leads. Offers, inspections and payments happen with the seller or an agent on each site.</p>`) },
            }))}
${home.stats([
        { value: sites.SITES.length, label: 'for-sale, land and auction sites', href: '/search' },
        { value: withValue, label: 'US cities with home values', href: '/in' },
        { value: trend ? moves.metros.length : null, label: 'metro areas with a price trend', href: '#moves' },
        { value: Object.keys(US_STATE_NAMES).length, label: 'states with county records', href: '/records' },
    ], { label: 'OpenVibe.Homes in numbers' })}

<section class="sc-sec home-sec home-cities">${home.cityBars({ id: 'cities', title: 'What homes are worth in the largest cities', more: { href: '/in', label: `All ${cities.cities.length} cities` }, list: largest, value: (c) => (c.value != null ? Number(c.value) : NaN), text: (c) => cities.valueText(c.value) })}
<p class="small muted home-under">The median value of owner-occupied homes (Census Bureau, ${cities.SOURCE.years}); each city's page has the price trend, the monthly payment and every for-sale site there.</p>
${trend ? home.fold('moves', 'Where home prices moved over the past year', moves.latest, html`<p class="small muted">The FHFA House Price Index, ${moves.latest} against a year before: an index of repeat sales of the same homes, not a price. <a href="${moves.source.url}" rel="noopener">Source: ${moves.source.name}</a></p><div class="home-ranks">${home.ranked('Metro areas rising fastest', moves.metros.slice(0, 6).map(metroRow))}${home.ranked('Metro areas rising slowest or falling', moves.metros.slice(-6).reverse().map(metroRow))}${moves.states.length >= 10 ? home.ranked('States rising fastest', moves.states.slice(0, 6).map(stateRow)) : ''}</div>`) : ''}
${big.length >= 10 ? home.fold('range', 'Where homes cost least and most', '', html`<p class="small muted">Big cities (250,000 people or more) by median home value.</p><div class="home-ranks">${home.ranked('Lowest median value', byValue.slice(0, 6).map(valueRow))}${home.ranked('Highest median value', byValue.slice(-6).reverse().map(valueRow))}</div>`) : ''}
${home.fold('states', 'Homes by state', `${cities.states().length} states and territories`, html`<p class="small muted">Home values for every city of 50,000 people or more, and each state's largest, with every for-sale site and the county records for each.</p>${home.stateChips('/in')}`)}
</section>

${raw(showcase.apps({
            id: 'places', title: 'What is here',
            items: [
                { icon: 'ov:search', name: 'Search', text: 'Every for-sale site at once', href: '/search' },
                { icon: 'ov:shield', name: 'Bank homes', text: 'HUD, HomePath and auctions', href: '/search?kind=foreclosure' },
                { icon: 'ov:docs', name: 'Records', text: 'Each county\'s assessor and recorder', href: '/records' },
                { icon: 'ov:map', name: 'Cities', text: `Home values in ${cities.cities.length} US cities`, href: '/in' },
                { icon: 'ov:gauge', name: 'Mortgage', text: 'What a loan costs a month', href: '/mortgage' },
                { icon: 'ov:check', name: 'Your board', text: 'Homes from every site, on OpenVibe.Rent', href: `${config.baseUrl}/board` },
            ],
        }))}

${home.section('faq', 'Questions people ask', '', html`${home.fold('sites', 'Which sites does it search?', `${sites.SITES.length} sites`, html`<p class="small muted">Each one opens its own search at your place. Offers, inspections and payments happen with the seller or an agent on that site. <a href="/sources#h-links">How each link was checked</a>.</p>${home.siteList(sites.SITES)}`)}${home.faq(FAQ)}`)}

${raw(showcase.cta({ title: 'Renting instead?', text: 'OpenVibe.Rent opens every rental site at once, with typical rents for the same cities and affordable housing from HUD.', actions: [{ label: 'Open OpenVibe.Rent', href: `${config.baseUrl}/`, primary: true }, { label: 'Search every for-sale site', href: '/search' }] }))}`,
        });
    }
    r.get('/', (req, res, next) => homePage(req, res).catch(next));

    // ── Homes posted by people on OpenVibe.Rent (./posted.js): said where each comes from, a failed read said as such,
    // and every action (contact, report, change) on Rent's own listing page, behind Rent's sign-in.
    function postedSection(posted, { city, label }) {
        if (!posted) return '';
        const all = `${config.baseUrl}/listings?${listingRules.filtersToQuery(rentFilters({ city }))}`;
        const body = posted.state === 'unavailable'
            ? notice('Homes posted on OpenVibe.Rent can\'t be shown right now. This is not an empty list: try again in a few minutes.', 'warn')
            : posted.state === 'empty'
                ? html`<p class="muted">Nobody has posted one for sale in ${label} on OpenVibe.Rent yet.</p>`
                : html`<ul class="homes-posted">${posted.items.map((i) => html`<li class="homes-card"${i.view ? html` data-ov-view="${i.view}"` : ''}><a class="homes-posted-title" href="${config.baseUrl}/listings/${i.id}">${i.title}</a>
<p><b>${i.price}</b> · ${[i.neighbourhood, i.city].filter(Boolean).join(', ')}${i.bedrooms != null ? ` · ${i.bedrooms} bedroom${i.bedrooms === 1 ? '' : 's'}` : ''}</p>
<p class="small muted">Posted on OpenVibe.Rent${i.view ? html`<span class="listing-views-at"> · <span data-ov-view-count></span></span>` : ''}</p></li>`)}</ul>
<p><a href="${all}">Everything for sale in ${city} on OpenVibe.Rent</a></p>`;
        return html`<section class="sc-sec" aria-labelledby="h-posted"><h2 id="h-posted">Posted by people on OpenVibe.Rent</h2>
${body}
<p class="small muted">Each listing lives on OpenVibe.Rent: contact, reports and changes happen there. ${listingRules.SAFETY}</p></section>`;
    }

    // ── One place, every site ────────────────────────────────
    const budget = ctx.limits.budget('rent.housing.search');
    async function searchPage(req, res, { limited = false } = {}) {
        const v = { q: str(req.query.q), kind: sites.KINDS.includes(String(req.query.kind)) ? String(req.query.kind) : 'home', max: str(req.query.max, 9), beds: str(req.query.beds, 2) };
        let place = null;
        let problem = null;
        if (limited) problem = 'Too many searches from you just now. Try again in a minute.';
        else if (v.q) {
            try { place = await housingPlaces.geocodePlace(ctx.upstream, v.q); } catch (err) {
                problem = err && err.code === 'housing.place.not_found' ? err.message : 'The place search is unavailable right now. Try again in a few minutes.';
            }
        }
        const inUs = place && housingPlaces.geographyOf(place) === 'us' && /^[A-Z]{2}$/.test(String(place.state || ''));
        if (place && !inUs) problem = 'OpenVibe.Homes covers the United States for now. Try a US city and state, or a ZIP code.';
        const label = inUs ? `${place.city || place.name}, ${place.state}` : null;
        const links = inUs ? sites.linksFor({ city: place.city, state: place.state, country: 'us', postcode: place.postcode }, { kind: v.kind, maxPrice: v.max, minBeds: v.beds }) : [];
        let prices = null;
        if (inUs && config.hpi && config.hpi.enabled) { try { prices = await housingHpi.areaPricesFor(s, { city: place.city, state: place.state }); } catch { prices = null; } }
        const records = inUs ? sites.recordsUrl(place.state) : null;
        const posted = inUs ? await postedFor(s, { city: place.city, state: place.state, kind: v.kind }, { log: ctx.log }) : null;
        const tab = (k) => `/search?${new URLSearchParams({ q: v.q || '', kind: k, ...(v.max ? { max: v.max } : {}), ...(v.beds ? { beds: v.beds } : {}) })}`;
        const pct = (n) => { const x = Math.round(n * 10) / 10; return `${x > 0 ? '+' : ''}${x.toFixed(1)} %`; };
        return page(req, res, {
            title: label ? `${sites.KIND_TEXT[v.kind]} near ${label}` : 'Search every site for a home to buy',
            description: 'One search across Zillow, Realtor.com, Redfin, Homes.com, Trulia, Craigslist, HUD Homestore, HomePath and foreclosure auctions.',
            index: !v.q, cache: v.q ? null : PUBLIC_CACHE,
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Search' }],
            styles: [showcase.STYLESHEET, 'kit.css'], localStyles: ['css/everywhere.css', 'css/housing.css', 'css/homes.css'],
            body: html`<h1>${label ? html`${sites.KIND_TEXT[v.kind]} near ${label}` : 'Search every site for a home to buy'}</h1>
${searchForm(v)}
${problem ? notice(problem, 'warn') : ''}
${inUs ? html`<nav class="everywhere-kinds" aria-label="What to look for">${sites.KINDS.map((k) => (k === v.kind ? html`<span class="ew-kind on" aria-current="page">${sites.KIND_TEXT[k]}</span>` : html`<a class="ew-kind" href="${tab(k)}">${sites.KIND_TEXT[k]}</a>`))}</nav>
<section class="sc-sec" aria-labelledby="h-sites"><h2 id="h-sites">On every site</h2>
${links.length ? html`<ul class="everywhere-sites">${links.map((l) => html`<li class="ew-site"><a class="ew-open" href="${l.url}" target="_blank" rel="noopener nofollow"><span class="ew-name">${l.name}</span><span class="ew-host">${hostOf(l.url)} ${raw(glyphs.svg('open', { size: 14 }))}</span></a><p class="ew-best">${l.best}</p></li>`)}</ul>
<p class="small muted">Each link opens that site's own search in a new tab, with your filters where the site takes them. Offers, inspections and payments happen with the seller or an agent, never through a stranger's link. <a href="/sources">Where the numbers come from</a>.</p>` : raw(kit.empty({ icon: 'search', title: 'No site covers this place yet', text: 'The list starts with the United States; more places come next.', action: { href: `${config.baseUrl}/listings?kind=house`, label: 'Browse homes on OpenVibe.Rent', icon: 'grid' } }))}
<p class="ew-board">Found one? <a href="${config.baseUrl}/board">Keep it on your board</a> on OpenVibe.Rent: homes from every site in one list, with your notes.</p></section>
${postedSection(posted, { city: place.city, label })}
<section class="sc-sec homes-context" aria-labelledby="h-context"><h2 id="h-context">Around ${label}</h2><div class="homes-cards">
${prices ? html`<aside class="hpi-card"><h3 class="hpi-title">Home prices around ${prices.place}</h3><div class="hpi-stats">${prices.year_change_pct != null ? html`<div class="hpi-stat"><span class="hpi-num${prices.year_change_pct < 0 ? ' hpi-down' : ''}">${pct(prices.year_change_pct)}</span><span class="hpi-label">over the past year</span></div>` : ''}${prices.five_year_change_pct != null ? html`<div class="hpi-stat"><span class="hpi-num${prices.five_year_change_pct < 0 ? ' hpi-down' : ''}">${pct(prices.five_year_change_pct)}</span><span class="hpi-label">over five years</span></div>` : ''}</div>
<p class="hpi-note">FHFA all-transactions index, ${prices.latest}. An index of repeat sales, not a price. <a href="${prices.source.url}" rel="noopener">Source: ${prices.source.name}</a></p></aside>` : ''}
${records ? html`<aside class="homes-card"><h3>Property records in ${STATE_TITLE[place.state] || place.state}</h3><p>Owners, past sales, assessed values, taxes and deeds are kept by each county. <a href="${records}" target="_blank" rel="noopener nofollow">Find the county's assessor and recorder ${raw(glyphs.svg('open', { size: 14 }))}</a></p></aside>` : ''}
<aside class="homes-card"><h3>What would it cost a month?</h3><p><a href="/mortgage${v.max ? `?price=${encodeURIComponent(v.max)}` : ''}">The mortgage calculator</a>: principal, interest, taxes, insurance and HOA.</p></aside>
<aside class="homes-card"><h3>Renting instead?</h3><p><a href="${config.baseUrl}/everywhere?${new URLSearchParams({ q: v.q || '' })}">Every rental site near ${place.city}</a>, and affordable housing from HUD, on OpenVibe.Rent.</p></aside>
</div></section>` : ''}`,
        }, limited ? 429 : 200);
    }
    r.get('/search', (req, res) => {
        if (!str(req.query.q)) return searchPage(req, res);
        let settled = false;
        let retryAfter = '60';
        const allowed = () => { if (!settled) { settled = true; searchPage(req, res); } };
        const refused = () => { if (settled) return; settled = true; res.set('Retry-After', retryAfter); searchPage(req, res, { limited: true }); };
        return budget(req, { statusCode: 200, setHeader: (k, val) => { if (String(k).toLowerCase() === 'retry-after') retryAfter = String(val); }, end: refused }, allowed);
    });

    // ── Property records ─────────────────────────────────────
    r.get('/records', (req, res) => {
        const chosen = /^[A-Z]{2}$/.test(String(req.query.state || '').toUpperCase()) ? String(req.query.state).toUpperCase() : null;
        const list = Object.keys(US_STATE_NAMES).sort((a, b) => STATE_TITLE[a].localeCompare(STATE_TITLE[b]));
        return page(req, res, {
            title: chosen && STATE_TITLE[chosen] ? `Property records in ${STATE_TITLE[chosen]}` : 'Property records, county by county',
            description: 'Owners, sales, assessed values, taxes and deeds: each US county\'s assessor and recorder sites, by state.',
            index: true, cache: PUBLIC_CACHE,
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Property records' }],
            localStyles: ['css/homes.css'],
            body: html`<h1>Property records, county by county</h1>
<p class="sc-lede">In the United States each county keeps its own records: the <b>assessor</b> (owner, assessed value, property details), the <b>recorder</b> or clerk (deeds, mortgages, liens) and the <b>treasurer</b> (property taxes). Most are searchable online for free. Pick a state for its counties' official sites, listed by NETR Online.</p>
<ul class="homes-states">${list.map((st) => html`<li${st === chosen ? raw(' class="on"') : ''}><a href="${sites.recordsUrl(st)}" target="_blank" rel="noopener nofollow">${STATE_TITLE[st]}</a></li>`)}</ul>
<p class="small muted">The directory is NETR Online's (publicrecords.netronline.com); the records are each county's. OpenVibe.Homes copies none of them.</p>`,
        });
    });

    // ── Mortgage calculator ──────────────────────────────────
    r.get('/mortgage', (req, res) => {
        const q = req.query;
        const v = { price: str(q.price, 12), down: str(q.down, 5) || '20', rate: str(q.rate, 6), years: str(q.years, 2) || '30', tax: str(q.tax, 9), ins: str(q.ins, 9), hoa: str(q.hoa, 7) };
        const asked = Boolean(v.price && v.rate);
        const out = asked ? monthly({ price: v.price, downPercent: v.down, ratePercent: v.rate, years: Number(v.years), taxPerYear: v.tax, insurancePerYear: v.ins, hoaPerMonth: v.hoa }) : null;
        const field = (id, label, value, hint, attrs = '') => html`<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${id}" inputmode="decimal" maxlength="12" value="${value || ''}" placeholder="${hint}"${raw(attrs)}></div>`;
        return page(req, res, {
            title: 'Mortgage calculator', description: 'The monthly cost of a fixed-rate mortgage: principal and interest, property tax, insurance and HOA.',
            index: !asked, cache: asked ? null : PUBLIC_CACHE,
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Mortgage calculator' }],
            localStyles: ['css/everywhere.css', 'css/homes.css'],
            body: html`<h1>Mortgage calculator</h1>
<p class="sc-lede">A fixed-rate loan's monthly cost, worked out from the numbers you type. Nothing is saved or sent anywhere; the rate is yours to find (a lender's quote, or today's average).</p>
<div class="calc-layout">
<form class="search-form homes-calc calc-form calc-main" method="get" action="/mortgage">
${field('price', 'Home price ($)', v.price, '450000', ' required')}
${field('down', 'Down payment (%)', v.down, '20')}
${field('rate', 'Interest rate (% a year)', v.rate, '6.5', ' required')}
<div class="field"><label for="years">Loan term</label><select id="years" name="years">${[30, 20, 15, 10].map((y) => html`<option value="${y}"${String(y) === v.years ? raw(' selected') : ''}>${y} years</option>`)}</select></div>
${field('tax', 'Property tax ($ a year)', v.tax, 'Optional')}
${field('ins', 'Home insurance ($ a year)', v.ins, 'Optional')}
${field('hoa', 'HOA ($ a month)', v.hoa, 'Optional')}
<p><button class="sc-btn sc-primary" type="submit">Work it out</button></p></form>
<div class="calc-side">
${out && out.error ? notice(out.error, 'warn') : ''}
${!out ? html`<aside class="calc-wait"><h2>Each month</h2><p>Type a home price and a rate, then Work it out: the month's cost shows here, split into the loan, tax, insurance and HOA.</p></aside>` : ''}
${out && !out.error ? html`<section class="homes-result" aria-labelledby="h-result"><h2 id="h-result">About ${money(out.total)} a month</h2>
<table class="homes-table"><tbody>
<tr><th scope="row">Loan</th><td>${money(out.loan)}</td></tr>
<tr><th scope="row">Principal and interest</th><td>${money(out.principalAndInterest)}</td></tr>
${out.tax ? html`<tr><th scope="row">Property tax</th><td>${money(out.tax)}</td></tr>` : ''}
${out.insurance ? html`<tr><th scope="row">Insurance</th><td>${money(out.insurance)}</td></tr>` : ''}
${out.hoa ? html`<tr><th scope="row">HOA</th><td>${money(out.hoa)}</td></tr>` : ''}
<tr class="homes-total"><th scope="row">Each month</th><td>${money(out.total)}</td></tr>
<tr><th scope="row">Interest over ${out.payments} payments</th><td>${money(out.totalInterest)}</td></tr>
</tbody></table>
<p class="small muted">A down payment under 20 % usually adds mortgage insurance (PMI), which is not included. Lenders also charge closing costs. This is arithmetic, not a loan offer.</p></section>` : ''}
</div></div>`,
        });
    });

    mountHomesCityPages(r, { config, s, page });
    mountHomesSources(r, { config, s, page });

    // ── Crawlers ─────────────────────────────────────────────
    r.get('/robots.txt', (req, res) => res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 }))
        .send(`User-agent: *\nDisallow: /search?\nAllow: /\nSitemap: ${base}/sitemap.xml\n# Agent manifest: ${base}/.well-known/agent.json\n`));
    r.get('/sitemap.xml', (req, res) => res.type('application/xml').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 }))
        .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/search', '/records', '/mortgage', '/sources', ...cityPaths()].map((p) => `<url><loc>${base}${p}</loc></url>`).join('')}</urlset>\n`));
    // What llms.txt says; /llms-full.txt adds what each page does (SEO-33: it answered 404).
    const homesLlms = () => seo.llmsTxt({
        name: 'OpenVibe.Homes',
        summary: HOMES_SUMMARY,
        details: 'Listings stay on the sites this search opens. Nobody pays OpenVibe for the links and we sell no leads.',
        markdown: true,
        base,
        sections: [
            { title: 'Start here', links: [
                { title: HOME_META.homes.title, url: `${base}/`, note: HOME_META.homes.description },
                { title: 'Search every site', url: `${base}/search` },
                { title: 'Homes by city', url: `${base}/in`, note: `the median home value in ${cities.cities.length} US cities (Census ACS), with every for-sale site's search for each` },
                { title: 'Property records by state', url: `${base}/records` },
                { title: 'Mortgage calculator', url: `${base}/mortgage` },
                { title: 'Where the numbers come from', url: `${base}/sources`, note: 'each dataset\'s method and checked coverage, and every listing site marked as a deep link' },
            ] },
        ],
        optional: [
            { title: 'Sitemap', url: `${base}/sitemap.xml` },
            { title: 'Full text for language models', url: `${base}/llms-full.txt` },
            { title: 'Renting: OpenVibe.Rent', url: `${config.baseUrl}/everywhere`, note: 'one search across the rental sites' },
        ],
    });
    r.get('/llms.txt', (req, res) => res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 })).send(homesLlms()));
    r.get('/llms-full.txt', (req, res) => res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 })).send(`${homesLlms()}
## The pages in full

### ${HOME_META.homes.title}
URL: ${base}/

${HOME_META.homes.description}

### Search every site
URL: ${base}/search

One search opens every for-sale site's own search for a place: Zillow, Realtor.com, Redfin, Homes.com, Trulia, Craigslist, HUD Homestore, Fannie Mae HomePath and foreclosure auctions. Each link goes to that site's own search; the listings stay on those sites.

### Homes by city
URL: ${base}/in

The median home value in ${cities.cities.length} US cities, from the Census Bureau's American Community Survey, with every for-sale site's search for each city.

### Property records by state
URL: ${base}/records

Where each state's counties publish their property records, linked at the source.

### Mortgage calculator
URL: ${base}/mortgage

A mortgage payment calculator.

### Where the numbers come from
URL: ${base}/sources

Each dataset (Census home values, the FHFA price index, HUD Fair Market Rents on OpenVibe.Rent): what it measures, how it is made and what it covers, counted from the data held. Every listing site is a deep link that opens its own search; nothing is copied from them.

### Renting
URL: ${config.baseUrl}/everywhere

Renting is OpenVibe.Rent: one search across the rental sites.
`));

    // The rest of the Homes host: not found here (assets, /shared and /auth are served before this router).
    r.use((req, res) => page(req, res, { title: 'Not found', body: html`<h1>Not found</h1><p>No page here. <a href="/">OpenVibe.Homes</a>.</p>` }, 404));
    return r;
}

module.exports = { createHomesRoutes };
