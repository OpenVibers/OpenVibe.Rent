'use strict';

/**
 * Page shell. Every page is server-rendered through openvibe-shared/shell and is complete without JavaScript:
 *   - <head>: title, description, canonical, robots (pages are noindex unless they say otherwise), Open Graph/Twitter,
 *     JSON-LD (openvibe-shared/seo), plus this service's extras: the shared app icon, the stylesheet, the boost marker
 *   - the OpenVibe Frame: theme-loader, web-runtime, navbar and footer scripts (the shell boots the
 *     navbar; the footer is initialised below), a <noscript> navigation bar and the server-rendered footer
 *   - the product's own script only where a page offers an in-browser convenience
 */
const crypto = require('crypto');
const ovServe = require('openvibe-shared/serve');
const fs = require('fs');
const path = require('path');
const appIcon = require('openvibe-shared/app-icon');
const seo = require('openvibe-shared/seo');
const frame = require('openvibe-shared/frame');
const shell = require('openvibe-shared/shell');
const cache = require('openvibe-shared/cache-policy');
const { html, raw, esc } = require('./html');
const { RENT_TWIN_PATH_RE, HOMES_TWIN_PATH_RE } = require('../agent-pages');
const { linkHeaderTags } = require('openvibe-shared/agent-layer');

const NETWORK_URL = 'https://openvibe.network';
const SITE_NAME = 'OpenVibe.Rent';
const TAGLINE = 'Find a place, or rent yours out.';
const RENT_NAME = SITE_NAME;
const RENT_TAGLINE = TAGLINE;
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
// The product's own places: the main ones carry an icon (phones get them as the bottom tab bar), the rest fold into
// the navbar's More (Shared 4.22). The navbar's magnifier searches all of OpenVibe; Find a place is Rent's own search
// of every listing site. What shipped is the footer's.
const RENT_NAV = [
    { label: 'Find a place', href: '/everywhere', icon: 'fa-magnifying-glass' },
    { label: 'Cities', href: '/in', icon: 'fa-map' },
    { label: 'Your board', href: '/board', icon: 'fa-list-check' },
    { label: 'Affordable', href: '/housing', icon: 'fa-house' },
    { label: 'Listings', href: '/listings', more: true },
    { label: 'Post', href: '/post', more: true },
    { label: 'Safety', href: '/safety', more: true },
];

// The home page's searched title and description per brand (M6-1): the words people search for, not the slogan. The
// home routes serve these as the whole title, a page with no title of its own falls back to them, and llms-full names
// the same home title. The slogans stay as display copy in the heroes.
const HOME_META = {
    rent: {
        title: 'OpenVibe.Rent: Apartments, Houses & Rooms for Rent',
        description: 'Apartments, houses and rooms for rent from every rental site in one search, with typical rents by city. OpenVibe handles no payments or deposits.',
    },
    homes: {
        title: 'OpenVibe.Homes: Homes for Sale, Every Site One Search',
        description: 'Homes for sale: search every listing site in one place, with Census median home values by city and links to county property records.',
    },
};

// OpenVibe.Homes (server/homes) uses this layout with its own name and navigation; sign-in and the board stay on
// OpenVibe.Rent (one account place), so the Homes navbar sends people there.
const HOMES = {
    name: 'OpenVibe.Homes',
    tagline: 'Find a home to buy.',
    nav: [
        { label: 'Search every site', href: '/search' },
        { label: 'Homes by city', href: '/in' },
        { label: 'Property records', href: '/records' },
        { label: 'Mortgage calculator', href: '/mortgage' },
        { label: 'Renting instead', href: 'https://openvibe.rent/everywhere' },
    ],
};

const hashes = new Map();
function assetVersion(rel) {
    if (hashes.has(rel)) return hashes.get(rel);
    let v = 'dev';
    try { v = crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC_DIR, rel))).digest('hex').slice(0, 10); } catch { /* missing asset */ }
    hashes.set(rel, v);
    return v;
}
const asset = (rel) => `/${rel}?v=${assetVersion(rel)}`;

// The deployed release (app.js sets it from openvibe-shared/release): openvibe-shared/boost swaps a page in place only
// between pages of the same release, and does a normal load across a deploy.
let RELEASE = 'dev';
function setRelease(id) { if (id) RELEASE = String(id); }

/**
 * o: title, description, body (html), viewer, config, path, index (default false), scripts [rel],
 *    viewOpen ("rent:listing:<id>": the page shows this public item, openvibe-shared ov-views.js counts it opened; boost.js carries <main>'s attributes to the next page),
 *    fold: true when the page's blocks marked data-ov-fold are drawn as the reader comes near (openvibe-shared docs/fold.md):
 *      <main> becomes the fold's root for this path only. The head line (ov-fold-first.js) is the shell's, on every page.
 *    fullTitle (the title is already whole: no site suffix), crumbs [{ label, href }], jsonLd [nodes] (serialised by openvibe-shared/seo), styles [openvibe-shared stylesheet names], localStyles [this service's own extra stylesheets under public/, e.g. css/housing.css]
 */
function renderPage(o) {
    const viewer = o.viewer || { kind: 'anonymous' };
    const signedIn = viewer.kind === 'user';
    const pathNow = o.path || '/';
    const loginNext = encodeURIComponent(pathNow);
    const homes = o.site === 'homes';
    const SITE_NAME = homes ? HOMES.name : RENT_NAME;
    const TAGLINE = homes ? HOMES.tagline : RENT_TAGLINE;
    const NAV = homes ? HOMES.nav : RENT_NAV;
    const base = homes ? o.config.homes.url : o.config.baseUrl;
    const canonical = `${base}${pathNow.split('?')[0]}`;
    // A public page names its Markdown twin (openvibe-shared/agent-layer), on its own host; a signed-in page and a 404 do not.
    const hasTwin = (homes ? HOMES_TWIN_PATH_RE : RENT_TWIN_PATH_RE).test(pathNow.split('?')[0]) && o.status !== 404;
    const nav = {
        service: 'rent',
        apiBase: NETWORK_URL,
        links: NAV.map((l) => ({ label: l.label, href: l.href, ...(l.icon ? { icon: l.icon } : {}), ...(l.more ? { more: true } : {}), active: pathNow === l.href || pathNow.startsWith(`${l.href}/`) })),
        appBar: true,   // phones: the places with icons as the bottom tab bar (Shared 4.20)
        history: { type: 'page', title: o.title || SITE_NAME },
        silentLogin: '/auth/login?silent=1&next={url}',
        sessionUrl: '/auth/me',
        tokenUrl: '/auth/navbar-token',
        loginUrl: '/auth/login?next={path}',
        logoutUrl: '/auth/logout?next={path}',
        notificationsRealtime: true,

    };
    const footer = { service: 'rent', variant: 'full', mount: '#ov-footer', brandName: SITE_NAME, updates: homes ? `${o.config.baseUrl}/updates` : '/updates' };
    const account = homes
        ? html`<a href="${o.config.baseUrl}/board">Your board on OpenVibe.Rent</a>`
        : signedIn
            ? html`Signed in as <strong>${viewer.displayName || viewer.username || 'you'}</strong> · <a href="/auth/logout?next=${loginNext}">Sign out</a>`
            : html`<a href="/auth/login?next=${loginNext}">Sign in with OpenVibe</a>`;
    const crumbs = (o.crumbs || []).length
        ? html`<nav class="crumbs" aria-label="Breadcrumbs">${o.crumbs.map((c, i) => html`${i ? ' / ' : ''}${c.href ? html`<a href="${c.href}">${c.label}</a>` : c.label}`)}</nav>`
        : '';
    const scripts = (o.scripts || []).map((rel) => html`<script src="${asset(rel)}" defer></script>`);
    return shell.page({
        name: SITE_NAME,
        lang: 'en',
        title: o.title || HOME_META[homes ? 'homes' : 'rent'].title,
        titleSuffix: o.title && !o.fullTitle ? ` · ${SITE_NAME}` : '',
        siteName: SITE_NAME,
        description: o.description || HOME_META[homes ? 'homes' : 'rent'].description,
        canonical,
        // A public page names its Markdown twin (openvibe-shared/agent-layer).
        agentLayer: hasTwin,
        llms: '/llms.txt',
        robots: o.index ? 'index, follow' : 'noindex, nofollow',
        jsonLd: (o.jsonLd || []).filter(Boolean),
        home: '/',
        navLinks: NAV,
        navbar: nav,
        footer,
        head: `<meta name="referrer" content="${o.noReferrer ? 'no-referrer' : 'strict-origin-when-cross-origin'}">
${appIcon.headTags({ site: 'rent' })}
<link rel="stylesheet" href="${asset('css/app.css')}">
${o.feed ? `<link rel="alternate" type="application/atom+xml" title="${esc(o.feed.title)}" href="${esc(o.feed.href)}">` : ''}
${o.feed && o.feed.json ? `<link rel="alternate" type="application/feed+json" title="${esc(o.feed.title)}" href="${esc(o.feed.json)}">` : ''}
${seo.feedLinkTags({ rss: '/feed.xml', atom: '/feed.atom', title: 'OpenVibe.Rent — newest listings' })}
<!-- The shared showcase stylesheet on every page, not only the home: inner pages use its buttons (sc-btn), and without it a sign-in button drew as a bare link (phone sweep, 2026-11-01). It is scoped to its own sc- classes. -->
${[...new Set(['showcase.css', ...(o.styles || [])])].map((name) => `<link rel="stylesheet" href="${esc(ovServe.url(name))}">`).join('\n')}
${(o.localStyles || []).map((rel) => `<link rel="stylesheet" href="${asset(rel)}">`).join('\n')}
${render(scripts)}
<meta name="ov-boost" content="rent@${esc(RELEASE)}">
<script src="${ovServe.url('boost.js')}" data-main="#main" defer></script>`,
        body: `<a class="skip" href="#main">Skip to content</a>
<div id="navbar-mount"></div>
<noscript><div class="account-bar" role="navigation" aria-label="Account">${render(account)}</div></noscript>
<main id="main" class="page"${o.viewOpen ? ` data-ov-view-open="${esc(o.viewOpen)}"` : ''}${o.fold ? ` data-ov-fold-root="${esc(pathNow.split('?')[0])}"` : ''}>
${render(crumbs)}
${render(o.body)}
${o.path === '/' && !homes ? frame.shipped({ service: 'rent', title: `Recently shipped on ${SITE_NAME}` }) : ''}
</main>
<script>
window.__OV_PAGE = ${JSON.stringify({ navbar: nav, footer }).replace(/</g, '\\u003c')};
document.addEventListener('DOMContentLoaded', function () {
  try { if (window.OpenVibeFooter) OpenVibeFooter.init(window.__OV_PAGE.footer); } catch (e) { /* the Frame is optional */ }
});
// A Boost move brings a new <main> the fold does not watch: a page that came in folded opens what it holds.
document.addEventListener('ov:boost:load', function () { if (window.OVFold) OVFold.openAll(); });
</script>`,
    });
}

function render(v) { return require('./html').render(v); }

/** Send a page; a page rendered for a signed-in person is private and never cached. */
function send(res, status, o) {
    // A page rendered for a signed-in person names them in the account bar: never shared caches.
    const personal = o.viewer && o.viewer.kind === 'user';
    if (!res.get('Cache-Control')) res.set('Cache-Control', !personal && o.cache ? o.cache : cache.htmlHeaders({ private: true }));
    const pathname = String(o.path || '/').split('?')[0];
    res.set('Vary', pathname === '/' ? 'Cookie, Accept' : 'Cookie');
    // The Link header names the same twin as the head, query included, on the host the page is served from.
    const homes = o.site === 'homes';
    if ((homes ? HOMES_TWIN_PATH_RE : RENT_TWIN_PATH_RE).test(String(o.path || '/').split('?')[0]) && status !== 404) {
        res.set('Link', linkHeaderTags(`${homes ? o.config.homes.url : o.config.baseUrl}${o.path || '/'}`, '/llms.txt').header);
    }
    res.status(status).type('html').send(renderPage({ ...o, status }));
}

const NAV = RENT_NAV;

module.exports = { renderPage, send, asset, assetVersion, setRelease, SITE_NAME, NETWORK_URL, NAV, HOMES, HOME_META, raw, html };
