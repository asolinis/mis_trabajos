// Servidor de la Pasarela Musical: sirve las páginas, la API y los eventos en tiempo real.
// Sin frameworks: solo Node.js (>= 22) y el paquete `qrcode`.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { SpotifyClient, MockSpotifyClient } from './src/spotify.js';
import { Party, PartyError } from './src/party.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = (process.env.BASE_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const MOCK = process.env.MOCK_SPOTIFY === '1';
const HOST_PIN = process.env.HOST_PIN || String(100000 + (randomBytes(4).readUInt32BE() % 900000));
const POLL_MS = 4000;

if (!MOCK && (!process.env.SPOTIFY_CLIENT_ID || !process.env.SPOTIFY_CLIENT_SECRET)) {
  console.error('Faltan SPOTIFY_CLIENT_ID y SPOTIFY_CLIENT_SECRET (mira .env.example), o arranca en modo demo con: npm run demo');
  process.exit(1);
}

const spotify = MOCK
  ? new MockSpotifyClient({ speed: Number(process.env.MOCK_SPEED) || 1 })
  : new SpotifyClient({
    clientId: process.env.SPOTIFY_CLIENT_ID,
    clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
    redirectUri: `${BASE_URL}/auth/callback`,
    tokenFile: join(ROOT, 'data', 'spotify-tokens.json'),
  });
await spotify.load();

const party = new Party({ spotify });
const hostSessions = new Set();

// --- Utilidades HTTP ---

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function json(res, status, data, headers = {}) {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}

function fail(res, err) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500 && !err.code) console.error(err);
  json(res, status, { error: err.message || 'Error inesperado', code: err.code || 'ERROR' });
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw new PartyError('Petición demasiado grande', 413);
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PartyError('JSON no válido');
  }
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter(([k]) => k));
}

function isHost(req) {
  const token = cookies(req).host_session;
  return Boolean(token && hostSessions.has(token));
}

function requireHost(req) {
  if (!isHost(req)) throw new PartyError('Necesitas entrar como anfitrión', 401, 'HOST_REQUIRED');
}

function requireCode(code) {
  if (!code || code.toUpperCase() !== party.code) {
    throw new PartyError('Este enlace ya no es válido. Escanea el QR de nuevo.', 403, 'BAD_CODE');
  }
}

function pinMatches(pin) {
  const a = Buffer.from(String(pin ?? ''));
  const b = Buffer.from(HOST_PIN);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Límite sencillo por IP para no agotar el cupo de la API de Spotify.
const buckets = new Map();
function rateLimit(req, key, max, windowMs) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  const id = `${key}:${ip}`;
  const now = Date.now();
  const b = buckets.get(id);
  if (!b || now > b.reset) {
    buckets.set(id, { count: 1, reset: now + windowMs });
    return;
  }
  if (++b.count > max) throw new PartyError('Demasiadas peticiones seguidas. Espera un momento.', 429, 'RATE_LIMITED');
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
}, 60_000).unref();

const searchCache = new Map();
async function cachedSearch(q) {
  const key = q.toLowerCase();
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.results;
  const results = await spotify.search(q);
  searchCache.set(key, { at: Date.now(), results });
  if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value);
  return results;
}

function guestUrl() {
  return `${BASE_URL}/p/${party.code}`;
}

async function serveStatic(res, file) {
  const path = normalize(join(PUBLIC, file));
  if (!path.startsWith(PUBLIC)) return send(res, 404, 'No encontrado');
  try {
    const body = await readFile(path);
    send(res, 200, body, {
      'Content-Type': MIME[extname(path)] ?? 'application/octet-stream',
      'Cache-Control': extname(path) === '.html' ? 'no-store' : 'public, max-age=300',
    });
  } catch {
    send(res, 404, 'No encontrado', { 'Content-Type': 'text/plain; charset=utf-8' });
  }
}

// --- Eventos en tiempo real (Server-Sent Events) ---

function openEvents(req, res, { guestId, host }) {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const push = () => res.write(`data: ${JSON.stringify(party.snapshot({ guestId, host }))}\n\n`);
  push();
  const off = party.onChange(push);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    off();
    clearInterval(ping);
  });
}

// --- Rutas ---

async function route(req, res) {
  const url = new URL(req.url, 'http://local');
  const path = url.pathname;
  const method = req.method;

  // Páginas
  if (method === 'GET' && path === '/') return serveStatic(res, 'index.html');
  if (method === 'GET' && (path === '/host' || path === '/host/')) return serveStatic(res, 'host.html');
  if (method === 'GET' && /^\/p\/[A-Za-z0-9]{6}\/?$/.test(path)) return serveStatic(res, 'guest.html');

  // QR del enlace de invitados (lo pueden ver anfitrión e invitados con el código bueno)
  const qr = path.match(/^\/p\/([A-Za-z0-9]{6})\/qr\.svg$/);
  if (method === 'GET' && qr) {
    requireCode(qr[1]);
    const svg = await QRCode.toString(guestUrl(), { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
    return send(res, 200, svg, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
  }

  // Inicio de sesión del anfitrión con PIN
  if (method === 'POST' && path === '/api/host/login') {
    rateLimit(req, 'pin', 10, 5 * 60_000);
    const { pin } = await readJson(req);
    if (!pinMatches(pin)) throw new PartyError('PIN incorrecto', 401, 'BAD_PIN');
    const token = randomBytes(24).toString('hex');
    hostSessions.add(token);
    const secure = BASE_URL.startsWith('https://') ? '; Secure' : '';
    return json(res, 200, { ok: true }, { 'Set-Cookie': `host_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}` });
  }

  if (method === 'GET' && path === '/api/host/me') {
    return json(res, 200, { host: isHost(req), guestUrl: isHost(req) ? guestUrl() : null });
  }

  // OAuth de Spotify (solo anfitrión)
  if (method === 'GET' && path === '/auth/login') {
    if (!isHost(req)) return send(res, 302, '', { Location: '/host' });
    return send(res, 302, '', { Location: spotify.authorizeUrl() });
  }
  if (method === 'GET' && path === '/auth/callback') {
    if (!isHost(req)) return send(res, 302, '', { Location: '/host' });
    try {
      await spotify.handleCallback(Object.fromEntries(url.searchParams));
      await party.tick();
      party.changed();
      return send(res, 302, '', { Location: '/host' });
    } catch (err) {
      return send(res, 302, '', { Location: `/host?error=${encodeURIComponent(err.message)}` });
    }
  }

  // API del anfitrión
  if (path.startsWith('/api/host/')) {
    requireHost(req);
    const action = path.slice('/api/host/'.length);
    if (method === 'GET' && action === 'events') return openEvents(req, res, { guestId: null, host: true });
    if (method !== 'POST') throw new PartyError('Método no permitido', 405);
    const body = await readJson(req);
    switch (action) {
      case 'logout-spotify': await spotify.logout(); party.changed(); break;
      case 'play': await spotify.play(); break;
      case 'pause': await spotify.pause(); break;
      case 'next': await spotify.next(); break;
      case 'remove': party.remove(body.id); break;
      case 'send-now': await party.sendNow(body.id); break;
      case 'settings': party.updateSettings(body); break;
      case 'new-code': party.regenerateCode(); break;
      case 'clear': party.clear(); break;
      default: throw new PartyError('Acción desconocida', 404);
    }
    if (['play', 'pause', 'next'].includes(action)) {
      await new Promise((r) => setTimeout(r, MOCK ? 0 : 400)); // Spotify tarda un poco en reflejar el cambio
      await party.tick();
      party.changed();
    }
    return json(res, 200, { ok: true, guestUrl: guestUrl() });
  }

  // API de invitados: /api/p/:code/...
  const g = path.match(/^\/api\/p\/([A-Za-z0-9]{6})\/([a-z-]+)$/);
  if (g) {
    requireCode(g[1]);
    const action = g[2];
    if (method === 'GET' && action === 'events') {
      return openEvents(req, res, { guestId: url.searchParams.get('guest')?.slice(0, 64) || null, host: false });
    }
    if (method === 'GET' && action === 'search') {
      rateLimit(req, 'search', 40, 60_000);
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
      if (q.length < 2) return json(res, 200, { results: [] });
      return json(res, 200, { results: await cachedSearch(q) });
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const guestId = String(body.guestId ?? '').slice(0, 64);
      if (!guestId) throw new PartyError('Falta el identificador del invitado');
      if (action === 'request') {
        rateLimit(req, 'request', 15, 60_000);
        // Solo se aceptan canciones que han salido en una búsqueda: así nadie inventa títulos.
        const known = [...searchCache.values()].flatMap((c) => c.results).find((t) => t.uri === body.uri);
        if (!known) throw new PartyError('Busca la canción de nuevo y vuelve a pedirla', 400, 'UNKNOWN_TRACK');
        const { request, merged } = party.addRequest({ guestId, guestName: body.name }, known);
        return json(res, 200, { ok: true, id: request.id, merged });
      }
      if (action === 'vote') {
        rateLimit(req, 'vote', 60, 60_000);
        return json(res, 200, { ok: true, voted: party.toggleVote(guestId, body.id) });
      }
      if (action === 'skip') {
        rateLimit(req, 'skip', 10, 60_000);
        return json(res, 200, { ok: true, ...(await party.voteSkip(guestId)) });
      }
    }
    throw new PartyError('No encontrado', 404);
  }

  // Archivos estáticos (css, js, iconos)
  if (method === 'GET' && /^\/[\w.-]+\.(css|js|svg|webmanifest|png)$/.test(path)) return serveStatic(res, path.slice(1));

  send(res, 404, 'No encontrado', { 'Content-Type': 'text/plain; charset=utf-8' });
}

const server = createServer((req, res) => {
  route(req, res).catch((err) => {
    if (!res.headersSent) fail(res, err);
    else res.end();
  });
});

// Bucle de sincronización con Spotify
let ticking = false;
setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try { await party.tick(); } catch (err) { console.error('tick:', err.message); } finally { ticking = false; }
}, POLL_MS);

server.listen(PORT, () => {
  console.log(`\n🎵 Pasarela Musical ${MOCK ? '(MODO DEMO, Spotify simulado)' : ''}`);
  console.log(`   Panel del anfitrión: ${BASE_URL}/host`);
  console.log(`   PIN del anfitrión:   ${HOST_PIN}${process.env.HOST_PIN ? ' (de HOST_PIN)' : ' (generado; fíjalo con HOST_PIN)'}`);
  if (!MOCK) console.log(`   Redirect URI para el panel de Spotify: ${BASE_URL}/auth/callback`);
  console.log('');
});
