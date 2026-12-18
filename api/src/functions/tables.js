import { app } from '@azure/functions';
import { handle } from '../lib/core.js';
import { getStore } from '../lib/store.js';

async function tables(request) {
  const store = await getStore();
  let body = null;
  if (request.method !== 'GET') {
    const text = await request.text();
    if (text.length > 16_384) return { status: 413, jsonBody: { error: 'Richiesta troppo grande.' } };
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      return { status: 400, jsonBody: { error: 'JSON non valido.' } };
    }
  }
  const rest = request.params.rest ? `/${request.params.rest}` : '';
  const res = await handle(store, {
    method: request.method,
    path: `/tables${rest}`,
    headers: {
      'x-participant': request.headers.get('x-participant'),
      'x-host-token': request.headers.get('x-host-token'),
    },
    body,
  });
  return { status: res.status, jsonBody: res.body, headers: { 'Cache-Control': 'no-store' } };
}

app.http('tables', {
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  authLevel: 'anonymous',
  route: 'tables/{*rest}',
  handler: tables,
});
