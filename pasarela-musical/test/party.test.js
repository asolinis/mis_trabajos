import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Party } from '../src/party.js';

const id = (n) => `track${String(n).padStart(2, '0')}`.padEnd(22, 'x');
const track = (n, durationMs = 180_000) => ({ uri: `spotify:track:${id(n)}`, name: `Canción ${n}`, artists: 'Artista', image: null, durationMs });

function fakeSpotify() {
  return {
    connected: true,
    queued: [],
    skips: 0,
    state: { isPlaying: true, progressMs: 0, track: track(99), device: { name: 'Móvil' } },
    async playback() { return this.state && { ...this.state }; },
    async queue(uri) { this.queued.push(uri); },
    async next() { this.skips++; },
  };
}

function setup() {
  let t = 1_000_000;
  const spotify = fakeSpotify();
  const party = new Party({ spotify, now: () => t, pushAheadMs: 25_000 });
  return { party, spotify, advance: (ms) => { t += ms; } };
}

test('las peticiones se ordenan por votos y, a igualdad, por antigüedad', () => {
  const { party, advance } = setup();
  const a = party.addRequest({ guestId: 'g1' }, track(1)).request;
  advance(10);
  const b = party.addRequest({ guestId: 'g2' }, track(2)).request;
  advance(10);
  party.addRequest({ guestId: 'g3' }, track(3));
  assert.deepEqual(party.ranked().map((r) => r.id), [a.id, b.id, 'r3']);
  party.toggleVote('g3', b.id);
  assert.equal(party.ranked()[0].id, b.id);
});

test('pedir una canción ya pedida suma un voto en vez de duplicarla', () => {
  const { party } = setup();
  party.addRequest({ guestId: 'g1' }, track(1));
  const { merged, request } = party.addRequest({ guestId: 'g2' }, track(1));
  assert.equal(merged, true);
  assert.equal(party.requests.size, 1);
  assert.equal(request.votes.size, 2);
});

test('respeta el máximo de peticiones pendientes por invitado', () => {
  const { party } = setup();
  party.settings.maxPerGuest = 2;
  party.addRequest({ guestId: 'g1' }, track(1));
  party.addRequest({ guestId: 'g1' }, track(2));
  assert.throws(() => party.addRequest({ guestId: 'g1' }, track(3)), { code: 'TOO_MANY' });
  party.addRequest({ guestId: 'g2' }, track(3)); // otro invitado sí puede
});

test('rechaza URIs que no son de canciones de Spotify', () => {
  const { party } = setup();
  assert.throws(() => party.addRequest({ guestId: 'g1' }, { ...track(1), uri: 'spotify:episode:abc' }));
  assert.throws(() => party.addRequest({ guestId: 'g1' }, { ...track(1), uri: 'javascript:alert(1)' }));
});

test('no se puede quitar el voto a la propia petición', () => {
  const { party } = setup();
  const { request } = party.addRequest({ guestId: 'g1' }, track(1));
  assert.throws(() => party.toggleVote('g1', request.id));
});

test('solo envía a Spotify cuando quedan menos de 25 s y de una en una', async () => {
  const { party, spotify } = setup();
  party.addRequest({ guestId: 'g1' }, track(1));
  party.addRequest({ guestId: 'g2' }, track(2));
  party.toggleVote('g1', 'r2'); // r2 pasa a ser la más votada

  spotify.state.progressMs = 100_000; // quedan 80 s
  await party.tick();
  assert.deepEqual(spotify.queued, []);

  spotify.state.progressMs = 160_000; // quedan 20 s
  await party.tick();
  assert.deepEqual(spotify.queued, [track(2).uri]);
  assert.equal(party.sent.length, 1);

  await party.tick(); // ya hay una enviada: no manda otra
  assert.equal(spotify.queued.length, 1);

  // Empieza a sonar la enviada: pasa al historial y queda sitio para la siguiente
  spotify.state = { ...spotify.state, track: track(2), progressMs: 1000 };
  await party.tick();
  assert.equal(party.sent.length, 0);
  assert.equal(party.history[0].track.uri, track(2).uri);
  assert.equal(party.snapshot().nowPlaying.requestedBy, 'Invitado');
});

test('no envía nada si la música está en pausa', async () => {
  const { party, spotify } = setup();
  party.addRequest({ guestId: 'g1' }, track(1));
  spotify.state = { ...spotify.state, isPlaying: false, progressMs: 179_000 };
  await party.tick();
  assert.deepEqual(spotify.queued, []);
});

test('sin dispositivo activo muestra un aviso', async () => {
  const { party, spotify } = setup();
  spotify.state = null;
  await party.tick();
  assert.equal(party.snapshot().status.code, 'NO_ACTIVE_DEVICE');
});

test('el voto para saltar salta al llegar al mínimo', async () => {
  const { party, spotify } = setup();
  await party.tick();
  await assert.rejects(() => party.voteSkip('g1'), { code: 'SKIP_DISABLED' });
  party.updateSettings({ skipVotesNeeded: 2 });
  assert.equal((await party.voteSkip('g1')).skipped, false);
  assert.equal((await party.voteSkip('g1')).skipped, false); // el mismo invitado no cuenta dos veces
  assert.equal((await party.voteSkip('g2')).skipped, true);
  assert.equal(spotify.skips, 1);
});

test('el estado público no expone identificadores de invitados', () => {
  const { party } = setup();
  party.addRequest({ guestId: 'secreto-123', guestName: 'Ana' }, track(1));
  const json = JSON.stringify(party.snapshot({ guestId: 'otro' }));
  assert.ok(!json.includes('secreto-123'));
  const mine = party.snapshot({ guestId: 'secreto-123' }).requests[0];
  assert.equal(mine.mine, true);
  assert.equal(mine.by, 'Ana');
});
