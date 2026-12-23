'use strict';
/**
 * A posting is queued for OpenVibe.Search and the AI screen only once its transaction has committed
 * (server/listings/store.js touched, inside service.js create's transaction): a flush that starts at the moment the
 * listing is queued, from outside that transaction as a timer would, finds the committed row and sends it; a posting
 * that rolls back queues nothing. Both doors that post (POST /api/v1/listings and the /post form) are covered.
 *
 * The probes wrap the real search and screen queues. When a listing is queued they note whether a transaction is still
 * open, read the row from outside it, and flush both queues at once from outside it. Before the fix the listing was
 * queued inside the posting transaction: on PostgreSQL the flush read no row, tombstoned it or called it gone, and
 * dropped it; on PGlite (one connection, transactions take turns) the open transaction is what the probe sees.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { SAME, listing, post } = require('./helpers/rent');
const service = require('../server/listings/service');
const listingRules = require('../server/listings/listings');

(async () => {
    const screened = [];
    const ai = { run: async (key, input, opts) => { screened.push(opts.target.id); return { runId: `run_${screened.length}`, output: { action: 'allow', spans: [] } }; } };
    const t = await boot({ ai });
    const { s, search, screen } = t.ctx;

    /** Every time a listing is queued: the id, which queue, whether a transaction was open, and what a flush saw. */
    const queued = [];
    const pendingWork = [];
    for (const [name, q] of [['search', search], ['screen', screen]]) {
        const real = q.touch;
        q.touch = (id) => {
            real(id);
            const inTx = s.db.inTransaction();
            // Outside the transaction, as another request or a timer is: read the row and flush the queue right now.
            const seen = s.db.detached(() => s.db.maybe('SELECT id FROM rent_listings WHERE id = $1', [id]));
            const flushed = s.db.detached(() => q.settle());
            queued.push({ name, id: String(id), inTx, seen });
            pendingWork.push(seen, flushed);
        };
    }
    const settleAll = async () => {
        while (pendingWork.length) await Promise.all(pendingWork.splice(0));
        await search.settle();
        await screen.settle();
    };
    const documents = async (id) => (await s.db.many('SELECT envelope FROM event_outbox ORDER BY id')).map((r) => r.envelope)
        .filter((e) => e.payload && e.payload.id === id).map((e) => e.event_type);

    const viaApi = (user, over = {}) => post(t, user, over);
    const viaForm = (user, over = {}) => {
        const f = listing(over);
        return t.get('/post', { as: user, headers: SAME, form: { ...f, price: String(f.price), bedrooms: String(f.bedrooms) } });
    };
    const idOf = (r) => (r.headers.get('location') || '').split('/').pop();
    const doors = [['the API', viaApi, 201], ['the form', viaForm, 303]];

    /** Make the posting transaction fail after its INSERT (the read-back of the new row), once. */
    let armed = false;
    let fired = 0;
    const realMaybe = s.db.maybe;
    s.db.maybe = (text, values) => {
        if (armed && s.db.inTransaction() && /^SELECT \* FROM rent_listings WHERE id = \$1$/.test(String(text))) {
            armed = false;
            fired++;
            return Promise.reject(new Error('read-back failed (test)'));
        }
        return realMaybe(text, values);
    };

    try {
        for (const [door, send, ok] of doors) {
            await check(`posted through ${door}: queued after commit, and a flush at that moment sends it to Search and the screen`, async () => {
                const who = t.network.addUser(`queue-${ok}`);
                const from = queued.length;
                const r = await send(who, { title: `Queued after commit via ${door}` });
                assert.strictEqual(r.status, ok, r.text.slice(0, 200));
                const id = idOf(r);
                assert.match(id, /^rnt_/);
                await settleAll();
                const mine = queued.slice(from).filter((x) => x.id === id);
                assert.deepStrictEqual(mine.map((x) => x.name).sort(), ['screen', 'search'], 'queued once for each');
                for (const x of mine) {
                    assert.strictEqual(x.inTx, false, `${x.name} was queued while the posting transaction was still open`);
                    assert.ok(await x.seen, `${x.name} was queued before the row was visible outside the transaction`);
                }
                assert.deepStrictEqual(await documents(id), ['rent.index_document.upserted'], 'Search got the document, not a tombstone');
                assert.deepStrictEqual(screened.filter((x) => x === id), [id], 'the screen read it once');
            });

            await check(`posted through ${door}, but the transaction rolls back: nothing is queued and nothing is kept`, async () => {
                const who = t.network.addUser(`rollback-${ok}`);
                const from = queued.length;
                const sentBefore = (await s.db.many('SELECT id FROM event_outbox')).length;
                const screenedBefore = screened.length;
                armed = true;
                const r = await send(who, { title: `Rolled back via ${door}` });
                await settleAll();
                assert.strictEqual(fired, door === 'the API' ? 1 : 2, 'the failure really ran inside the posting transaction');
                assert.ok(r.status >= 500, `answered ${r.status}, not success`);
                assert.strictEqual(Number(await s.db.value('SELECT count(*) FROM rent_listings WHERE owner = $1', [`user:${who.subject}`])), 0);
                assert.deepStrictEqual(queued.slice(from).map((x) => `${x.name} ${x.id}`), [], 'a rolled-back posting queues nothing');
                assert.strictEqual((await s.db.many('SELECT id FROM event_outbox')).length, sentBefore, 'no document and no tombstone');
                assert.strictEqual(screened.length, screenedBefore);
            });
        }

        await check('a posting inside a larger transaction that rolls back queues nothing (the savepoint\'s hooks go with it)', async () => {
            const from = queued.length;
            const fields = listingRules.validate(listing({ title: 'Inside a rolled-back outer transaction' })).fields;
            let id = null;
            await assert.rejects(s.tx(async () => {
                const made = await service.create(s, 'user:outer-rollback', fields);
                assert.ok(made.ok);
                id = made.row.id;
                throw new Error('outer rollback (test)');
            }), /outer rollback/);
            await settleAll();
            assert.ok(id);
            assert.strictEqual(await s.db.maybe('SELECT id FROM rent_listings WHERE id = $1', [id]), null);
            assert.deepStrictEqual(queued.slice(from), []);
            assert.deepStrictEqual(await documents(id), []);
        });

        await check('control: the probe does see a listing queued while a transaction is open', async () => {
            const from = queued.length;
            await s.tx(async () => { search.touch('rnt_control'); });
            await settleAll();
            assert.deepStrictEqual(queued.slice(from).map((x) => [x.name, x.inTx]), [['search', true]]);
        });

        await check('writes outside a transaction are still queued at once', async () => {
            const who = t.network.addUser('outside');
            const made = await viaApi(who, { title: 'Renewed outside any transaction' });
            assert.strictEqual(made.status, 201);
            const id = made.json().id;
            await settleAll();
            const from = queued.length;
            const r = await t.get(`/api/v1/listings/${id}/renew`, { as: who, method: 'POST', headers: SAME });
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.deepStrictEqual(queued.slice(from).map((x) => [x.name, x.id, x.inTx]), [['search', id, false], ['screen', id, false]]);
            await settleAll();
        });
    } finally {
        s.db.maybe = realMaybe;
        await t.close();
    }
    done();
})();
