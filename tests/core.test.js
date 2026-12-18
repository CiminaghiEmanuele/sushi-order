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

async function openTable(store, name = 'Alice', adminPassword = 'wasabi') {
  const host = client(store);
  const res = await host.call('POST', '/tables', { name, adminPassword });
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
  const doc = await store.get(tableId);
  assert.ok(!raw.includes(doc.admin.hash) && !raw.includes(doc.admin.salt) && !JSON.stringify(doc).includes('wasabi'), 'password solo come hash, mai esposta');
});

test('presenza: chi non fa polling da più di 20s non risulta presente', async () => {
  const store = createMemoryStore();
  const t0 = Date.now();
  const { host, tableId } = await openTable(store);
  await joinAs(store, tableId, 'Bruno');
  const s = (await host.call('GET', `/tables/${tableId}`, null, t0 + 25_000)).body;
  assert.deepEqual(s.counts, { joined: 2, present: 1, submitted: 0 });
});

test('nuovo ordine: solo con password admin, parte vuoto e l’ordine precedente resta nello storico', async () => {
  const store = createMemoryStore();
  const { host, tableId } = await openTable(store);
  const bruno = await joinAs(store, tableId, 'Bruno');
  await bruno.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '12', qty: 2 }] });

  // nemmeno il token del capotavola basta: serve la password
  assert.equal((await host.call('POST', `/tables/${tableId}/admin/rounds`, {})).status, 403);
  assert.equal((await bruno.call('POST', `/tables/${tableId}/admin/rounds`, { password: 'sbagliata' })).status, 403);
  assert.equal((await host.call('POST', `/tables/${tableId}/rounds`)).status, 404, 'vecchia rotta senza password rimossa');

  const s = (await bruno.call('POST', `/tables/${tableId}/admin/rounds`, { password: ' wasabi ' })).body;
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
  assert.equal((await a.host.call('POST', `/tables/${b.tableId}/admin/rounds`, { password: 'altra-password' })).status, 403);
  assert.equal((await a.host.call('GET', '/tables/inesistente-ma-lungo-abbastanza')).status, 404);
});

test('creazione: la password admin è obbligatoria', async () => {
  const store = createMemoryStore();
  for (const adminPassword of [undefined, '', 'abc', 'x'.repeat(65)]) {
    assert.equal((await client(store).call('POST', '/tables', { name: 'Alice', adminPassword })).status, 400);
  }
});

test('admin: modifica/rimuove piatti altrui, rimuove partecipanti, chiude il tavolo', async () => {
  const store = createMemoryStore();
  const { host, tableId } = await openTable(store);
  const bruno = await joinAs(store, tableId, 'Bruno');
  const carla = await joinAs(store, tableId, 'Carla');
  await bruno.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '42', qty: 3 }, { code: '7', qty: 1 }] });
  await carla.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '9', qty: 1 }] });
  let s = (await host.call('GET', `/tables/${tableId}`)).body;
  const brunoId = s.participants.find((p) => p.name === 'Bruno').id;
  const carlaId = s.participants.find((p) => p.name === 'Carla').id;
  const hostId = s.participants.find((p) => p.isHost).id;
  const admin = (op, body) => host.call('POST', `/tables/${tableId}/admin/${op}`, { password: 'wasabi', ...body });

  // password sbagliata: nessuna modifica
  assert.equal((await bruno.call('POST', `/tables/${tableId}/admin/line`, { password: 'nope', round: 1, participant: brunoId, code: '42', qty: 0 })).status, 403);

  s = (await admin('line', { round: 1, participant: brunoId, code: '42', qty: 1 })).body;
  assert.deepEqual(s.round.items.map(({ code, qty }) => [code, qty]), [['7', 1], ['9', 1], ['42', 1]]);
  s = (await admin('line', { round: 1, participant: brunoId, code: '7', qty: 0 })).body;
  assert.deepEqual(s.round.items.map(({ code, qty }) => [code, qty]), [['9', 1], ['42', 1]]);
  assert.equal((await admin('line', { round: 1, participant: brunoId, code: '7', qty: 1 })).status, 404);

  assert.equal((await admin('remove-participant', { participant: hostId })).status, 409);
  s = (await admin('remove-participant', { participant: carlaId })).body;
  assert.deepEqual(s.counts, { joined: 2, present: 2, submitted: 1 });
  assert.ok(!s.round.items.some((i) => i.code === '9'));
  assert.equal((await carla.call('PUT', `/tables/${tableId}/submission`, { round: 1, items: [{ code: '1', qty: 1 }] })).status, 403);

  s = (await admin('close', {})).body;
  assert.equal(s.closed, true);
  assert.equal((await bruno.call('DELETE', `/tables/${tableId}/submission`, { round: 1 })).status, 409);
  assert.equal((await client(store).call('POST', `/tables/${tableId}/participants`, { name: 'Nuovo' })).status, 409);
});

test('admin: troppi tentativi sbagliati bloccano anche la password giusta per qualche minuto', async () => {
  const store = createMemoryStore();
  const t0 = Date.now();
  const { host, tableId } = await openTable(store);
  const verify = (password, now) => host.call('POST', `/tables/${tableId}/admin/verify`, { password }, now);
  assert.equal((await verify('wasabi', t0)).status, 200);
  for (let i = 0; i < 8; i++) assert.equal((await verify(`x${i}xx`, t0)).status, 403);
  assert.equal((await verify('wasabi', t0 + 1000)).status, 429);
  assert.equal((await verify('wasabi', t0 + 6 * 60_000)).status, 200);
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
