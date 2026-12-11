// Estado de la fiesta: peticiones de los invitados, votos y envío a la cola de Spotify.
//
// La API de Spotify no permite reordenar ni quitar canciones de su cola. Por eso las
// peticiones se guardan aquí, ordenadas por votos, y solo se envía a Spotify la primera
// cuando a la canción que suena le quedan pocos segundos. Así los votos cuentan hasta el final.

import { randomBytes } from 'node:crypto';

const TRACK_URI = /^spotify:track:[A-Za-z0-9]{22}$/;
const SENT_TIMEOUT_MS = 20 * 60_000;

export function newPartyCode() {
  // Sin caracteres que se confundan (0/O, 1/I/l).
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(6);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export class PartyError extends Error {
  constructor(message, status = 400, code = 'BAD_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function cleanName(name) {
  return String(name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24) || 'Invitado';
}

export class Party {
  constructor({ spotify, now = () => Date.now(), pushAheadMs = 25_000 } = {}) {
    this.spotify = spotify;
    this.now = now;
    this.pushAheadMs = pushAheadMs;
    this.code = newPartyCode();
    this.settings = {
      maxPerGuest: 3, // peticiones pendientes por invitado (0 = sin límite)
      skipVotesNeeded: 0, // votos para saltar la canción actual (0 = desactivado)
      paused: false, // si true, no se aceptan peticiones nuevas
    };
    this.requests = new Map(); // id -> petición pendiente
    this.sent = []; // peticiones ya enviadas a la cola de Spotify, aún sin sonar
    this.history = []; // últimas peticiones que han sonado
    this.playback = null;
    this.playbackError = null;
    this.skipVotes = new Set();
    this.lastTrackUri = null;
    this.seq = 0;
    this.listeners = new Set();
  }

  // --- Suscripción a cambios (para Server-Sent Events) ---

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed() {
    for (const fn of this.listeners) {
      try { fn(); } catch { /* un cliente roto no debe afectar a los demás */ }
    }
  }

  // --- Acciones de invitados ---

  ranked() {
    return [...this.requests.values()].sort((a, b) => b.votes.size - a.votes.size || a.createdAt - b.createdAt);
  }

  pendingBy(guestId) {
    return [...this.requests.values()].filter((r) => r.by.guestId === guestId).length;
  }

  addRequest({ guestId, guestName }, track) {
    if (!guestId) throw new PartyError('Falta el identificador del invitado');
    if (this.settings.paused) throw new PartyError('El anfitrión ha pausado las peticiones', 403, 'REQUESTS_PAUSED');
    if (!track || !TRACK_URI.test(track.uri)) throw new PartyError('Canción no válida');

    const pending = [...this.requests.values()].find((r) => r.track.uri === track.uri);
    if (pending) {
      pending.votes.add(guestId);
      this.changed();
      return { request: pending, merged: true };
    }
    if (this.sent.some((r) => r.track.uri === track.uri)) {
      throw new PartyError('Esa canción ya está a punto de sonar', 409, 'ALREADY_QUEUED');
    }
    if (this.playback?.track?.uri === track.uri) {
      throw new PartyError('Esa canción está sonando ahora mismo', 409, 'NOW_PLAYING');
    }
    const max = this.settings.maxPerGuest;
    if (max > 0 && this.pendingBy(guestId) >= max) {
      throw new PartyError(`Ya tienes ${max} peticiones pendientes. Espera a que suene alguna.`, 429, 'TOO_MANY');
    }
    const request = {
      id: `r${++this.seq}`,
      track: {
        uri: track.uri,
        name: String(track.name ?? '').slice(0, 200),
        artists: String(track.artists ?? '').slice(0, 200),
        image: typeof track.image === 'string' ? track.image : null,
        durationMs: Number(track.durationMs) || 0,
      },
      by: { guestId, name: cleanName(guestName) },
      votes: new Set([guestId]),
      createdAt: this.now(),
    };
    this.requests.set(request.id, request);
    this.changed();
    return { request, merged: false };
  }

  toggleVote(guestId, requestId) {
    const request = this.requests.get(requestId);
    if (!request) throw new PartyError('Esa petición ya no está en la lista', 404, 'NOT_FOUND');
    if (request.votes.has(guestId)) {
      if (request.by.guestId === guestId) throw new PartyError('No puedes quitar el voto a tu propia petición');
      request.votes.delete(guestId);
    } else {
      request.votes.add(guestId);
    }
    this.changed();
    return request.votes.has(guestId);
  }

  async voteSkip(guestId) {
    const needed = this.settings.skipVotesNeeded;
    if (!needed) throw new PartyError('El anfitrión no ha activado el voto para saltar', 403, 'SKIP_DISABLED');
    if (!this.playback?.track) throw new PartyError('No suena nada ahora mismo', 409, 'NOTHING_PLAYING');
    this.skipVotes.add(guestId);
    let skipped = false;
    if (this.skipVotes.size >= needed) {
      await this.spotify.next();
      this.skipVotes.clear();
      skipped = true;
      await this.tick();
    }
    this.changed();
    return { skipped, votes: this.skipVotes.size, needed };
  }

  // --- Acciones del anfitrión ---

  remove(requestId) {
    if (!this.requests.delete(requestId)) throw new PartyError('Esa petición ya no está en la lista', 404, 'NOT_FOUND');
    this.changed();
  }

  async sendNow(requestId) {
    const request = this.requests.get(requestId);
    if (!request) throw new PartyError('Esa petición ya no está en la lista', 404, 'NOT_FOUND');
    await this.pushToSpotify(request);
  }

  updateSettings(patch) {
    if (patch.maxPerGuest !== undefined) {
      this.settings.maxPerGuest = Math.max(0, Math.min(20, Math.trunc(Number(patch.maxPerGuest)) || 0));
    }
    if (patch.skipVotesNeeded !== undefined) {
      this.settings.skipVotesNeeded = Math.max(0, Math.min(100, Math.trunc(Number(patch.skipVotesNeeded)) || 0));
    }
    if (patch.paused !== undefined) this.settings.paused = Boolean(patch.paused);
    this.changed();
  }

  regenerateCode() {
    this.code = newPartyCode();
    this.changed();
    return this.code;
  }

  clear() {
    this.requests.clear();
    this.sent = [];
    this.skipVotes.clear();
    this.changed();
  }

  // --- Sincronización con Spotify ---

  async pushToSpotify(request) {
    await this.spotify.queue(request.track.uri);
    this.requests.delete(request.id);
    request.sentAt = this.now();
    this.sent.push(request);
    this.changed();
  }

  // Se llama cada pocos segundos: lee qué suena y, si toca, envía la siguiente petición.
  async tick() {
    if (!this.spotify.connected) {
      if (this.playback || this.playbackError) {
        this.playback = null;
        this.playbackError = null;
        this.changed();
      }
      return;
    }

    const before = JSON.stringify([this.playback?.track?.uri, this.playback?.isPlaying, this.playbackError?.code, this.sent.length]);
    try {
      this.playback = await this.spotify.playback();
      this.playback && (this.playback.fetchedAt = this.now());
      this.playbackError = this.playback ? null : {
        code: 'NO_ACTIVE_DEVICE',
        message: 'Spotify no está reproduciendo en ningún dispositivo. Abre Spotify en el móvil del equipo y dale a reproducir.',
      };
    } catch (err) {
      this.playback = null;
      this.playbackError = { code: err.code ?? 'ERROR', message: err.message };
    }

    const uri = this.playback?.track?.uri ?? null;
    if (uri !== this.lastTrackUri) {
      this.lastTrackUri = uri;
      this.skipVotes.clear();
      // Si suena algo que habíamos enviado, sale de "enviadas" (y las anteriores también:
      // ya sonaron o se saltaron).
      const idx = this.sent.findIndex((r) => r.track.uri === uri);
      if (idx >= 0) {
        const played = this.sent.splice(0, idx + 1);
        const current = played.at(-1);
        current.playedAt = this.now();
        this.history.unshift(current);
        this.history.length = Math.min(this.history.length, 15);
      }
    }
    this.sent = this.sent.filter((r) => this.now() - r.sentAt < SENT_TIMEOUT_MS);

    const pb = this.playback;
    if (pb?.isPlaying && pb.track && this.sent.length === 0 && this.requests.size > 0) {
      const remaining = pb.track.durationMs - pb.progressMs;
      if (remaining <= this.pushAheadMs) {
        try {
          await this.pushToSpotify(this.ranked()[0]);
        } catch (err) {
          this.playbackError = { code: err.code ?? 'ERROR', message: err.message };
        }
      }
    }

    const after = JSON.stringify([this.playback?.track?.uri, this.playback?.isPlaying, this.playbackError?.code, this.sent.length]);
    if (before !== after) this.changed();
  }

  // --- Estado para las pantallas ---

  snapshot({ guestId = null, host = false } = {}) {
    const pub = (r, extra = {}) => ({
      id: r.id,
      track: r.track,
      by: r.by.name,
      votes: r.votes.size,
      mine: guestId !== null && r.by.guestId === guestId,
      votedByMe: guestId !== null && r.votes.has(guestId),
      ...extra,
    });
    const pb = this.playback;
    return {
      code: this.code,
      connected: Boolean(this.spotify.connected),
      mock: Boolean(this.spotify.mock),
      settings: { ...this.settings },
      nowPlaying: pb?.track ? {
        track: pb.track,
        isPlaying: pb.isPlaying,
        progressMs: pb.progressMs,
        fetchedAt: pb.fetchedAt,
        requestedBy: this.history[0]?.track.uri === pb.track.uri ? this.history[0].by.name : null,
        device: host ? pb.device : undefined,
      } : null,
      status: this.playbackError,
      skip: { votes: this.skipVotes.size, needed: this.settings.skipVotesNeeded, votedByMe: guestId !== null && this.skipVotes.has(guestId) },
      upNext: this.sent.map((r) => pub(r)),
      requests: this.ranked().map((r) => pub(r)),
      history: this.history.slice(0, 10).map((r) => pub(r)),
      myPending: guestId ? this.pendingBy(guestId) : 0,
      serverTime: this.now(),
    };
  }
}
