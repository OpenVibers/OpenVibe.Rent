'use strict';

/**
 * OpenVibe.Rent's public feed source for the one network feed (openvibe-shared/feed-source; plan section 10c, feed
 * coverage v2). Network's site-feeds polls GET /api/v1/feed/public on every open site, so Rent publishes its own
 * newest public listings here instead of relying on a hand-written reader in Network.
 *
 * Only what /api/v1/listings already shows without signing in: active, non-expired listings (state = 'active' AND
 * expires_at > now), newest first in the same ULID order as search(). Each row becomes feed.item@1 with its
 * canonical listing page URL, title, and a short plain-text line (kind, price, city/region/country and a description
 * excerpt). A listing with no usable time or title is skipped so the shared normaliseItem never gets a bad item.
 * No contact_url, owner, account, saved search, board, report or internal state ever leaves here; no actor or counts.
 */
const store = require('./listings/store');
const listings = require('./listings/listings');

const SITE = 'rent';
const SITE_NAME = 'Rent';
const ORIGIN = 'https://openvibe.rent';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const CONTROL = /[\u0000-\u001f\u007f]+/g;

/** Stored listing text has no markup by rule, but the feed is a second door: strip tags/scripts before serving. */
function stripMarkup(value) {
    return String(value == null ? '' : value)
        .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/[<>]/g, ' ');
}

/** Plain text: no markup, control characters or runs of spaces, bounded to max. */
const clean = (value, max) => stripMarkup(value).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();

/** An ISO instant for a stored time, or null when it is missing or unparseable. */
function isoOf(value) {
    if (value instanceof Date) {
        const t = value.getTime();
        return Number.isFinite(t) ? new Date(t).toISOString() : null;
    }
    const t = Date.parse(String(value == null ? '' : value));
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** One rent_listings row → one feed item, or null when it has no usable id, title or time. */
function itemOf(row) {
    if (!row || !listings.isListingId(row.id)) return null;
    const title = clean(row.title, 300);
    if (!title) return null;
    const at = isoOf(row.created_at) || isoOf(row.updated_at);
    if (!at) return null;
    const kind = clean(listings.KIND_TEXT[row.kind] || row.kind, 80);
    const price = clean(listings.priceText(row), 120);
    const place = clean([row.city, row.region, row.country].filter(Boolean).join(', '), 160);
    const excerpt = clean(row.description, 300);
    const text = [kind, price, place, excerpt].filter(Boolean).join(' · ').slice(0, 500).trim();
    const item = {
        id: row.id,
        type: 'listing',
        kind: 'update',
        title,
        url: `${ORIGIN}/listings/${encodeURIComponent(row.id)}`,
        at,
    };
    if (text && text.toLowerCase() !== title.toLowerCase()) item.text = text;
    return item;
}

/** The newest live public listings, bounded to 1..100. */
async function list(s, { limit = DEFAULT_LIMIT } = {}) {
    const asked = Number.parseInt(limit, 10);
    const n = Number.isFinite(asked) ? Math.min(MAX_LIMIT, Math.max(1, asked)) : DEFAULT_LIMIT;
    const rows = await store.listFeed(s, n);
    return (Array.isArray(rows) ? rows : []).map(itemOf).filter(Boolean);
}

module.exports = { list, itemOf, SITE, SITE_NAME, ORIGIN };
