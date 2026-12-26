'use strict';

/**
 * Homes posted by people on OpenVibe.Rent, as OpenVibe.Homes' search shows them (plan 96): Rent's own listing store
 * and rules, read for one place, with where each came from said on it, a failed read said as such, and every action
 * left on Rent.
 *
 * Eligible is what Rent's public search lists (store.search: active and not past expires_at, so a listing hidden by
 * reports, expired or removed never shows), and also:
 *   - for sale: priced once (Rent's own JSON-LD calls that Sell), never a rent by the month, week, day or hour;
 *   - the kinds the Homes tab means: a house or an apartment (a condo) for "Homes for sale", commercial space for
 *     "Commercial property" (land and foreclosures have no Rent kind, so they get no section);
 *   - in the United States, in the searched city, with a region that names the searched state ("UT" or "Utah"):
 *     a listing that names no state is not guessed into one, so Portland, Maine never shows for Portland, Oregon.
 *
 * Rent keeps its authority: only the public columns below leave this module (never the owner, the contact link, the
 * report count or the AI screen), and each listing links to its page on OpenVibe.Rent, where Rent's sign-in decides
 * who sees the contact link and who may report, change or review it.
 *
 *   postedFor(s, { city, state, kind }, { log }) →
 *       null                                   the tab has no Rent kind, or the place is not a US city and state
 *     | { state: 'unavailable' }               the read failed: never shown as an empty list
 *     | { state: 'empty' | 'listed', items }   items: up to SHOWN, newest first
 */
const store = require('../listings/store');
const listings = require('../listings/listings');
const { viewRef } = require('../listings/view-ref');
const { US_STATE_NAMES } = require('../aggregate/everywhere');

const RENT_KINDS = { home: ['house', 'apartment'], commercial: ['commercial'] };
const SHOWN = 6;

const words = (v) => String(v || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();

/** The forms of a free-text region (after words()) that name this two-letter state: its code and its name. */
function stateForms(state) {
    const code = String(state || '').toUpperCase();
    return US_STATE_NAMES[code] ? [code.toLowerCase(), words(US_STATE_NAMES[code])] : [];
}

/** Whether a listing's free-text region names this two-letter state, by its code or its name. */
function namesState(region, state) {
    const r = words(region);
    return r !== '' && stateForms(state).includes(r);
}

/** Rent's own search filters: for sale in this US city, of one kind, or of any kind (the "all on OpenVibe.Rent" link). */
const rentFilters = ({ city, kind = null }) => listings.normalizeFilters({ kind, period: 'once', country: 'US', city });

/** A listing row → only what a public page may show; view is its one ref (rent:listing:<id>), or null when not counted. */
function card(row, nowMs) {
    return {
        id: row.id,
        view: viewRef(row, nowMs),
        title: row.title,
        price: listings.priceText(row).replace(/ once$/, ''),
        city: row.city,
        neighbourhood: row.neighbourhood || null,
        bedrooms: row.bedrooms == null ? null : Number(row.bedrooms),
    };
}

async function postedFor(s, { city, state, kind }, { log = console } = {}) {
    if (!RENT_KINDS[kind] || !String(city || '').trim() || !US_STATE_NAMES[String(state || '').toUpperCase()]) return null;
    let rows;
    try {
        // The state is part of the read (regionIn), so newer listings of a same-named city elsewhere, or naming no
        // state, can never fill the page first and leave "nobody has posted" on it.
        const pages = await Promise.all(RENT_KINDS[kind].map((k) => store.search(s, rentFilters({ city, kind: k }), { limit: SHOWN, regionIn: stateForms(state) })));
        rows = pages.flatMap((p) => p.rows).sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    } catch (err) {
        if (log && log.warn) log.warn(`[Homes] listings posted on Rent could not be read: ${(err && err.message) || err}`);
        return { state: 'unavailable' };
    }
    const items = rows.filter((row) => namesState(row.region, state)).slice(0, SHOWN).map((row) => card(row, s.now()));
    return { state: items.length ? 'listed' : 'empty', items };
}

module.exports = { postedFor, rentFilters, namesState, RENT_KINDS, SHOWN };
