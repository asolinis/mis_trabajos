// Cliente mínimo de la Web API de Spotify, más un cliente simulado para probar sin cuenta.
//
// Solo usa estos endpoints (todos con la cuenta del anfitrión):
//   GET  /v1/search                 buscar canciones
//   GET  /v1/me/player              qué suena ahora
//   POST /v1/me/player/queue        añadir a la cola (requiere Premium)
//   POST /v1/me/player/next         saltar
//   PUT  /v1/me/player/pause|play   pausa / reanudar

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
].join(' ');

export class SpotifyError extends Error {
  constructor(message, { status = 500, code = 'SPOTIFY_ERROR' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function mapTrack(item) {
  if (!item || item.type !== 'track') return null;
  const images = item.album?.images ?? [];
  // La imagen más pequeña que siga siendo nítida en móvil (~300px).
  const image = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0))
    .find((img) => (img.width ?? 0) >= 200) ?? images[0];
  return {
    uri: item.uri,
    name: item.name,
    artists: (item.artists ?? []).map((a) => a.name).join(', '),
    album: item.album?.name ?? '',
    image: image?.url ?? null,
    durationMs: item.duration_ms ?? 0,
    explicit: Boolean(item.explicit),
  };
}

export class SpotifyClient {
  constructor({ clientId, clientSecret, redirectUri, tokenFile }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.redirectUri = redirectUri;
    this.tokenFile = tokenFile;
    this.tokens = null; // { accessToken, refreshToken, expiresAt }
    this.pendingStates = new Map();
    this.refreshing = null;
    this.mock = false;
  }

  async load() {
    try {
      this.tokens = JSON.parse(await readFile(this.tokenFile, 'utf8'));
    } catch {
      this.tokens = null;
    }
  }

  async save() {
    await mkdir(dirname(this.tokenFile), { recursive: true });
    await writeFile(this.tokenFile, JSON.stringify(this.tokens), { mode: 0o600 });
  }

  get connected() {
    return Boolean(this.tokens?.refreshToken);
  }

  authorizeUrl() {
    const state = randomBytes(16).toString('hex');
    this.pendingStates.set(state, Date.now());
    for (const [s, t] of this.pendingStates) {
      if (Date.now() - t > 10 * 60_000) this.pendingStates.delete(s);
    }
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      scope: SCOPES,
      redirect_uri: this.redirectUri,
      state,
      show_dialog: 'true',
    });
    return `${ACCOUNTS}/authorize?${params}`;
  }

  async handleCallback({ code, state, error }) {
    if (error) throw new SpotifyError(`Spotify rechazó el acceso: ${error}`, { status: 400 });
    if (!state || !this.pendingStates.has(state)) {
      throw new SpotifyError('Enlace de inicio de sesión caducado. Vuelve a intentarlo.', { status: 400 });
    }
    this.pendingStates.delete(state);
    const data = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
    });
    this.setTokens(data);
    await this.save();
  }

  async logout() {
    this.tokens = null;
    await this.save();
  }

  setTokens(data) {
    this.tokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? this.tokens?.refreshToken,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
  }

  async tokenRequest(body) {
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const res = await fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new SpotifyError(data.error_description || data.error || 'Error al obtener el token', {
        status: res.status === 400 ? 401 : res.status,
        code: 'AUTH_FAILED',
      });
    }
    return data;
  }

  async accessToken() {
    if (!this.connected) throw new SpotifyError('El anfitrión no ha conectado Spotify', { status: 503, code: 'NOT_CONNECTED' });
    if (this.tokens.accessToken && Date.now() < this.tokens.expiresAt - 60_000) {
      return this.tokens.accessToken;
    }
    this.refreshing ??= (async () => {
      try {
        const data = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.tokens.refreshToken });
        this.setTokens(data);
        await this.save();
      } catch (err) {
        if (err.code === 'AUTH_FAILED') {
          this.tokens = null;
          await this.save();
        }
        throw err;
      } finally {
        this.refreshing = null;
      }
    })();
    await this.refreshing;
    return this.tokens.accessToken;
  }

  async api(method, path, { query, retry = true } = {}) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${await this.accessToken()}` },
    });
    if (res.status === 401 && retry) {
      this.tokens.expiresAt = 0;
      return this.api(method, path, { query, retry: false });
    }
    if (res.status === 204) return null;
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const reason = data?.error?.reason;
      if (res.status === 404 && (reason === 'NO_ACTIVE_DEVICE' || path.startsWith('/me/player'))) {
        throw new SpotifyError('No hay ningún dispositivo de Spotify activo. Abre Spotify en el móvil del equipo y reproduce algo.', { status: 409, code: 'NO_ACTIVE_DEVICE' });
      }
      if (res.status === 403 && path.startsWith('/me/player')) {
        throw new SpotifyError('Spotify no permite esta acción (hace falta Premium en la cuenta del anfitrión).', { status: 403, code: 'PREMIUM_REQUIRED' });
      }
      if (res.status === 429) {
        throw new SpotifyError('Spotify está limitando las peticiones. Espera unos segundos.', { status: 429, code: 'RATE_LIMITED' });
      }
      throw new SpotifyError(data?.error?.message || `Error de Spotify (${res.status})`, { status: 502 });
    }
    return data;
  }

  async search(q) {
    // Desde febrero de 2026 las apps en modo desarrollo tienen un límite de resultados más bajo; 10 es seguro.
    const data = await this.api('GET', '/search', { query: { q, type: 'track', limit: '10', market: 'from_token' } });
    return (data?.tracks?.items ?? []).map(mapTrack).filter(Boolean);
  }

  async playback() {
    const data = await this.api('GET', '/me/player', { query: { additional_types: 'track' } });
    if (!data) return null;
    return {
      isPlaying: Boolean(data.is_playing),
      progressMs: data.progress_ms ?? 0,
      track: mapTrack(data.item),
      device: data.device ? { name: data.device.name, type: data.device.type, volume: data.device.volume_percent } : null,
    };
  }

  async queue(uri) {
    await this.api('POST', '/me/player/queue', { query: { uri } });
  }

  async next() {
    await this.api('POST', '/me/player/next');
  }

  async pause() {
    await this.api('PUT', '/me/player/pause');
  }

  async play() {
    await this.api('PUT', '/me/player/play');
  }
}

// ---------------------------------------------------------------------------
// Cliente simulado: mismo interfaz, sin red. Para probar la app sin cuenta de Spotify.

const MOCK_CATALOG = [
  ['Luces de verano', 'Los Faros'], ['Bailando en la azotea', 'Marea Alta'], ['Noche de feria', 'Carmela Ruiz'],
  ['Kilómetro cero', 'Ruta 66 Band'], ['Mar de fondo', 'Isla Norte'], ['Corazón de neón', 'Vega Sintética'],
  ['Tres de la mañana', 'Los Insomnes'], ['Sábado eterno', 'Fiesta Brava'], ['Ritmo del sur', 'Duna'],
  ['La última ronda', 'Taberna Sound'], ['Volver a empezar', 'Ana Lumen'], ['Calle Mayor', 'Barrio Viejo'],
  ['Eléctrico', 'Voltio'], ['Agua de mayo', 'Nube Roja'], ['Saltando charcos', 'Los Chubascos'],
  ['Brindis', 'Orquesta Malva'], ['Fuego lento', 'Salsa Cuatro'], ['Primera fila', 'Escenario'],
  ['Domingo de sol', 'Patio Andaluz'], ['Pista central', 'DJ Remolino'], ['Despacito no, deprisa', 'Turbo Pop'],
  ['Medianoche en Madrid', 'Gran Vía Club'], ['Olas', 'Costa Brava Trío'], ['Hasta el amanecer', 'Aurora'],
  ['Canción para ti', 'Lucas Prado'], ['Baila conmigo', 'Las Gemelas'], ['Viaje en tren', 'Vagón 9'],
  ['Cumbia del faro', 'Los Faros'], ['Rumba de bolsillo', 'Peque Rumba'], ['Final feliz', 'Créditos'],
];

const PALETTE = ['#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7', '#748ffc', '#da77f2', '#f783ac'];

function mockImage(i) {
  const a = PALETTE[i % PALETTE.length];
  const b = PALETTE[(i * 4 + 3) % PALETTE.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="150" cy="150" r="70" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="10"/><circle cx="150" cy="150" r="12" fill="#fff" fill-opacity=".7"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function mockId(i) {
  // 22 caracteres como los IDs reales de Spotify.
  return `mock${String(i).padStart(4, '0')}`.padEnd(22, 'x');
}

export class MockSpotifyClient {
  constructor({ speed = 1 } = {}) {
    this.mock = true;
    this.speed = speed;
    this.connected = false;
    this.catalog = MOCK_CATALOG.map(([name, artist], i) => ({
      uri: `spotify:track:${mockId(i)}`,
      name,
      artists: artist,
      album: `${name} (single)`,
      image: mockImage(i),
      durationMs: (150 + ((i * 37) % 120)) * 1000,
      explicit: false,
    }));
    this.userQueue = [];
    this.current = this.catalog[0];
    this.startedAt = Date.now();
    this.pausedProgress = null;
    this.autoplayIndex = 1;
  }

  async load() {}
  async save() {}

  authorizeUrl() {
    return '/auth/callback?code=mock&state=mock';
  }

  async handleCallback() {
    this.connected = true;
    this.startedAt = Date.now();
  }

  async logout() {
    this.connected = false;
  }

  ensureConnected() {
    if (!this.connected) throw new SpotifyError('El anfitrión no ha conectado Spotify', { status: 503, code: 'NOT_CONNECTED' });
  }

  progress() {
    if (this.pausedProgress !== null) return this.pausedProgress;
    return (Date.now() - this.startedAt) * this.speed;
  }

  advance() {
    // Pasa a la siguiente canción si la actual ha terminado (puede saltar varias).
    while (this.pausedProgress === null && this.progress() >= this.current.durationMs) {
      const overflow = this.progress() - this.current.durationMs;
      this.current = this.userQueue.shift() ?? this.catalog[this.autoplayIndex++ % this.catalog.length];
      this.startedAt = Date.now() - overflow / this.speed;
    }
  }

  async search(q) {
    this.ensureConnected();
    const needle = q.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
    const norm = (s) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
    return this.catalog.filter((t) => norm(`${t.name} ${t.artists}`).includes(needle)).slice(0, 10);
  }

  async playback() {
    this.ensureConnected();
    this.advance();
    return {
      isPlaying: this.pausedProgress === null,
      progressMs: Math.min(this.progress(), this.current.durationMs),
      track: this.current,
      device: { name: 'Móvil del equipo (simulado)', type: 'Smartphone', volume: 80 },
    };
  }

  async queue(uri) {
    this.ensureConnected();
    const track = this.catalog.find((t) => t.uri === uri);
    if (!track) throw new SpotifyError('Canción no encontrada', { status: 404 });
    this.userQueue.push(track);
  }

  async next() {
    this.ensureConnected();
    this.current = this.userQueue.shift() ?? this.catalog[this.autoplayIndex++ % this.catalog.length];
    this.startedAt = Date.now();
    if (this.pausedProgress !== null) this.pausedProgress = 0;
  }

  async pause() {
    this.ensureConnected();
    if (this.pausedProgress === null) this.pausedProgress = this.progress();
  }

  async play() {
    this.ensureConnected();
    if (this.pausedProgress !== null) {
      this.startedAt = Date.now() - this.pausedProgress / this.speed;
      this.pausedProgress = null;
    }
  }
}
