// Seguir una ruta: posición en el mapa y aviso al salirse. La posición no sale del móvil.
import { Follower, direction } from './geo.js';
import { dot, drawRoute, h, icon, km, makeMap, meters, toast } from './ui.js';

// --- Rutas guardadas en el móvil ----------------------------------------------

const SAVED = 'ct_saved_routes';
export function savedRoutes() {
  try {
    return JSON.parse(localStorage.getItem(SAVED)) ?? [];
  } catch {
    return [];
  }
}

/** Deja la ruta en el móvil para poder seguirla sin cobertura (las 5 últimas). */
export function saveRoute(r, pts) {
  const step = Math.max(1, Math.ceil(pts.length / 2000));
  const few = pts.filter((_, i) => i % step === 0 || i === pts.length - 1)
    .map(p => [+p.lat.toFixed(6), +p.lon.toFixed(6), Math.round(p.incl)]);
  let list = [{ id: r.id, title: r.title, author: r.author, meters: r.meters, pts: few },
    ...savedRoutes().filter(x => x.id !== r.id)].slice(0, 5);
  while (list.length) {
    try {
      localStorage.setItem(SAVED, JSON.stringify(list));
      return;
    } catch {
      list = list.slice(0, -1); // sin sitio: se quita la más vieja
    }
  }
}
export const clearSaved = () => localStorage.removeItem(SAVED);
export function savedRoute(id) {
  const r = savedRoutes().find(x => x.id === id);
  return r ? { ...r, pts: r.pts.map(p => ({ lat: p[0], lon: p[1], incl: p[2] })) } : null;
}

// --- Sonido --------------------------------------------------------------------

class Sound {
  on = true;

  /** Tiene que llamarse al tocar un botón: en iPhone, si no, no suena. */
  unlock() {
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback'; // suena aunque esté en silencio
      this.ctx ??= new (window.AudioContext || window.webkitAudioContext)();
      this.resume();
    } catch { /* sin sonido queda el aviso en pantalla */ }
  }

  resume() {
    this.ctx?.resume().catch(() => {});
  }

  play(notes) {
    if (!this.on || !this.ctx) return;
    this.resume();
    let t = this.ctx.currentTime + 0.02;
    for (const [freq, len] of notes) {
      const osc = this.ctx.createOscillator(), vol = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = freq;
      vol.gain.setValueAtTime(0.0001, t);
      vol.gain.exponentialRampToValueAtTime(0.35, t + 0.01);
      vol.gain.exponentialRampToValueAtTime(0.0001, t + len);
      osc.connect(vol).connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + len);
      t += len + 0.04;
    }
  }

  leave() { this.play([[880, 0.18], [587, 0.18], [880, 0.18], [587, 0.3]]); }
  back() { this.play([[660, 0.12], [990, 0.2]]); }
  done() { this.play([[523, 0.15], [659, 0.15], [784, 0.15], [1047, 0.4]]); }
}

// --- Pantalla --------------------------------------------------------------------

/** Pinta la pantalla de seguir en root y devuelve la función que la cierra. */
export function followScreen(root, r, onExit) {
  const sound = new Sound(), f = new Follower(r.pts);

  const title = h('b', null, 'PULSA EMPEZAR'), sub = h('span', null, r.title);
  const banner = h('div', { class: 'fw-banner', role: 'status', 'aria-live': 'assertive' }, title, sub);
  const cell = (label, value) => {
    const b = h('b', null, value);
    return [h('div', { class: 'stat' }, h('span', null, label), b), b];
  };
  const [cOff, dOff] = cell('A la ruta', '–'), [cLeft, dLeft] = cell('Te queda', km(f.total));
  const [cDone, dDone] = cell('Hecho', '0 %'), [cAcc, dAcc] = cell('GPS', '–');
  const mapEl = h('div', { class: 'fw-map' }), bar = h('div', { class: 'fw-btns' });
  const soundBtn = h('button', { class: 'mapbtn', type: 'button', 'aria-label': 'Sonido', onclick: () => {
    sound.on = !sound.on;
    soundBtn.replaceChildren(icon(sound.on ? 'sound' : 'mute'));
    toast(sound.on ? 'Sonido activado' : 'Sonido quitado');
  } }, icon('sound'));
  const centerBtn = h('button', { class: 'mapbtn on', type: 'button', 'aria-label': 'Centrar en mí', onclick: () => center(true) }, icon('target'));
  const tools = h('div', { class: 'maptools' }, centerBtn, soundBtn);
  root.replaceChildren(h('div', { class: 'fw' },
    banner,
    h('div', { class: 'fw-mid' }, mapEl, tools),
    h('div', { class: 'fw-panel' }, h('div', { class: 'stats four' }, cOff, cLeft, cDone, cAcc), bar)));

  const { map, layerButton } = makeMap(mapEl);
  tools.append(layerButton);
  const line = drawRoute(map, r.pts, { width: 6 });
  const a = r.pts[0], z = r.pts[r.pts.length - 1];
  L.marker([z.lat, z.lon], { icon: dot('end', 'B'), interactive: false }).addTo(map);
  L.marker([a.lat, a.lon], { icon: dot('start', 'A'), interactive: false }).addTo(map);
  map.fitBounds(line.getBounds(), { padding: [30, 30], maxZoom: 18, animate: false });

  // El cartel de arriba cambia de alto: el mapa tiene que enterarse
  const resize = new ResizeObserver(() => map.invalidateSize({ animate: false }));
  resize.observe(mapEl);

  let me, ring, guide, pos = null, centered = true;
  let running = false, watch = null, lock = null, lastFix = 0, lastBeep = 0, hiddenAt = 0;

  function center(on) {
    centered = on;
    centerBtn.classList.toggle('on', on);
    if (on && pos) map.setView([pos.lat, pos.lon], Math.max(map.getZoom(), 18));
  }
  map.on('dragstart', () => center(false));

  function say(cls, big, small) {
    banner.className = `fw-banner ${cls}`;
    if (title.textContent !== big) title.textContent = big;
    if (sub.textContent !== small) sub.textContent = small;
  }

  function onPos(p) {
    if (!running) return;
    const { latitude: lat, longitude: lon, accuracy: acc } = p.coords;
    const first = !pos;
    pos = { lat, lon };
    lastFix = Date.now();
    const s = f.update(lat, lon, acc);
    const target = [s.near.lat, s.near.lon];
    if (!me) {
      ring = L.circle([lat, lon], { radius: acc, color: '#1F7AFF', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
      guide = L.polyline([], { color: '#E0263C', weight: 4, dashArray: '6 8', interactive: false }).addTo(map);
      me = L.marker([lat, lon], { icon: dot('me'), interactive: false, zIndexOffset: 1000 }).addTo(map);
    }
    me.setLatLng([lat, lon]);
    ring.setLatLng([lat, lon]).setRadius(acc);
    guide.setLatLngs(s.state === 'off' || s.state === 'far' ? [[lat, lon], target] : []);
    if (centered) {
      if (s.state === 'far') {
        if (first) map.fitBounds(L.latLngBounds([[lat, lon], target]), { padding: [50, 50], maxZoom: 18, animate: false });
      } else if (first || s.event === 'join') map.setView([lat, lon], 18, { animate: false });
      else map.panTo([lat, lon], { animate: false });
    }
    dOff.textContent = meters(s.d);
    dLeft.textContent = meters(s.left);
    dDone.textContent = `${Math.min(100, Math.round(s.along / s.total * 100))} %`;
    dAcc.textContent = `±${Math.round(acc)} m`;

    const where = `a ${meters(s.d)}, al ${direction(lat, lon, s.near.lat, s.near.lon)}`;
    if (s.state === 'weak') say('warn', 'GPS FLOJO', 'Ponte a cielo abierto. Ahora no puedo saber si vas bien.');
    else if (s.state === 'far') say('warn', 'VE HACIA LA RUTA', `Está ${where}`);
    else if (s.state === 'off') say('bad', 'TE HAS SALIDO', `La ruta está ${where}`);
    else if (s.state === 'done') say('ok', '¡RUTA COMPLETADA!', r.title);
    else say('ok', 'VAS BIEN', `Te quedan ${meters(s.left)}`);

    if (s.event === 'join' || s.event === 'back') sound.back();
    else if (s.event === 'done') sound.done();
    else if (s.event === 'leave' || (s.state === 'off' && Date.now() - lastBeep > 10000)) {
      sound.leave();
      lastBeep = Date.now();
    }
  }

  function onError(e) {
    if (!running) return;
    if (e.code === 1) {
      stop();
      buttons();
      say('bad', 'SIN PERMISO DE UBICACIÓN', 'En el iPhone: Ajustes › Privacidad y seguridad › Localización › Sitios web de Safari › Al usar la app, con Ubicación exacta.');
    } else if (Date.now() - lastFix > 15000) {
      say('warn', 'SIN SEÑAL DE GPS', 'Ponte a cielo abierto. Hasta que vuelva no puedo avisarte.');
    }
  }

  const tick = setInterval(() => {
    if (running && !document.hidden && Date.now() - lastFix > 20000) {
      say('warn', 'SIN SEÑAL DE GPS', 'Ponte a cielo abierto. Hasta que vuelva no puedo avisarte.');
    }
  }, 3000);

  function listen() {
    if (watch != null) navigator.geolocation.clearWatch(watch);
    watch = navigator.geolocation.watchPosition(onPos, onError, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }

  /** Que la pantalla no se apague sola. */
  async function awake() {
    if (!running || document.hidden) return;
    try {
      lock = await navigator.wakeLock.request('screen');
      if (!running) lock.release();
    } catch {
      toast('No puedo dejar la pantalla encendida: ponla sin bloqueo automático en Ajustes.');
    }
  }

  function onVisible() {
    if (!running) return;
    if (document.hidden) {
      hiddenAt = Date.now();
      return;
    }
    if (hiddenAt && Date.now() - hiddenAt > 5000) toast('Con la pantalla apagada o en otra app no te puedo avisar.');
    hiddenAt = 0;
    lastFix = Date.now();
    sound.resume();
    listen();
    awake();
  }
  document.addEventListener('visibilitychange', onVisible);

  function start() {
    if (!navigator.geolocation) {
      say('bad', 'ESTE NAVEGADOR NO DA LA UBICACIÓN', 'Abre la web en Safari.');
      return;
    }
    sound.unlock();
    sound.back();
    running = true;
    lastFix = Date.now();
    say('warn', 'BUSCANDO GPS…', 'Si lo pregunta, permite la ubicación.');
    listen();
    awake();
    buttons();
  }

  function stop() {
    running = false;
    if (watch != null) navigator.geolocation.clearWatch(watch);
    watch = null;
    lock?.release().catch(() => {});
    lock = null;
  }

  function buttons() {
    const b = (cls, text, onclick) => h('button', { class: `btn ${cls}`, type: 'button', onclick }, text);
    if (running) bar.replaceChildren(b('danger', 'Terminar', () => { if (confirm('¿Dejar de seguir la ruta?')) onExit(); }));
    else bar.replaceChildren(b('', 'Empezar', start), b('ghost', 'Volver', onExit));
  }
  buttons();

  return () => {
    stop();
    clearInterval(tick);
    document.removeEventListener('visibilitychange', onVisible);
    sound.ctx?.close().catch(() => {});
    resize.disconnect();
    map.remove();
  };
}
