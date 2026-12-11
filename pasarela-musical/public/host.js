import { icons, h, cover, fmtTime, toast, api, subscribe, progressNow } from './common.js';

const $ = (id) => document.getElementById(id);
$('logo').innerHTML = icons.logo;
$('stage-btn').innerHTML = icons.expand;
$('stage-close').innerHTML = icons.close;
$('next').innerHTML = icons.next;

let state = null;
let serverOffset = 0;
let unsubscribe = null;
let currentCode = null;

function show(section) {
  for (const id of ['login', 'connect', 'panel']) $(id).classList.toggle('hidden', id !== section);
}

async function act(action, body = {}) {
  try {
    return await api(`/api/host/${action}`, { method: 'POST', body });
  } catch (err) {
    toast(err.message, { error: true });
    if (err.code === 'HOST_REQUIRED') start();
    throw err;
  }
}

// --- Entrada con PIN ---

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/host/login', { method: 'POST', body: { pin: $('pin').value.trim() } });
    start();
  } catch (err) {
    toast(err.message, { error: true });
    $('pin').select();
  }
});

// --- Pintado ---

function guestUrl() {
  return `${location.origin}/p/${state.code}`;
}

function renderQr() {
  if (state.code === currentCode) return;
  currentCode = state.code;
  const src = `/p/${state.code}/qr.svg?t=${Date.now()}`;
  $('qr').src = src;
  $('stage-qr').src = src;
  $('code').textContent = state.code;
  $('url').textContent = guestUrl();
}

function renderStatus() {
  const el = $('status');
  const s = state.status;
  el.textContent = s?.message ?? '';
  el.classList.toggle('hidden', !s);
  el.classList.toggle('error', s?.code === 'PREMIUM_REQUIRED' || s?.code === 'AUTH_FAILED');
}

function renderNow() {
  const np = state.nowPlaying;
  const box = $('now');
  box.replaceChildren();
  $('device').textContent = np?.device ? `🔊 ${np.device.name}` : '';
  $('playpause').innerHTML = np?.isPlaying ? icons.pause : icons.play;
  $('playpause').setAttribute('aria-label', np?.isPlaying ? 'Pausar' : 'Reproducir');
  $('playpause').disabled = !np;
  $('next').disabled = !np;
  if (!np) {
    box.append(h('p', { class: 'empty' }, 'Abre Spotify en este móvil y pon una lista para empezar.'));
  } else {
    box.append(h('div', { class: 'now' },
      cover(np.track),
      h('div', {},
        h('div', { class: 'title' }, h('span', { class: `eq${np.isPlaying ? '' : ' paused'}`, 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), np.track.name),
        h('div', { class: 'artist' }, np.track.artists),
        np.requestedBy ? h('div', { style: 'margin-top:6px' }, h('span', { class: 'badge accent' }, `Pedida por ${np.requestedBy}`)) : null,
        h('div', { class: 'progress' }, h('div', { id: 'bar' })),
        h('div', { class: 'times' }, h('span', { id: 't-pos' }, '0:00'), h('span', {}, fmtTime(np.track.durationMs))),
      ),
    ));
    updateProgress();
  }
  // Mini "sonando" en la pantalla completa
  $('stage-now').replaceChildren(...(np ? [
    np.track.image ? h('img', { src: np.track.image, alt: '' }) : null,
    h('span', {}, '♪ ', np.track.name, ' — ', np.track.artists),
  ] : []));
}

function updateProgress() {
  const np = state?.nowPlaying;
  const bar = $('bar');
  if (!np || !bar) return;
  const pos = progressNow(np, serverOffset);
  bar.style.width = `${(pos / np.track.durationMs) * 100}%`;
  $('t-pos').textContent = fmtTime(pos);
}
setInterval(updateProgress, 500);

function renderLists() {
  $('upnext-card').classList.toggle('hidden', !state.upNext.length);
  $('upnext').replaceChildren(...state.upNext.map((r) => h('li', { class: 'item' },
    cover(r.track),
    h('div', { class: 'meta' }, h('div', { class: 'name' }, r.track.name), h('div', { class: 'sub' }, `${r.track.artists} · ${r.by}`)),
    h('span', { class: 'badge ok' }, 'En cola'),
  )));

  $('req-count').textContent = state.requests.length ? String(state.requests.length) : '';
  $('requests').replaceChildren(...(state.requests.length ? state.requests.map((r, i) => h('li', { class: 'item' },
    h('div', { class: 'cover-wrap' }, cover(r.track), i < 3 ? h('span', { class: 'rank' }, i + 1) : null),
    h('div', { class: 'meta' },
      h('div', { class: 'name' }, r.track.name),
      h('div', { class: 'sub' }, `${r.track.artists} · ${r.by} · ${r.votes} ${r.votes === 1 ? 'voto' : 'votos'}`),
    ),
    h('div', { class: 'actions' },
      h('button', { class: 'icon-btn', type: 'button', title: 'Enviar ya a Spotify', 'aria-label': `Enviar ya ${r.track.name}`, html: icons.send, onclick: () => act('send-now', { id: r.id }).then(() => toast('Enviada a la cola de Spotify'), () => {}) }),
      h('button', { class: 'icon-btn', type: 'button', title: 'Quitar', 'aria-label': `Quitar ${r.track.name}`, html: icons.trash, onclick: () => act('remove', { id: r.id }).catch(() => {}) }),
    ),
  )) : [h('li', { class: 'empty' }, 'Aún no hay peticiones. Enseña el QR a los invitados.')]));

  $('history-card').classList.toggle('hidden', !state.history.length);
  $('history').replaceChildren(...state.history.map((r) => h('li', { class: 'item' },
    cover(r.track),
    h('div', { class: 'meta' }, h('div', { class: 'name' }, r.track.name), h('div', { class: 'sub' }, `${r.track.artists} · ${r.by}`)),
    h('span'),
  )));
}

function renderSettings() {
  $('max-out').textContent = state.settings.maxPerGuest;
  $('skip-out').textContent = state.settings.skipVotesNeeded;
  $('paused').checked = state.settings.paused;
}

function render() {
  $('mode-badge').replaceChildren(state.mock ? h('span', { class: 'badge accent' }, 'Modo demo') : '');
  if (!state.connected) {
    show('connect');
    return;
  }
  show('panel');
  renderQr();
  renderStatus();
  renderNow();
  renderLists();
  renderSettings();
}

// --- Controles ---

$('playpause').addEventListener('click', () => act(state.nowPlaying?.isPlaying ? 'pause' : 'play').catch(() => {}));
$('next').addEventListener('click', () => act('next').catch(() => {}));

for (const btn of document.querySelectorAll('[data-step]')) {
  btn.addEventListener('click', () => {
    const key = btn.dataset.step;
    act('settings', { [key]: state.settings[key] + Number(btn.dataset.delta) }).catch(() => {});
  });
}

$('paused').addEventListener('change', (e) => act('settings', { paused: e.target.checked }).catch(() => {}));

$('code-btn').addEventListener('click', async () => {
  if (!confirm('Se creará un QR nuevo y el enlace anterior dejará de funcionar. ¿Seguir?')) return;
  await act('new-code').catch(() => {});
  toast('Nuevo código creado');
});

$('clear-btn').addEventListener('click', async () => {
  if (!confirm('¿Borrar todas las peticiones pendientes?')) return;
  await act('clear').catch(() => {});
});

$('logout-btn').addEventListener('click', async () => {
  if (!confirm('¿Desconectar tu cuenta de Spotify? Los invitados no podrán pedir hasta que vuelvas a conectar.')) return;
  await act('logout-spotify').catch(() => {});
});

$('copy-btn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(guestUrl());
    toast('Enlace copiado');
  } catch {
    toast('No se pudo copiar; mantén pulsado el enlace', { error: true });
  }
});

$('share-btn').addEventListener('click', async () => {
  if (navigator.share) {
    navigator.share({ title: 'Pide tu canción', text: 'Pide canciones para la fiesta desde aquí:', url: guestUrl() }).catch(() => {});
  } else {
    $('copy-btn').click();
  }
});

// Pantalla completa del QR
$('stage-btn').addEventListener('click', () => {
  $('stage').classList.remove('hidden');
  document.documentElement.requestFullscreen?.().catch(() => {});
});
$('stage-close').addEventListener('click', () => {
  $('stage').classList.add('hidden');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('stage').classList.add('hidden');
});

// Mantener la pantalla encendida (Safari iOS 16.4+, Chrome Android)
let wakeLock = null;
async function setWake(on) {
  try {
    if (on) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else {
      await wakeLock?.release();
      wakeLock = null;
    }
  } catch {
    $('wake').checked = false;
    toast('Este navegador no permite mantener la pantalla encendida', { error: true });
  }
}
$('wake').addEventListener('change', (e) => setWake(e.target.checked));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && $('wake').checked && !wakeLock) setWake(true);
});
if (!('wakeLock' in navigator)) $('wake').closest('.setting').classList.add('hidden');

// --- Arranque ---

async function start() {
  const params = new URLSearchParams(location.search);
  if (params.get('error')) {
    toast(params.get('error'), { error: true });
    history.replaceState(null, '', '/host');
  }
  const me = await api('/api/host/me');
  if (!me.host) {
    unsubscribe?.();
    unsubscribe = null;
    show('login');
    $('pin').focus();
    return;
  }
  unsubscribe ??= subscribe('/api/host/events', (s) => {
    state = s;
    serverOffset = s.serverTime - Date.now();
    render();
  }, { onBroken: () => start().catch(() => {}) });
}

start().catch((err) => toast(err.message, { error: true }));
