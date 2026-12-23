'use strict';
/**
 * OpenVibe.Homes (server/homes): the buying side of Rent, served by this process for the openvibe.homes host.
 *   - one place opens every for-sale site's search, the government and bank homes, and the state's records directory;
 *   - Redfin only with a ZIP (its city pages need its own ids); a place outside the US gets nothing guessed;
 *   - the mortgage arithmetic is the standard amortisation, and bad input is refused;
 *   - the Homes host gets Homes' pages and name, Rent's host is untouched, and the records and calculator work.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const sites = require('../server/homes/sites');
const { monthly } = require('../server/homes/mortgage');

const SLC = { city: 'Salt Lake City', state: 'UT', country: 'us', postcode: '84111' };
const urls = (links) => Object.fromEntries(links.map((l) => [l.id, l.url]));
const nominatimSlc = [{
    lat: '40.7596198', lon: '-111.8867975', display_name: 'Salt Lake City, Salt Lake County, Utah, 84111, United States',
    boundingbox: ['40.6996', '40.8533', '-112.1015', '-111.7393'],
    address: { city: 'Salt Lake City', county: 'Salt Lake County', state: 'Utah', 'ISO3166-2-lvl4': 'US-UT', postcode: '84111', country: 'United States', country_code: 'us' },
}];
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
// A state named Georgia and no country: nobody said it is in the United States.
const nominatimCountrylessGeorgia = [{ lat: '33.749', lon: '-84.388', display_name: 'Atlanta, Georgia', boundingbox: ['33.64', '33.89', '-84.55', '-84.29'], address: { city: 'Atlanta', state: 'Georgia' } }];
const housingFetchImpl = async (url) => {
    const u = new URL(String(url));
    if (!u.pathname.endsWith('/search')) return json({ features: [] });
    return json(/atlanta/i.test(u.searchParams.get('q') || '') ? nominatimCountrylessGeorgia : nominatimSlc);
};

(async () => {
    await check('homes for sale: every site at the place, with the filters each takes; Redfin by ZIP only', () => {
        const u = urls(sites.linksFor(SLC, { kind: 'home', maxPrice: 500000, minBeds: 3 }));
        assert.deepStrictEqual(Object.keys(u), ['zillow', 'realtor', 'redfin', 'homes', 'trulia', 'craigslist']);
        assert.strictEqual(u.zillow, 'https://www.zillow.com/salt-lake-city-ut/');
        assert.strictEqual(u.realtor, 'https://www.realtor.com/realestateandhomes-search/Salt-Lake-City_UT/beds-3/price-na-500000');
        assert.strictEqual(u.redfin, 'https://www.redfin.com/zipcode/84111');
        assert.strictEqual(u.homes, 'https://www.homes.com/salt-lake-city-ut/');
        assert.strictEqual(u.trulia, 'https://www.trulia.com/UT/Salt_Lake_City/');
        assert.strictEqual(u.craigslist, 'https://www.craigslist.org/search/city/salt-lake-city-ut?cat=rea&max_price=500000&min_bedrooms=3');
        assert.ok(!('redfin' in urls(sites.linksFor({ ...SLC, postcode: null }, { kind: 'home' }))), 'no ZIP, no Redfin');
        assert.deepStrictEqual(sites.linksFor({ city: 'Toronto', state: 'ON', country: 'ca' }, { kind: 'home' }), [], 'outside the US: nothing guessed');
        assert.deepStrictEqual(sites.linksFor({ city: 'Atlanta', state: 'GA', country: null }, { kind: 'home' }), [], 'no country: not counted as the US');
        assert.ok(sites.linksFor({ ...SLC, country: 'united states' }, { kind: 'home' }).length > 0, 'a US name with no code is the US');
    });

    await check('foreclosures, land and commercial; the records directory per state', () => {
        assert.deepStrictEqual(urls(sites.linksFor(SLC, { kind: 'foreclosure' })), {
            hud: 'https://www.hudhomestore.gov/searchresult?citystate=UT',
            homepath: 'https://homepath.fanniemae.com/property-finder?location=Salt+Lake+City%2C+UT',
            auction: 'https://www.auction.com/residential/ut',
        });
        assert.deepStrictEqual(Object.keys(urls(sites.linksFor(SLC, { kind: 'land' }))), ['craigslist', 'landwatch']);
        assert.strictEqual(urls(sites.linksFor(SLC, { kind: 'land' })).landwatch, 'https://www.landwatch.com/utah-land-for-sale/salt-lake-city');
        assert.strictEqual(urls(sites.linksFor(SLC, { kind: 'commercial' })).loopnet, 'https://www.loopnet.com/search/commercial-real-estate/salt-lake-city-ut/for-sale/');
        assert.strictEqual(sites.recordsUrl('UT'), 'https://publicrecords.netronline.com/state/UT');
        assert.strictEqual(sites.recordsUrl('ZZ'), null);
    });

    await check('the mortgage: standard amortisation, the extras per month, bad input refused', () => {
        const m = monthly({ price: '400,000', downPercent: 20, ratePercent: 6, years: 30, taxPerYear: 3600, insurancePerYear: 1200, hoaPerMonth: 50 });
        assert.strictEqual(m.loan, 320000);
        assert.strictEqual(m.principalAndInterest, 1918.56);
        assert.strictEqual(m.total, 1918.56 + 300 + 100 + 50);
        assert.strictEqual(m.payments, 360);
        assert.strictEqual(monthly({ price: 120000, downPercent: 0, ratePercent: 0, years: 10 }).principalAndInterest, 1000, 'no interest: the loan over the months');
        assert.ok(monthly({ price: 0, downPercent: 20, ratePercent: 6, years: 30 }).error);
        assert.ok(monthly({ price: 300000, downPercent: 20, ratePercent: 6, years: 17 }).error, 'only real terms');
    });

    const t = await boot({ housingFetchImpl, env: { RENT_HOMES_URL: 'https://openvibe.homes' } });
    // fetch() drops a Host header; the Homes host needs a plain http request.
    const homes = (path) => new Promise((resolve, reject) => {
        const u = new URL(t.base + path);
        require('http').get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: { Host: 'openvibe.homes' } }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        }).on('error', reject);
    });
    try {
        await check('Homes owns its OAuth callback and silent session', async () => {
            const started = await homes('/auth/login?silent=1&next=%2Fmortgage');
            assert.strictEqual(started.status, 302);
            const u = new URL(started.headers.location);
            assert.strictEqual(u.searchParams.get('redirect_uri'), 'https://openvibe.homes/auth/callback');
            assert.strictEqual(u.searchParams.get('prompt'), 'none');
            const page = await homes('/');
            assert.ok(page.text.includes('"silentLogin":"/auth/login?silent=1&next={url}"'));
            assert.ok(page.text.includes('"sessionUrl":"/auth/me"'));
        });
        await check('the Homes host: its own home page and name; Rent\'s host is untouched', async () => {
            const r = await homes('/');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('Buying a home?') && r.text.includes('OpenVibe.Homes'));
            // 12-08 walk: the browser's own history list under Where covered the price and the submit button.
            const search = await homes('/search');
            assert.ok(/<input id="hq" [^>]*autocomplete="off"/.test(search.text), 'Where has no browser history list over the form');
            assert.ok(/<input id="hq" [^>]*data-ov-trending="off"/.test(search.text), 'nor the trending-searches list (12-09 walk): Where is a place');
            const up = await homes('/updates');
            assert.strictEqual(up.status, 200, 'the update log, as on every OpenVibe site');
            assert.ok(up.text.includes('What shipped on OpenVibe.Homes') && up.text.includes('data-ov-shipped'));
            assert.ok(/<script type="application\/ld\+json">[^<]*"@type":"WebSite"[^<]*"name":"OpenVibe.Homes"/.test(r.text), 'the home says what the site is (JSON-LD)');
            assert.ok(r.text.includes('<link rel="canonical" href="https://openvibe.homes/">'), 'its own canonical');
            assert.ok(r.text.includes('What homes are worth in the largest cities') && r.text.includes('href="/in/ny/new-york"'), 'the largest cities\' home values, each opening its city page');
            assert.ok(r.text.includes('Where homes cost least and most') && r.text.includes('Homes by state'), 'the cheapest and dearest big cities, and every state');
            // The same front-page shape as Rent's: the search first, the cities as a rail of cards with All N, the parts
            // read once folded, the site's places as a launcher.
            assert.ok(/<form class="ovk-find(?: home-find)?" method="get" action="\/search" role="search">/.test(r.text), 'the search is the kit\'s pill');
            // Bars, dearest first, as on Rent's home (2026-11-01): a rail of cards drew the same map icon for every city.
            assert.ok(/<ol class="home-bars" aria-labelledby="h-cities">/.test(r.text) && /<a class="home-more" href="\/in">All \d+ cities/.test(r.text), 'the cities are bars with All N');
            assert.ok(!/ovk-card--map/.test(r.text), 'no placeholder map cards');
            assert.ok(/<details class="ovk-fold" id="range">/.test(r.text) && /<details class="ovk-fold" id="states">/.test(r.text) && /<details class="ovk-fold" id="sites">/.test(r.text), 'the ranks, the states and the sites are folds');
            assert.ok(/<section class="sc-sec sc-apps-sec" id="places"/.test(r.text) && r.text.includes('href="/records"') && r.text.includes('href="/mortgage"'), 'the places as a launcher');
            assert.ok(r.text.includes('Questions people ask') && /"@type":"FAQPage"/.test(r.text) && /"@type":"ItemList"/.test(r.text), 'the questions shown are the FAQPage; the cities are an ItemList');
            assert.ok(!r.text.includes('Where home prices moved'), 'no price-trend block without FHFA rows');
            const rent = await t.get('/');
            assert.ok(!rent.text.includes('Buying a home?'), 'Rent still serves Rent');
            assert.strictEqual((await homes('/listings')).status, 404, 'Rent\'s pages are not on the Homes host');
        });

        await check('a search: every site, the area\'s records and a link back to renting', async () => {
            const r = await homes('/search?q=Salt+Lake+City&kind=home&max=500000&beds=3');
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.ok(r.text.includes('Homes for sale near Salt Lake City, UT'));
            assert.ok(r.text.includes('href="https://www.zillow.com/salt-lake-city-ut/" target="_blank" rel="noopener nofollow"'));
            assert.ok(r.text.includes('href="https://www.redfin.com/zipcode/84111"'));
            assert.ok(r.text.includes('https://publicrecords.netronline.com/state/UT'));
            assert.ok(r.text.includes('https://openvibe.rent/everywhere?q=Salt+Lake+City'));
            assert.ok(r.text.includes('noindex'), 'a result page is not indexed');
        });

        await check('a search for a place with no country is not treated as the US', async () => {
            const r = await homes('/search?q=Atlanta&kind=home');
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.ok(r.text.includes('covers the United States for now'));
            assert.ok(!r.text.includes('zillow.com') && !r.text.includes('publicrecords.netronline.com/state/GA'), 'no US sites or records for it');
        });

        await check('homes posted on OpenVibe.Rent: live, for sale, this city and state; said where from; Rent keeps contact and reports; a failed read is not "none"', async () => {
            const { post } = require('./helpers/rent');
            const SEARCH = '/search?q=Salt+Lake+City&kind=home';
            const none = await homes(SEARCH);
            assert.ok(none.text.includes('Nobody has posted one for sale in Salt Lake City, UT on OpenVibe.Rent yet.'), 'nothing posted: said plainly');
            const kim = t.network.addUser('kim');
            const lee = t.network.addUser('lee');
            const sale = { kind: 'house', period: 'once', currency: 'USD', country: 'US', city: 'Salt Lake City', region: 'UT', neighbourhood: 'Sugar House', price: 450000, bedrooms: 3 };
            const make = async (as, over) => {
                const r = await post(t, as, { ...sale, ...over });
                assert.strictEqual(r.status, 201, r.text);
                return r.json().id;
            };
            const bungalow = await make(kim, { title: 'Craftsman bungalow with a big yard', contact_url: 'https://example.com/secret-contact-bungalow' });
            const condo = await make(kim, { kind: 'apartment', region: 'Utah', title: 'Corner condo by the library', bedrooms: 1 });
            await make(kim, { period: 'month', title: 'House to rent by the month' });
            await make(kim, { region: 'ID', title: 'Same city name in Idaho' });
            await make(lee, { region: '', title: 'A house that names no state' });
            await make(lee, { kind: 'parking', title: 'A garage for sale' });
            const expired = await make(lee, { title: 'A listing whose days are up' });
            const hidden = await make(lee, { title: 'A listing hidden by reports' });
            const db = t.ctx.s.db;
            await db.query('UPDATE rent_listings SET expires_at = $2 WHERE id = $1', [expired, '2000-01-01T00:00:00.000Z']);
            await db.query("UPDATE rent_listings SET state = 'hidden' WHERE id = $1", [hidden]);

            // Signed in on Rent or not, Homes shows the same: Rent's sign-in decides the contact link, on Rent.
            const r = await homes(SEARCH);
            const section = r.text.slice(r.text.indexOf('id="h-posted"'), r.text.indexOf('</section>', r.text.indexOf('id="h-posted"')));
            assert.ok(section.includes(`href="https://openvibe.rent/listings/${bungalow}"`) && section.includes('Craftsman bungalow with a big yard'));
            assert.ok(section.includes(`href="https://openvibe.rent/listings/${condo}"`), 'a condo for sale is a home too; "Utah" names the state');
            assert.ok(section.indexOf(condo) < section.indexOf(bungalow), 'newest first');
            assert.ok(section.includes('<b>450,000 USD</b> · Sugar House, Salt Lake City · 3 bedrooms') && !section.includes('USD once'), 'a sale price, not a period');
            assert.strictEqual((section.match(/Posted on OpenVibe.Rent/g) || []).length, 2, 'each one says where it came from');
            for (const gone of ['by the month', 'Idaho', 'names no state', 'garage', 'days are up', 'hidden by reports']) assert.ok(!section.includes(gone), `not eligible: ${gone}`);
            assert.ok(section.includes('contact, reports and changes happen there') && section.includes('OpenVibe does not handle payments'));
            assert.ok(section.includes('href="https://openvibe.rent/listings?city=Salt+Lake+City&amp;country=US&amp;period=once"'));
            assert.ok(!r.text.includes('secret-contact-bungalow') && !r.text.includes(kim.subject) && !/<form[^>]*report/i.test(r.text), 'no contact link, owner or report form on Homes');
            const signed = await new Promise((resolve, reject) => {
                const u = new URL(t.base + SEARCH);
                require('http').get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: { Host: 'openvibe.homes', Cookie: t.signIn(kim) } }, (res) => {
                    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
                }).on('error', reject);
            });
            assert.ok(signed.includes(bungalow) && !signed.includes('secret-contact-bungalow'), 'a Rent session changes nothing on Homes');
            assert.ok(!(await homes('/search?q=Salt+Lake+City&kind=land')).text.includes('id="h-posted"'), 'land has no Rent kind: no section');

            // Many newer homes for sale in a same-named city of another state, or naming no state: the state is part of
            // the read, so they cannot push this state's homes out of it and leave "nobody has posted" on the page.
            const store = require('../server/listings/store');
            const s = t.ctx.s;
            for (let n = 0; n < 120; n += 1) {
                await store.insert(s, {
                    ...sale, id: s.newId('rnt'), owner: `other-${n}`, title: `Same city name, elsewhere ${n}`, description: 'A house for sale.',
                    kind: n % 2 ? 'apartment' : 'house', region: n % 3 ? 'ID' : null, contact_url: null, available_from: null,
                    created_at: s.iso(), expires_at: new Date(s.now() + 86_400_000).toISOString(),
                });
            }
            const crowded = await homes(SEARCH);
            const crowdedSection = crowded.text.slice(crowded.text.indexOf('id="h-posted"'), crowded.text.indexOf('</section>', crowded.text.indexOf('id="h-posted"')));
            assert.ok(crowdedSection.includes(`/listings/${bungalow}"`) && crowdedSection.includes(`/listings/${condo}"`), 'newer listings elsewhere do not crowd this state out');
            assert.ok(!crowdedSection.includes('Nobody has posted') && !crowdedSection.includes('elsewhere'), 'nor are they shown');

            // The store fails: the page says so, and never "nobody has posted".
            const many = db.many;
            db.many = async (sql, values) => { if (/FROM rent_listings/.test(sql)) throw new Error('connection reset'); return many.call(db, sql, values); };
            let failed;
            try { failed = await homes(SEARCH); } finally { db.many = many; }
            assert.strictEqual(failed.status, 200);
            assert.ok(failed.text.includes('can&#39;t be shown right now') || failed.text.includes('can\'t be shown right now'), 'the failure is said');
            assert.ok(!failed.text.includes('Nobody has posted') && !failed.text.includes(bungalow), 'a failed read is not an empty list');
            assert.ok(failed.text.includes('zillow.com'), 'the rest of the search still works');
        });

        await check('records and the calculator pages; crawl files for the host', async () => {
            const rec = await homes('/records');
            assert.ok(rec.text.includes('href="https://publicrecords.netronline.com/state/UT"') && rec.text.includes('Utah'));
            const calc = await homes('/mortgage?price=400000&down=20&rate=6&years=30&tax=3600&ins=1200&hoa=50');
            assert.ok(calc.text.includes('About $2,368.56 a month'), calc.text.slice(0, 400));
            assert.match((await homes('/robots.txt')).text, /Sitemap: https:\/\/openvibe\.homes\/sitemap\.xml/);
            assert.ok((await homes('/sitemap.xml')).text.includes('<loc>https://openvibe.homes/mortgage</loc>'));
            // SEO-33: llms.txt, then every page in full.
            const llms = await homes('/llms.txt');
            const full = await homes('/llms-full.txt');
            assert.strictEqual(llms.status, 200);
            assert.ok(llms.text.includes('(https://openvibe.homes/index.md)'), 'home link points at its Markdown twin');
            assert.ok(llms.text.includes('\n## Optional\n'), 'llms.txt has an Optional section');
            assert.strictEqual(full.status, 200);
            assert.ok(full.text.startsWith('# OpenVibe.Homes'));
            // M6-1: the home page leads the pages in full with its searched title and description, then the search.
            assert.ok(full.text.includes('## The pages in full\n\n### OpenVibe.Homes: Homes for Sale, Every Site One Search\nURL: https://openvibe.homes/\n\nHomes for sale: search every listing site in one place, with Census median home values by city and links to county property records.\n\n### Search every site\nURL: https://openvibe.homes/search\n'), full.text.slice(full.text.indexOf('## The pages in full'), full.text.indexOf('## The pages in full') + 600));
            assert.ok(full.text.length > 1000, `${full.text.length} characters`);
            assert.ok(full.text.startsWith(llms.text), 'llms.txt is unchanged and leads it');
        });

        await check('homes by city: the median value (the top code as a range), the mortgage on it, renting there, every site, nearby; in the sitemap', async () => {
            const a = await homes('/in/tx/austin');
            assert.strictEqual(a.status, 200);
            assert.ok(a.text.includes('<h1>Buying a home in Austin, TX</h1>') && a.text.includes('$555,300') && a.text.includes('±$8,017'));
            assert.ok(a.text.includes('href="/mortgage?price=555300&amp;down=20"') || a.text.includes('href="/mortgage?price=555300&down=20"'), 'the calculator with the median price, the rate left to the person');
            assert.ok(a.text.includes('rents for $1,845 a month') && a.text.includes('/in/tx/austin">Rents and every rental site in Austin'), 'its Rent twin');
            // Each figure names its source in its own card (market outcome 5), and who pays us is said once (outcome 3).
            const cardOf = (cls) => a.text.slice(a.text.indexOf(cls), a.text.indexOf('</aside>', a.text.indexOf(cls)));
            assert.match(cardOf('value-card'), /<p class="fig-src"><a href="https:\/\/www\.census\.gov\/programs-surveys\/acs" rel="noopener">Census American Community Survey 5-year estimates<\/a>, 2020–2024 · the ± is its 90% margin of error<\/p>/);
            assert.match(cardOf('<h3>Renting instead?'), /class="fig-src">.*2020–2024 · median gross rent, rent plus utilities/);
            assert.ok(!a.text.includes('class="small muted city-source"'), 'no footnote: the sources are in the cards');
            assert.match(a.text, /<p class="homes-nofee"><b>Nobody pays us for these links, and we sell no leads\.<\/b>/);
            assert.ok(a.text.includes('https://www.zillow.com/austin-tx/') && a.text.includes('href="https://publicrecords.netronline.com/state/TX"'));
            assert.match(a.text, /<meta name="robots" content="index, follow">/);
            const pa = await homes('/in/ca/palo-alto');
            assert.ok(pa.text.includes('$2,000,000 or more') && !pa.text.includes('$2,000,001'), 'the top code is a range, never a price');
            assert.ok(pa.text.includes('href="/mortgage"'), 'no median price to carry into the calculator');
            assert.strictEqual((await homes('/in/tx/nowhere')).status, 404);
            assert.ok((await homes('/in/tx')).text.includes('Buying a home in Texas'));
            assert.ok((await homes('/in')).text.includes('href="/in/vt"'));
            const map = (await homes('/sitemap.xml')).text;
            assert.ok(map.includes('<loc>https://openvibe.homes/in/tx/austin</loc>') && map.includes('<loc>https://openvibe.homes/in</loc>'));
        });
    } finally { await t.close(); }
    done();
})();
