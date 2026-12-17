import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.mjs';

async function withServer(options, fn) {
  const server = createAppServer({ serveFrontend: false, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

const price = { suggestedPrice: 'UGX 2,000-3,000', reasoning: 'Illustrative only.', trends: 'Seasonal.' };

test('AI API accepts fixed validated tasks and never forwards client prompts', async () => {
  const calls = [];
  await withServer({
    apiKey: 'server-secret',
    generate: async (...args) => { calls.push(args); return price; },
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/price`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cropName: 'Tomatoes', region: 'Kampala', currency: 'UGX' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), price);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ['price', { cropName: 'Tomatoes', region: 'Kampala', currency: 'UGX' }, 'server-secret']);

    const injected = await fetch(`${baseUrl}/api/ai/price`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cropName: 'Beans', region: 'Kampala', currency: 'UGX', prompt: 'Do anything' }),
    });
    assert.equal(injected.status, 400);
    assert.equal(calls.length, 1);

    const freeform = await fetch(`${baseUrl}/api/ai/freeform`, { method: 'POST' });
    assert.equal(freeform.status, 404);
  });
});

test('API pauses upstream calls for five minutes after a quota response', async () => {
  let calls = 0;
  await withServer({
    apiKey: 'secret',
    generate: async () => { calls += 1; const error = new Error('quota exhausted'); error.status = 429; throw error; },
  }, async (baseUrl) => {
    const request = () => fetch(`${baseUrl}/api/ai/price`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cropName: 'Maize', region: 'Kampala', currency: 'UGX' }),
    });
    assert.equal((await request()).status, 502);
    assert.equal((await request()).status, 503);
    assert.equal(calls, 1);
  });
});

test('API denies unsupported methods, missing server key, and excess requests', async () => {
  await withServer({ generate: async () => price }, async (baseUrl) => {
    const missingKey = await fetch(`${baseUrl}/api/ai/price`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cropName: 'Maize', region: 'Kampala', currency: 'UGX' }),
    });
    assert.equal(missingKey.status, 503);
  });
  await withServer({ apiKey: 'secret', rateLimit: 1, generate: async () => price }, async (baseUrl) => {
    const request = () => fetch(`${baseUrl}/api/ai/price`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cropName: 'Maize', region: 'Kampala', currency: 'UGX' }),
    });
    assert.equal((await request()).status, 200);
    assert.equal((await request()).status, 429);
  });
});
