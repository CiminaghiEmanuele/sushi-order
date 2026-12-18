// Logica di dominio condivisa fra Azure Functions e server di anteprima locale.
// Non dipende dal trasporto HTTP né dal tipo di storage.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

export const LIMITS = {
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
      entry.by.push({ name, qty });
      byCode.set(code, entry);
    }
  }
  const items = sortItems([...byCode.values()]);
  return { items, totalDishes: items.reduce((s, i) => s + i.qty, 0) };
}

export function isExpired(doc, now) {
  return now - doc.createdAt > LIMITS.tableTtlMs;
}

export function newTable(hostName, now) {
  const tableId = token(16);
  const hostToken = token(24);
  const participantId = token(16);
  const doc = {
    tableId,
    hostToken,
    hostParticipantId: participantId,
    createdAt: now,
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

function requireParticipant(doc, participantId) {
  if (!participantId || !Object.hasOwn(doc.participants, participantId)) {
    throw new HttpError(403, 'Entra nel tavolo prima di inviare.');
  }
  return doc.participants[participantId];
}

// --- mutazioni (lavorano sul documento in place; ritornano true se è cambiato) ---

export function join(doc, { participantId, name }, now) {
  if (participantId && Object.hasOwn(doc.participants, participantId)) {
    const p = doc.participants[participantId];
    p.name = cleanName(name ?? p.name);
    p.lastSeen = now;
    return participantId;
  }
  if (Object.keys(doc.participants).length >= LIMITS.participantsMax) {
    throw new HttpError(409, 'Il tavolo è pieno.');
  }
  const id = token(16);
  doc.participants[id] = { name: cleanName(name), joinedAt: now, lastSeen: now };
  return id;
}

export function touch(doc, participantId, now) {
  const p = participantId && Object.hasOwn(doc.participants, participantId) ? doc.participants[participantId] : null;
  if (!p || now - p.lastSeen < LIMITS.heartbeatWriteMs) return false;
  p.lastSeen = now;
  return true;
}

export function submit(doc, participantId, { round, items }, now) {
  const p = requireParticipant(doc, participantId);
  const cur = currentRound(doc);
  if (Number(round) !== cur.n) throw new HttpError(409, 'Il giro è cambiato: ricarica il foglietto.');
  cur.submissions[participantId] = { items: normalizeItems(items), submittedAt: now };
  p.lastSeen = now;
}

export function withdraw(doc, participantId, { round }, now) {
  const p = requireParticipant(doc, participantId);
  const cur = currentRound(doc);
  if (Number(round) !== cur.n) throw new HttpError(409, 'Il giro è cambiato: ricarica il foglietto.');
  delete cur.submissions[participantId];
  p.lastSeen = now;
}

export function newRound(doc, hostToken, now) {
  if (!safeEqual(hostToken, doc.hostToken)) throw new HttpError(403, 'Solo chi ha aperto il tavolo può avviare un nuovo giro.');
  if (doc.rounds.length >= LIMITS.roundsMax) throw new HttpError(409, 'Numero massimo di giri raggiunto.');
  const cur = currentRound(doc);
  cur.closedAt = now;
  doc.rounds.push({ n: cur.n + 1, openedAt: now, closedAt: null, submissions: {} });
}

// --- vista pubblica (mai esporre token/participantId altrui) ---

export function view(doc, { participantId, hostToken }, now) {
  const isHost = safeEqual(hostToken, doc.hostToken);
  const cur = currentRound(doc);
  const participants = Object.entries(doc.participants).map(([pid, p]) => ({
    id: pubIdOf(pid),
    name: p.name,
    present: now - p.lastSeen < LIMITS.presenceMs,
    submitted: Object.hasOwn(cur.submissions, pid),
    isHost: pid === doc.hostParticipantId,
  }));
  const meP = participantId && Object.hasOwn(doc.participants, participantId) ? doc.participants[participantId] : null;
  return {
    tableId: doc.tableId,
    createdAt: doc.createdAt,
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
      const created = newTable(body.name, now);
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

    if (action === 'rounds' && req.method === 'POST') {
      const doc = await mutate((d) => { newRound(d, hostToken, now); return d; });
      return { status: 201, body: view(doc, { participantId, hostToken }, now) };
    }

    throw new HttpError(404, 'Risorsa non trovata.');
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, body: { error: err.message } };
    throw err;
  }
}
