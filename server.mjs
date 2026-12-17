import { createServer as createHttpServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPrompt, isValidResult, responseSchema, validateInput } from './server/ai-validation.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY_BYTES = 4096;
const RATE_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 20;
const MAX_IN_FLIGHT = 4;
const MODEL = 'gemini-3-flash-preview';
const TASK_BY_PATH = new Map([
  ['/api/ai/location', 'location'],
  ['/api/ai/price', 'price'],
  ['/api/ai/weather', 'weather'],
]);
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

let googleAi;
async function generateWithGemini(task, input, apiKey) {
  if (!googleAi) {
    const { GoogleGenAI, Type } = await import('@google/genai');
    googleAi = { client: new GoogleGenAI({ apiKey }), Type };
  }
  const response = await googleAi.client.models.generateContent({
    model: MODEL,
    contents: buildPrompt(task, input),
    config: {
      responseMimeType: 'application/json',
      responseSchema: responseSchema(task, googleAi.Type),
    },
  });
  if (!response.text) throw new Error('Empty model response');
  return JSON.parse(response.text);
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

function createRateLimiter({ limit = MAX_REQUESTS_PER_WINDOW, windowMs = RATE_WINDOW_MS } = {}) {
  const buckets = new Map();
  return (key) => {
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (buckets.size > 5000) {
      for (const [bucketKey, value] of buckets) {
        if (now - value.startedAt >= windowMs) buckets.delete(bucketKey);
      }
    }
    return bucket.count <= limit;
  };
}

async function serveStatic(req, res, urlPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' });
    return res.end();
  }
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { res.writeHead(400); return res.end(); }
  const distRoot = path.resolve(ROOT, 'dist');
  const requested = path.resolve(distRoot, `.${decoded === '/' ? '/index.html' : decoded}`);
  if (requested !== distRoot && !requested.startsWith(`${distRoot}${path.sep}`)) {
    res.writeHead(404); return res.end();
  }
  let filePath = requested;
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new Error('Not a file');
  } catch {
    if (path.extname(decoded)) { res.writeHead(404); return res.end(); }
    filePath = path.join(distRoot, 'index.html');
  }
  try {
    const content = await readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': path.basename(filePath) === 'index.html' ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Frontend build is unavailable. Run npm run build first.');
  }
}

export function createAppServer({
  apiKey = process.env.GEMINI_API_KEY,
  generate = generateWithGemini,
  rateLimit = MAX_REQUESTS_PER_WINDOW,
  serveFrontend = process.env.NODE_ENV !== 'development',
} = {}) {
  const allowRequest = createRateLimiter({ limit: rateLimit });
  let inFlight = 0;
  let quotaPausedUntil = 0;

  return createHttpServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const task = TASK_BY_PATH.get(url.pathname);
    if (!task) {
      if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
      if (serveFrontend) return serveStatic(req, res, url.pathname);
      res.writeHead(404); return res.end('Not found');
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      return sendJson(res, 405, { error: 'Method not allowed' });
    }
    if (!apiKey) return sendJson(res, 503, { error: 'AI service is not configured' });
    if (Date.now() < quotaPausedUntil) return sendJson(res, 503, { error: 'AI service is temporarily unavailable' });
    if (!allowRequest(req.socket.remoteAddress || 'unknown')) {
      return sendJson(res, 429, { error: 'Rate limit exceeded; try again shortly' });
    }
    if (inFlight >= MAX_IN_FLIGHT) return sendJson(res, 503, { error: 'AI service is busy' });
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return sendJson(res, 415, { error: 'Expected application/json' });
    }

    let body;
    try { body = await readJsonBody(req); }
    catch (error) { return sendJson(res, error.status || 400, { error: 'Invalid request body' }); }
    const input = validateInput(task, body);
    if (!input) return sendJson(res, 400, { error: 'Invalid request parameters' });

    inFlight += 1;
    try {
      const result = await generate(task, input, apiKey);
      if (!isValidResult(task, result)) return sendJson(res, 502, { error: 'AI returned an invalid response' });
      return sendJson(res, 200, result);
    } catch (error) {
      const message = String(error?.message || '');
      if (error?.status === 429 || error?.code === 429 || message.includes('RESOURCE_EXHAUSTED')) {
        quotaPausedUntil = Date.now() + 5 * 60_000;
      }
      return sendJson(res, 502, { error: 'AI request failed' });
    } finally {
      inFlight -= 1;
    }
  });
}

function loadLocalEnv() {
  try { process.loadEnvFile(path.join(ROOT, '.env.local')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadLocalEnv();
  const server = createAppServer();
  const port = Number(process.env.API_PORT || process.env.PORT || 3001);
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Agrohub server listening on http://${process.env.HOST || '127.0.0.1'}:${port}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
