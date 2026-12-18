import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../api/src/lib/core.js';
import { createMemoryStore } from '../api/src/lib/store.js';

function client(store) {
  const local = {};
  const call = async (method, path, body, now) => {
    const headers = {};
    if (local.participantId) headers['x-participant'] = local.participantId;
    if (local.hostToken) headers['x-host-token'] = local.hostToken;
    return handle(store, { method, path, headers, body }, now);
  };
  return { local, call };
}

async function openTable(store, name = 'Alice') {
  const host = client(store);
  const res = await host.call('POST', '/tables', { name });
  assert.equal(res.status, 201);
  Object.assign(host.local, { participantId: res.body.participantId, hostToken: res.body.hostToken });
  return { host, tableId: res.body.tableId };
}

async function joinAs(store, tableId, name) {
  const c = client(store);
  const res = await c.call('POST', `/tables/${tableId}/participants`, { name });
  assert.equal(res.status, 200);
  c.local.participantId = res.body.participantId;
  return c;
}

test('due client: bozze sommate per codice, presenti e invii contati separatamente', async () => {
  const store = createMemoryStore();
  const { host, tableId } = await openTable(store);
  const bruno = await joinAs(store, tableId, 'Bruno');

  let s = (await bruno.call('GET', `/tables/${tableId}`)).body;
  assert.deepEqual(s.counts, { joined: 2, present: 2, submitted: 0 });
  assert.equal(s.isHost, false);
  assert.equal(s.round.items.length, 0);

  await host.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '42', qty: 2 }, { code: '7', qty: 1 }] });
  s = (await bruno.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '42', qty: 1 }, { code: '105b', qty: 3 }] })).body;

  assert.deepEqual(s.round.items.map(({ code, qty }) => [code, qty]), [['7', 1], ['42', 3], ['105B', 3]]);
  assert.equal(s.round.totalDishes, 7);
  assert.equal(s.counts.submitted, 2);
  assert.deepEqual(s.me.submission.items, [{ code: '42', qty: 1 }, { code: '105B', qty: 3 }]);

  const raw = JSON.stringify(s);
  assert.ok(!raw.includes(host.local.hostToken) && !raw.includes(host.local.participantId), 'nessun segreto altrui esposto');
});

test('presenza: chi non fa polling da più di 20s non risulta presente', async () => {
  const store = createMemoryStore();
  const t0 = Date.now();
  const { host, tableId } = await openTable(store);
  await joinAs(store, tableId, 'Bruno');
  const s = (await host.call('GET', `/tables/${tableId}`, null, t0 + 25_000)).body;
  assert.deepEqual(s.counts, { joined: 2, present: 1, submitted: 0 });
});

test('nuovo giro: solo il capotavola, parte vuoto e il giro precedente resta nello storico', async () => {
  const store = createMemoryStore();
  const { host, tableId } = await openTable(store);
  const bruno = await joinAs(store, tableId, 'Bruno');
  await bruno.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '12', qty: 2 }] });

  const denied = await bruno.call('POST', `/tables/${tableId}/rounds`);
  assert.equal(denied.status, 403);

  const s = (await host.call('POST', `/tables/${tableId}/rounds`)).body;
  assert.equal(s.round.n, 2);
  assert.equal(s.round.items.length, 0);
  assert.equal(s.counts.submitted, 0);
  assert.equal(s.history[0].n, 1);
  assert.deepEqual(s.history[0].items.map(({ code, qty }) => [code, qty]), [['12', 2]]);

  // un invio pensato per il giro 1 non finisce nel giro 2
  const stale = await bruno.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '99', qty: 1 }] });
  assert.equal(stale.status, 409);
});

test('isolamento: tavoli diversi non condividono piatti né partecipanti', async () => {
  const store = createMemoryStore();
  const a = await openTable(store, 'A');
  const b = await openTable(store, 'B');
  assert.notEqual(a.tableId, b.tableId);
  await a.host.call('PUT', `/tables/${a.tableId}/submission`, { round: 1, items: [{ code: '1', qty: 5 }] });

  const sb = (await b.host.call('GET', `/tables/${b.tableId}`)).body;
  assert.equal(sb.round.items.length, 0);
  assert.equal(sb.counts.joined, 1);

  // un partecipante di A non può scrivere su B, né il token di A avviare giri su B
  const cross = await a.host.call('PUT', `/tables/${b.tableId}/submission`, { round: 1, items: [{ code: '1', qty: 1 }] });
  assert.equal(cross.status, 403);
  assert.equal((await a.host.call('POST', `/tables/${b.tableId}/rounds`)).status, 403);
  assert.equal((await a.host.call('GET', '/tables/inesistente-ma-lungo-abbastanza')).status, 404);
});

test('modifica: ritirare l’invio lo toglie dal foglietto; righe non valide rifiutate', async () => {
  const store = createMemoryStore();
  const { host, tableId } = await openTable(store);
  await host.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '3', qty: 1 }] });
  const s = (await host.call('DELETE', `/tables/${tableId}/submission`, { round: 1 })).body;
  assert.equal(s.round.items.length, 0);
  assert.equal(s.me.submission, null);

  for (const items of [[], [{ code: 'abc', qty: 1 }], [{ code: '4', qty: 0 }], [{ code: '4', qty: 51 }]]) {
    assert.equal((await host.call('PUT', `/tables/${tableId}/submission`, { round: 1, items })).status, 400);
  }
});
