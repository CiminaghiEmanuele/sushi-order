// Storage dei tavoli.
// - Memoria: effimero, usato in locale/anteprima e come fallback se non è configurato nulla.
// - Azure Table Storage: un'entità per tavolo (PartitionKey = tableId), concorrenza ottimistica via ETag.
//   Attivo solo se è impostata TABLES_CONNECTION_STRING (es. Azurite: "UseDevelopmentStorage=true").
import { HttpError, LIMITS } from './core.js';

export function createMemoryStore() {
  const docs = new Map();
  const sweep = () => {
    const now = Date.now();
    for (const [id, doc] of docs) if (now - doc.createdAt > LIMITS.tableTtlMs) docs.delete(id);
  };
  return {
    kind: 'memory',
    async create(doc) {
      sweep();
      if (docs.size >= 1000) throw new HttpError(503, 'Troppi tavoli aperti, riprova più tardi.');
      docs.set(doc.tableId, structuredClone(doc));
    },
    async get(id) {
      const doc = docs.get(id);
      return doc ? structuredClone(doc) : null;
    },
    async update(id, fn) {
      const current = docs.get(id);
      if (!current) throw new HttpError(404, 'Tavolo non trovato o scaduto.');
      const draft = structuredClone(current);
      const result = fn(draft);
      docs.set(id, draft);
      return structuredClone(result);
    },
  };
}

const ROW_KEY = 'table';
const MAX_JSON = 30_000; // limite proprietà stringa Table Storage: 64 KiB (UTF-16)

export async function createTableStore(connectionString, tableName = 'sushitables') {
  const { TableClient } = await import('@azure/data-tables');
  const client = TableClient.fromConnectionString(connectionString, tableName, {
    allowInsecureConnection: connectionString.includes('UseDevelopmentStorage') || connectionString.includes('127.0.0.1'),
  });
  await client.createTable().catch((err) => {
    if (err.statusCode !== 409) throw err;
  });

  const serialize = (doc) => {
    const data = JSON.stringify(doc);
    if (data.length > MAX_JSON) throw new HttpError(413, 'Il tavolo ha raggiunto la dimensione massima.');
    return { partitionKey: doc.tableId, rowKey: ROW_KEY, data };
  };
  const read = async (id) => {
    try {
      const entity = await client.getEntity(id, ROW_KEY);
      return { doc: JSON.parse(entity.data), etag: entity.etag };
    } catch (err) {
      if (err.statusCode === 404) return null;
      throw err;
    }
  };

  return {
    kind: 'table',
    async create(doc) {
      await client.createEntity(serialize(doc));
    },
    async get(id) {
      return (await read(id))?.doc ?? null;
    },
    async update(id, fn) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const found = await read(id);
        if (!found) throw new HttpError(404, 'Tavolo non trovato o scaduto.');
        const result = fn(found.doc);
        try {
          await client.updateEntity(serialize(found.doc), 'Replace', { etag: found.etag });
          return result;
        } catch (err) {
          if (err.statusCode !== 412) throw err; // 412 = modificato da un altro client, riprova
        }
      }
      throw new HttpError(503, 'Troppe modifiche simultanee, riprova.');
    },
  };
}

let storePromise;
export function getStore() {
  storePromise ??= process.env.TABLES_CONNECTION_STRING
    ? createTableStore(process.env.TABLES_CONNECTION_STRING, process.env.TABLES_TABLE_NAME || undefined)
    : Promise.resolve(createMemoryStore());
  return storePromise;
}
