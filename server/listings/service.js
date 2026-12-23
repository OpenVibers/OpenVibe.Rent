'use strict';

/**
 * Posting rules that need the database, shared by the API (http/api.js) and the form (http/pages.js) so the two
 * doors enforce the same numbers:
 *
 *   a person, never an app or a service   (the guard lives in http/api.js and http/pages.js)
 *   at most 10 active listings per person
 *   at most 5 new listings a day (UTC)
 *   30 days until expiry, renewable by the owner
 *
 * The refusal is { ok: false, code, detail } — an API problem+json, or the sentence the form re-renders with.
 *
 * The two counts and the insert run in one transaction that first takes a lock for this owner alone
 * (pg_advisory_xact_lock, released at commit, so PgBouncer's transaction mode is fine): a person's submissions that
 * arrive together are counted one after the other, and the sixth of the day or the eleventh active one is refused
 * however close together they came. Other people never wait on it.
 *
 * Renewing an expired listing makes it active again, so it counts against the same 10 and takes the same lock: an
 * owner at 10 active cannot bring an eleventh back by renewing it, however the renewals and posts interleave. A
 * renewal is not a new posting, so the daily cap does not apply to it. Showing a hidden listing again is the same:
 * it counts against the 10 under the same lock, so hiding one, posting a tenth and showing the hidden one again is
 * refused rather than leaving eleven active.
 */
const listings = require('./listings');
const store = require('./store');

/** One lock per owner, in a namespace of its own: the key is a 64-bit hash of the owner id. */
const lockOwner = (s, owner) => s.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`rent.listing.post:${owner}`]);

const limitActive = () => ({ ok: false, code: 'listing.limit_active', detail: `You already have ${listings.MAX_ACTIVE} active listings (the most one person can have). Hide or delete one first — /mine lists them.` });

/** Post a listing for a person, or say why not. */
const create = (s, owner, fields) => s.tx(async () => {
    await lockOwner(s, owner);
    const active = await store.countActiveByOwner(s, owner);
    if (active >= listings.MAX_ACTIVE) return limitActive();
    const today = await store.countCreatedToday(s, owner);
    if (today >= listings.MAX_PER_DAY) {
        return { ok: false, code: 'listing.limit_daily', detail: `You have posted ${listings.MAX_PER_DAY} listings today (the most one person can post in a day). Try again tomorrow.` };
    }
    const now = s.now();
    const row = await store.insert(s, {
        id: s.newId('rnt'),
        owner,
        kind: fields.kind, title: fields.title, description: fields.description,
        price: fields.price, currency: fields.currency, period: fields.period,
        city: fields.city, region: fields.region, country: fields.country, neighbourhood: fields.neighbourhood,
        bedrooms: fields.bedrooms, available_from: fields.availableFrom, contact_url: fields.contactUrl,
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + listings.EXPIRY_DAYS * store.DAY_MS).toISOString(),
    });
    return { ok: true, row };
});

/**
 * Renew a person's own listing for 30 days from now, or say why not. The row is read again under the lock: it may
 * have been deleted, removed by staff or already renewed since the caller loaded it.
 */
const renew = (s, owner, id) => s.tx(async () => {
    await lockOwner(s, owner);
    const row = await store.get(s, id);
    if (!row || row.owner !== owner) return { ok: false, code: 'listing.not_found', detail: 'No such listing.' };
    if (row.state === 'removed') return { ok: false, code: 'listing.removed', detail: 'Staff removed this listing; it cannot be renewed.' };
    if (row.state === 'expired' && await store.countActiveByOwner(s, owner) >= listings.MAX_ACTIVE) return limitActive();
    return { ok: true, row: await store.renew(s, id) };
});

/**
 * Change a person's own listing: its words (`fields`, the columns store.update takes, or none) and, when `state` is
 * given, hide it or show it again. Read again under the lock like renew; showing a hidden listing makes it active, so
 * it is refused at 10 active. An expired listing stays expired (renew brings it back) and a removed one is refused.
 * The state is written only when it changes, and only over the state read here, so a concurrent staff decision or
 * report hide is never written back over.
 */
const edit = (s, owner, id, { fields = null, state = null } = {}) => s.tx(async () => {
    await lockOwner(s, owner);
    const row = await store.get(s, id);
    if (!row || row.owner !== owner) return { ok: false, code: 'listing.not_found', detail: 'No such listing.' };
    if (row.state === 'removed') return { ok: false, code: 'listing.removed', detail: 'Staff removed this listing; it can no longer be edited.' };
    const move = state && row.state !== 'expired' && state !== row.state ? state : null;
    if (move === 'active' && await store.countActiveByOwner(s, owner) >= listings.MAX_ACTIVE) return limitActive();
    let after = row;
    if (fields && Object.keys(fields).length) after = await store.update(s, id, fields);
    if (move) after = await store.moveState(s, id, row.state, move);
    return { ok: true, row: after };
});

/** Who may change a listing: the person who posted it. Staff act through POST /listings/:id/state, not as its owner. */
const isOwner = (requester, row) => Boolean(row) && row.owner === requester;

module.exports = { create, renew, edit, isOwner };
