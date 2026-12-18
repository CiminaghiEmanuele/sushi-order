// Logica di dominio condivisa fra Azure Functions e server di anteprima locale.
// Non dipende dal trasporto HTTP né dal tipo di storage.
import { randomBytes, createHash, timingSafeEqual, scryptSync } from 'node:crypto';

export const LIMITS = {
  passwordMin: 4,
  passwordMax: 64,
  adminMaxFails: 8,
  adminLockMs: 5 * 60 * 1000,
  nameMax: 24,
  linesMax: 60,
  qtyMax: 50,
  participantsMax: 30,
  roundsMax: 50,
  presenceMs: 20_000,
  heartbeatWriteMs: 5_000,
  tableTtlMs: 48 * 60 * 60 * 1000,
};

const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const CODE_RE = /^[0-9]{1,4}[A-Z]{0,2}$/;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const token = (bytes) => randomBytes(bytes).toString('base64url');
const pubIdOf = (participantId) => createHash('sha256').update(participantId).digest('base64url').slice(0, 12);

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// --- password admin: salvata solo come hash scrypt con sale casuale ---

function cleanPassword(raw) {
  const pwd = typeof raw === 'string' ? raw.trim() : '';
  if (pwd.length < LIMITS.passwordMin || pwd.length > LIMITS.passwordMax) {
    throw new HttpError(400, `La password admin deve avere da ${LIMITS.passwordMin} a ${LIMITS.passwordMax} caratteri.`);
  }
  return pwd;
}

const scrypt = (pwd, salt) => scryptSync(pwd, salt, 32);

function hashPassword(raw) {
  const salt = token(16);
  return { salt, hash: scrypt(cleanPassword(raw), salt).toString('base64url'), fails: 0, lockUntil: 0 };
}

// Ritorna null se la password è giusta, altrimenti l'errore da restituire.
// Registra i tentativi sbagliati nel documento (che va comunque salvato) e blocca dopo troppi errori.
function checkAdmin(doc, raw, now) {
  const a = doc.admin;
  if (!a) return new HttpError(403, 'Questo tavolo non ha una password admin: aprine uno nuovo.');
  if (a.lockUntil > now) {
    return new HttpError(429, `Troppi tentativi sbagliati: riprova fra ${Math.ceil((a.lockUntil - now) / 60_000)} min.`);
  }
  const pwd = typeof raw === 'string' ? raw.trim() : '';
  const expected = Buffer.from(a.hash, 'base64url');
  const ok = pwd.length > 0 && pwd.length <= LIMITS.passwordMax && timingSafeEqual(scrypt(pwd, a.salt), expected);
  if (ok) {
    a.fails = 0;
    return null;
  }
  a.fails = (a.fails ?? 0) + 1;
  if (a.fails >= LIMITS.adminMaxFails) {
    a.fails = 0;
    a.lockUntil = now + LIMITS.adminLockMs;
  }
  return new HttpError(403, 'Password admin sbagliata.');
}

export function cleanName(raw) {
  const name = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.nameMax);
  if (!name) throw new HttpError(400, 'Inserisci un nome.');
  return name;
}

export function normalizeItems(raw) {
  if (!Array.isArray(raw)) throw new HttpError(400, 'Formato righe non valido.');
  const merged = new Map();
  for (const line of raw) {
    const code = String(line?.code ?? '').trim().toUpperCase();
    const qty = Number(line?.qty);
    if (!CODE_RE.test(code)) throw new HttpError(400, `Codice piatto non valido: "${code}".`);
    if (!Number.isInteger(qty) || qty < 1 || qty > LIMITS.qtyMax) {
      throw new HttpError(400, `Quantità non valida per il piatto ${code}.`);
    }
    merged.set(code, Math.min(LIMITS.qtyMax, (merged.get(code) ?? 0) + qty));
  }
  if (merged.size === 0) throw new HttpError(400, 'Il foglietto è vuoto.');
  if (merged.size > LIMITS.linesMax) throw new HttpError(400, 'Troppe righe nel foglietto.');
  return sortItems([...merged].map(([code, qty]) => ({ code, qty })));
}

function sortItems(items) {
  return items.sort((a, b) => parseInt(a.code, 10) - parseInt(b.code, 10) || a.code.localeCompare(b.code));
}

function aggregate(round, participants) {
  const byCode = new Map();
  for (const [pid, sub] of Object.entries(round.submissions)) {
    const name = participants[pid]?.name ?? '—';
    for (const { code, qty } of sub.items) {
      const entry = byCode.get(code) ?? { code, qty: 0, by: [] };
      entry.qty += qty;
      entry.by.push({ id: pubIdOf(pid), name, qty });
      byCode.set(code, entry);
    }
  }
  const items = sortItems([...byCode.values()]);
  return { items, totalDishes: items.reduce((s, i) => s + i.qty, 0) };
}

export function isExpired(doc, now) {
  return now - doc.createdAt > LIMITS.tableTtlMs;
}

export function newTable(hostName, adminPassword, now) {
  const tableId = token(16);
  const hostToken = token(24);
  const participantId = token(16);
  const doc = {
    tableId,
    hostToken,
    hostParticipantId: participantId,
    createdAt: now,
    closedAt: null,
    admin: hashPassword(adminPassword),
    participants: { [participantId]: { name: cleanName(hostName), joinedAt: now, lastSeen: now } },
    rounds: [{ n: 1, openedAt: now, closedAt: null, submissions: {} }],
  };
  return { doc, tableId, hostToken, participantId };
}

export function assertId(id) {
  if (!ID_RE.test(String(id ?? ''))) throw new HttpError(404, 'Tavolo non trovato.');
}

function currentRound(doc) {
  return doc.rounds[doc.rounds.length - 1];
}

function assertOpen(doc) {
  if (doc.closedAt) throw new HttpError(409, 'Il tavolo è chiuso.');
}

const isActive = (doc, participantId) =>
  !!participantId && Object.hasOwn(doc.participants, participantId) && !doc.participants[participantId].removed;

const activeEntries = (doc) => Object.entries(doc.participants).filter(([, p]) => !p.removed);

function requireParticipant(doc, participantId) {
  if (!isActive(doc, participantId)) throw new HttpError(403, 'Entra nel tavolo prima di inviare.');
  return doc.participants[participantId];
}

function participantByPubId(doc, pubId) {
  const pid = Object.keys(doc.participants).find((id) => pubIdOf(id) === pubId);
  if (!pid || doc.participants[pid].removed) throw new HttpError(404, 'Partecipante non trovato.');
  return pid;
}

function assertRound(doc, round) {
  const cur = currentRound(doc);
  if (Number(round) !== cur.n) throw new HttpError(409, "L'ordine è cambiato: ricarica il foglietto.");
  return cur;
}

// --- mutazioni (lavorano sul documento in place; ritornano true se è cambiato) ---

export function join(doc, { participantId, name }, now) {
  if (isActive(doc, participantId)) {
    const p = doc.participants[participantId];
    p.name = cleanName(name ?? p.name);
    p.lastSeen = now;
    return participantId;
  }
  assertOpen(doc);
  if (activeEntries(doc).length >= LIMITS.participantsMax) {
    throw new HttpError(409, 'Il tavolo è pieno.');
  }
  const id = token(16);
  doc.participants[id] = { name: cleanName(name), joinedAt: now, lastSeen: now };
  return id;
}

export function touch(doc, participantId, now) {
  const p = isActive(doc, participantId) ? doc.participants[participantId] : null;
  if (!p || now - p.lastSeen < LIMITS.heartbeatWriteMs) return false;
  p.lastSeen = now;
  return true;
}

export function submit(doc, participantId, { round, items }, now) {
  assertOpen(doc);
  const p = requireParticipant(doc, participantId);
  const cur = assertRound(doc, round);
  cur.submissions[participantId] = { items: normalizeItems(items), submittedAt: now };
  p.lastSeen = now;
}

export function withdraw(doc, participantId, { round }, now) {
  assertOpen(doc);
  const p = requireParticipant(doc, participantId);
  const cur = assertRound(doc, round);
  delete cur.submissions[participantId];
  p.lastSeen = now;
}

// --- azioni admin (richiedono la password, verificata in handle) ---

export function newRound(doc, now) {
  assertOpen(doc);
  if (doc.rounds.length >= LIMITS.roundsMax) throw new HttpError(409, 'Numero massimo di ordini raggiunto.');
  const cur = currentRound(doc);
  cur.closedAt = now;
  doc.rounds.push({ n: cur.n + 1, openedAt: now, closedAt: null, submissions: {} });
}

// Cambia la quantità di un piatto inviato da un partecipante nell'ordine corrente (0 = rimuovi).
export function setLine(doc, { round, participant, code, qty }) {
  assertOpen(doc);
  const cur = assertRound(doc, round);
  const pid = participantByPubId(doc, String(participant ?? ''));
  const sub = cur.submissions[pid];
  const c = String(code ?? '').trim().toUpperCase();
  const line = sub?.items.find((i) => i.code === c);
  if (!line) throw new HttpError(404, 'Piatto non trovato nel foglietto.');
  const n = Number(qty);
  if (!Number.isInteger(n) || n < 0 || n > LIMITS.qtyMax) throw new HttpError(400, 'Quantità non valida.');
  if (n > 0) line.qty = n;
  else sub.items = sub.items.filter((i) => i !== line);
  if (!sub.items.length) delete cur.submissions[pid];
}

export function removeParticipant(doc, { participant }, now) {
  assertOpen(doc);
  const pid = participantByPubId(doc, String(participant ?? ''));
  if (pid === doc.hostParticipantId) throw new HttpError(409, 'Il capotavola non può essere rimosso.');
  doc.participants[pid].removed = now;
  delete currentRound(doc).submissions[pid];
}

export function closeTable(doc, now) {
  assertOpen(doc);
  currentRound(doc).closedAt = now;
  doc.closedAt = now;
}

const ADMIN_OPS = {
  verify: () => {},
  rounds: (d, body, now) => newRound(d, now),
  line: (d, body) => setLine(d, body),
  'remove-participant': (d, body, now) => removeParticipant(d, body, now),
  close: (d, body, now) => closeTable(d, now),
};

// --- vista pubblica (mai esporre token, hash o participantId altrui) ---

export function view(doc, { participantId, hostToken }, now) {
  const isHost = safeEqual(hostToken, doc.hostToken);
  const cur = currentRound(doc);
  const participants = activeEntries(doc).map(([pid, p]) => ({
    id: pubIdOf(pid),
    name: p.name,
    present: now - p.lastSeen < LIMITS.presenceMs,
    submitted: Object.hasOwn(cur.submissions, pid),
    isHost: pid === doc.hostParticipantId,
  }));
  const meP = isActive(doc, participantId) ? doc.participants[participantId] : null;
  return {
    tableId: doc.tableId,
    createdAt: doc.createdAt,
    closed: !!doc.closedAt,
    adminEnabled: !!doc.admin,
    hostName: doc.participants[doc.hostParticipantId]?.name ?? '',
    isHost,
    me: meP
      ? {
          id: pubIdOf(participantId),
          name: meP.name,
          submission: cur.submissions[participantId] ?? null,
        }
      : null,
    counts: {
      joined: participants.length,
      present: participants.filter((p) => p.present).length,
      submitted: participants.filter((p) => p.submitted).length,
    },
    participants,
    round: { n: cur.n, openedAt: cur.openedAt, ...aggregate(cur, doc.participants) },
    history: doc.rounds
      .slice(0, -1)
      .map((r) => ({
        n: r.n,
        openedAt: r.openedAt,
        closedAt: r.closedAt,
        submittedCount: Object.keys(r.submissions).length,
        ...aggregate(r, doc.participants),
      }))
      .reverse(),
  };
}

// --- router indipendente dal trasporto ---
// req: { method, path (dopo /api), headers (minuscoli), body }
export async function handle(store, req, now = Date.now()) {
  try {
    const parts = req.path.split('/').filter(Boolean);
    if (parts[0] !== 'tables') throw new HttpError(404, 'Risorsa non trovata.');
    const participantId = req.headers['x-participant'] || null;
    const hostToken = req.headers['x-host-token'] || null;
    const body = req.body ?? {};

    if (parts.length === 1 && req.method === 'POST') {
      const created = newTable(body.name, body.adminPassword, now);
      await store.create(created.doc);
      return {
        status: 201,
        body: {
          tableId: created.tableId,
          hostToken: created.hostToken,
          participantId: created.participantId,
          state: view(created.doc, { participantId: created.participantId, hostToken: created.hostToken }, now),
        },
      };
    }

    const tableId = parts[1];
    assertId(tableId);
    const action = parts.slice(2).join('/');
    const mutate = (fn) => store.update(tableId, (doc) => {
      if (isExpired(doc, now)) throw new HttpError(404, 'Tavolo non trovato o scaduto.');
      return fn(doc);
    });

    if (action === '' && req.method === 'GET') {
      let doc = await store.get(tableId);
      if (!doc || isExpired(doc, now)) throw new HttpError(404, 'Tavolo non trovato o scaduto.');
      if (participantId && Object.hasOwn(doc.participants, participantId) && now - doc.participants[participantId].lastSeen >= LIMITS.heartbeatWriteMs) {
        doc = await mutate((d) => { touch(d, participantId, now); return d; });
      }
      return { status: 200, body: view(doc, { participantId, hostToken }, now) };
    }

    if (action === 'participants' && req.method === 'POST') {
      let newId;
      const doc = await mutate((d) => { newId = join(d, { participantId: body.participantId, name: body.name }, now); return d; });
      return { status: 200, body: { participantId: newId, state: view(doc, { participantId: newId, hostToken }, now) } };
    }

    if (action === 'submission' && (req.method === 'PUT' || req.method === 'DELETE')) {
      const doc = await mutate((d) => {
        if (req.method === 'PUT') submit(d, participantId, body, now);
        else withdraw(d, participantId, body, now);
        return d;
      });
      return { status: 200, body: view(doc, { participantId, hostToken }, now) };
    }

    if (parts[2] === 'admin' && parts.length === 4 && req.method === 'POST') {
      const op = parts[3];
      if (!Object.hasOwn(ADMIN_OPS, op)) throw new HttpError(404, 'Risorsa non trovata.');
      let denied = null;
      // il documento viene salvato anche se la password è sbagliata, per contare i tentativi
      const doc = await mutate((d) => {
        denied = checkAdmin(d, body.password, now);
        if (!denied) ADMIN_OPS[op](d, body, now);
        return d;
      });
      if (denied) throw denied;
      return { status: 200, body: view(doc, { participantId, hostToken }, now) };
    }

    throw new HttpError(404, 'Risorsa non trovata.');
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, body: { error: err.message } };
    throw err;
  }
}
