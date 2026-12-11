import { icons, h, cover, fmtTime, toast, api, subscribe, progressNow, randomId } from './common.js';

const code = location.pathname.split('/')[2].toUpperCase();
const base = `/api/p/${code}`;

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* modo privado */ } },
};

let guestId = store.get('guestId');
if (!guestId) {
  guestId = randomId();
  store.set('guestId', guestId);
}
let guestName = store.get('guestName') || '';

const $ = (id) => document.getElementById(id);
$('logo').innerHTML = icons.logo;
$('search-icon').outerHTML = icons.search;

let state = null;
let serverOffset = 0;
let results = [];
let lastQuery = '';

// --- Nombre ---

function renderName() {
  $('name-btn').textContent = guestName ? `👤 ${guestName}` : '👤 Tu nombre';
}

function askName() {
  const value = prompt('¿Cómo te llamas? Saldrá junto a tus peticiones.', guestName);
  if (value === null) return false;
  guestName = value.trim().slice(0, 24);
  store.set('guestName', guestName);
  renderName();
  return true;
}

$('name-btn').addEventListener('click', askName);
renderName();

// --- Pintado ---

function setNotice(text, error = false) {
  const el = $('notice');
  el.textContent = text ?? '';
  el.classList.toggle('hidden', !text);
  el.classList.toggle('error', error);
}

function renderNow() {
  const np = state.nowPlaying;
  const box = $('now');
  box.replaceChildren();
  $('requested-by').replaceChildren();
  if (!np) {
    box.append(h('p', { class: 'empty' }, state.connected ? 'Ahora mismo no suena nada.' : 'El anfitrión aún está preparando la música.'));
    $('skip-row').classList.add('hidden');
    return;
  }
  if (np.requestedBy) $('requested-by').append(h('span', { class: 'badge accent' }, `Pedida por ${np.requestedBy}`));
  box.append(h('div', { class: 'now' },
    cover(np.track),
    h('div', {},
      h('div', { class: 'title' }, h('span', { class: `eq${np.isPlaying ? '' : ' paused'}`, 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), np.track.name),
      h('div', { class: 'artist' }, np.track.artists),
      h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Progreso de la canción' }, h('div', { id: 'bar' })),
      h('div', { class: 'times' }, h('span', { id: 't-pos' }, '0:00'), h('span', {}, fmtTime(np.track.durationMs))),
    ),
  ));
  updateProgress();

  const { needed, votes, votedByMe } = state.skip;
  $('skip-row').classList.toggle('hidden', !needed);
  if (needed) {
    $('skip-text').textContent = `${votes} de ${needed} votos para saltar`;
    $('skip-btn').disabled = votedByMe;
    $('skip-btn').textContent = votedByMe ? 'Has votado saltar' : 'Votar para saltar';
  }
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

function requestItem(r, i, { votable = true } = {}) {
  const sub = [r.track.artists, r.mine ? 'tu petición' : `pedida por ${r.by}`].join(' · ');
  return h('li', { class: 'item' },
    h('div', { class: 'cover-wrap' }, cover(r.track), votable && i < 3 ? h('span', { class: 'rank', 'aria-hidden': 'true' }, i + 1) : null),
    h('div', { class: 'meta' }, h('div', { class: 'name' }, r.track.name), h('div', { class: 'sub' }, sub)),
    votable
      ? h('div', { class: 'actions' }, h('button', {
        class: `vote${r.votedByMe ? ' on' : ''}`,
        type: 'button',
        'aria-pressed': String(r.votedByMe),
        'aria-label': `${r.votedByMe ? 'Quitar voto a' : 'Votar'} ${r.track.name}. ${r.votes} votos`,
        disabled: r.mine,
        title: r.mine ? 'Tu petición ya cuenta con tu voto' : undefined,
        onclick: () => vote(r.id),
      }, h('span', { html: icons.up }), r.votes))
      : h('span', { class: 'badge ok' }, 'En cola'),
  );
}

function renderLists() {
  const q = $('queue');
  q.replaceChildren(...(state.requests.length
    ? state.requests.map((r, i) => requestItem(r, i))
    : [h('li', { class: 'empty' }, 'Todavía no hay peticiones. ¡Busca una canción y sé el primero!')]));

  $('upnext-card').classList.toggle('hidden', !state.upNext.length);
  $('upnext').replaceChildren(...state.upNext.map((r, i) => requestItem(r, i, { votable: false })));

  $('history-card').classList.toggle('hidden', !state.history.length);
  $('history').replaceChildren(...state.history.map((r) => h('li', { class: 'item' },
    cover(r.track),
    h('div', { class: 'meta' }, h('div', { class: 'name' }, r.track.name), h('div', { class: 'sub' }, `${r.track.artists} · ${r.by}`)),
    h('span'),
  )));
}

function resultAction(track) {
  if (state?.nowPlaying?.track.uri === track.uri) return h('span', { class: 'badge ok' }, 'Sonando');
  if (state?.upNext.some((r) => r.track.uri === track.uri)) return h('span', { class: 'badge ok' }, 'En cola');
  const pending = state?.requests.find((r) => r.track.uri === track.uri);
  if (pending) {
    return h('button', {
      class: `vote${pending.votedByMe ? ' on' : ''}`,
      type: 'button',
      'aria-label': `Ya está pedida. ${pending.votedByMe ? 'Quitar voto' : 'Votar'}`,
      disabled: pending.mine,
      onclick: () => vote(pending.id),
    }, h('span', { html: pending.votedByMe ? icons.check : icons.up }), pending.votes);
  }
  return h('button', { class: 'btn sm primary', type: 'button', onclick: (e) => requestTrack(track, e.currentTarget) }, h('span', { html: icons.plus, style: 'display:inline-flex;width:16px' }), 'Pedir');
}

function renderResults() {
  const card = $('results-card');
  card.classList.toggle('hidden', !lastQuery);
  if (!lastQuery) return;
  const max = state?.settings.maxPerGuest;
  $('mine-count').textContent = max ? `${state.myPending}/${max} pedidas` : '';
  $('mine-count').className = 'small';
  $('mine-count').style.cssText = 'text-transform:none;letter-spacing:0';
  $('results').replaceChildren(...(results.length
    ? results.map((t) => h('li', { class: 'item' },
      cover(t),
      h('div', { class: 'meta' }, h('div', { class: 'name' }, t.name, t.explicit ? h('span', { class: 'badge', style: 'margin-left:6px' }, 'E') : null), h('div', { class: 'sub' }, t.artists)),
      h('div', { class: 'actions' }, resultAction(t)),
    ))
    : [h('li', { class: 'empty' }, `Sin resultados para “${lastQuery}”`)]));
}

function render() {
  if (!state) return;
  if (!state.connected) setNotice('El anfitrión todavía no ha conectado Spotify. Puedes ir buscando canciones en un momento.');
  else if (state.settings.paused) setNotice('El anfitrión ha pausado las peticiones por ahora.');
  else setNotice(null);
  renderNow();
  renderLists();
  renderResults();
}

// --- Acciones ---

async function vote(id) {
  try {
    const { voted } = await api(`${base}/vote`, { method: 'POST', body: { guestId, id } });
    toast(voted ? 'Voto añadido' : 'Voto quitado');
  } catch (err) {
    toast(err.message, { error: true });
  }
}

async function requestTrack(track, button) {
  if (!guestName && store.get('askedName') !== '1') {
    store.set('askedName', '1');
    askName();
  }
  button.disabled = true;
  try {
    const { merged } = await api(`${base}/request`, { method: 'POST', body: { guestId, name: guestName, uri: track.uri } });
    toast(merged ? 'Ya estaba pedida: le has sumado tu voto' : '¡Pedida! Se ha añadido a la lista');
  } catch (err) {
    toast(err.message, { error: true });
    button.disabled = false;
  }
}

$('skip-btn').addEventListener('click', async () => {
  try {
    const r = await api(`${base}/skip`, { method: 'POST', body: { guestId } });
    toast(r.skipped ? 'Canción saltada' : `Voto registrado (${r.votes}/${r.needed})`);
  } catch (err) {
    toast(err.message, { error: true });
  }
});

// --- Búsqueda ---

let searchTimer;
let searchSeq = 0;
async function search(q) {
  const seq = ++searchSeq;
  if (q.length < 2) {
    lastQuery = '';
    results = [];
    renderResults();
    return;
  }
  try {
    const data = await api(`${base}/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return; // llegó una búsqueda más nueva
    lastQuery = q;
    results = data.results;
    renderResults();
  } catch (err) {
    if (seq === searchSeq) toast(err.message, { error: true });
  }
}

$('q').addEventListener('input', (e) => {
  const q = e.target.value.trim();
  $('clear').classList.toggle('hidden', !e.target.value);
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => search(q), 350);
});

$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    clearTimeout(searchTimer);
    search(e.target.value.trim());
    e.target.blur(); // cierra el teclado en el móvil
  }
});

$('clear').addEventListener('click', () => {
  $('q').value = '';
  $('clear').classList.add('hidden');
  search('');
  $('q').focus();
});

// --- Tiempo real ---

subscribe(`${base}/events?guest=${encodeURIComponent(guestId)}`, (s) => {
  state = s;
  serverOffset = s.serverTime - Date.now();
  render();
}, {
  onBroken: async () => {
    try {
      await api(`${base}/search?q=`);
    } catch (err) {
      if (err.code === 'BAD_CODE') setNotice('Este enlace ya no es válido. Escanea de nuevo el QR del anfitrión.', true);
      else setNotice('Sin conexión con la fiesta. Reintentando…', true);
      return;
    }
    setNotice('Reconectando…');
  },
});
