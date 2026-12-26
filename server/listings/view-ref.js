'use strict';

/**
 * Views on every listing (the owner, 12-25: "add the views feature to everything else"), through the one shared system,
 * openvibe-shared ov-views.js: a card with data-ov-view="rent:listing:<id>" counts its impression after a second on
 * screen, a <span data-ov-view-count> in its meta line fills itself with the eye and Media's number (a number it could
 * not read is left out, never a 0), and the listing's page names what it shows with data-ov-view-open on <main>
 * (4.532.0+). Rent keeps no counter of its own and does not know Media's number, so it writes no data-ov-views.
 *
 * One listing has one ref everywhere, on Rent and on Homes: rent:listing:<id>. Only a listing anyone may see is counted:
 * active and not past expires_at, the rule search() and the search index use. A hidden, expired or removed listing
 * (which only its owner or staff can open) carries no ref and no count place. No creator is sent: the poster is never
 * public on Rent.
 */

const listings = require('./listings');

/** Whether everyone may see this listing now, so that it is counted and its number shown. */
function counted(row, nowMs) {
    return Boolean(row) && listings.isListingId(row.id) && row.state === 'active' && new Date(row.expires_at).getTime() > nowMs;
}

/** "rent:listing:<id>", or null for a listing that is not counted. */
function viewRef(row, nowMs) {
    return counted(row, nowMs) ? `rent:listing:${row.id}` : null;
}

module.exports = { counted, viewRef };
