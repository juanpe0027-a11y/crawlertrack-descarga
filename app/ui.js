// Piezas de pantalla. El texto entra siempre como texto: lo que escriban otros pilotos nunca se ejecuta.
import { colorRuns } from './geo.js';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter(x => x != null && x !== false));
  return el;
}

const NS = 'http://www.w3.org/2000/svg';
const PATHS = {
  map: 'M9 4 3 6.5V20l6-2.500 6 2.500 6-2.500V4l-6 2.500zM9 4v13.500M15 6.500V20',
  cup: 'M7 4h10v5a5 5 0 0 1-10 0zM7 5.500H4a3 3 0 0 0 3 4.500M17 5.500h3a3 3 0 0 1-3 4.500M12 14v4M8 20h8',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4.500 20a7.500 7.500 0 0 1 15 0',
  back: 'M15 5l-7 7 7 7',
  heart: 'M12 20s-7.500-4.600-7.500-10A4.300 4.300 0 0 1 12 7.200 4.300 4.300 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10z',
  chat: 'M4 5h16v11H9l-5 4z',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  target: 'M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14M12 2v5M12 17v5M2 12h5M17 12h5',
  sound: 'M4 9v6h4l5 4V5L8 9zM16.500 9a4 4 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11',
  mute: 'M4 9v6h4l5 4V5L8 9zM17 9.500l5 5M22 9.500l-5 5',
};

function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}
export const icon = (name, size = 24) =>
  svg('svg', { viewBox: '0 0 24 24', width: size, height: size, class: 'ic', 'aria-hidden': 'true' }, svg('path', { d: PATHS[name] }));

/** Dibujo pequeño del trazado para las tarjetas. */
export function thumb(pts) {
  const step = Math.max(1, Math.floor(pts.length / 80));
  const few = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  const k = Math.cos(few[0].lat * Math.PI / 180);
  const xs = few.map(p => p.lon * k), ys = few.map(p => -p.lat);
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0, t = Math.max(...ys) - y0, s = 60 / (Math.max(w, t) || 1);
  const xy = p => `${(38 - w * s / 2 + (p.lon * k - x0) * s).toFixed(1)},${(38 - t * s / 2 + (-p.lat - y0) * s).toFixed(1)}`;
  return svg('svg', { viewBox: '0 0 76 76', class: 'thumb', 'aria-hidden': 'true' },
    ...colorRuns(few).map(r => svg('polyline', { points: r.pts.map(xy).join(' '), stroke: r.color })));
}

export function avatar(name, src, size = '') {
  const el = h('span', { class: `avatar ${size}` }, (name || '?').trim().charAt(0).toUpperCase());
  if (src) el.append(h('img', { src, alt: '', loading: 'lazy', onerror: e => e.target.remove() }));
  return el;
}

let toastTimer;
export function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4500);
}

export const spinner = () => h('div', { class: 'spin', role: 'progressbar', 'aria-label': 'Cargando' });
export const num = (v, d = 0) => Number(v).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
export const km = m => `${num(m / 1000, m < 100000 ? 2 : 0)} km`;
export const meters = m => m < 1000 ? `${Math.round(m)} m` : km(m);
export const time = s => {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};
export const day = d => new Date(d).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
export const stat = (label, value) => h('div', { class: 'stat' }, h('span', null, label), h('b', null, value));

// --- Mapa --------------------------------------------------------------------

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const LAYERS = [
  ['Satélite', `${ESRI}World_Imagery/MapServer/tile/{z}/{y}/{x}`, '© Esri, Maxar'],
  ['Topográfico', `${ESRI}World_Topo_Map/MapServer/tile/{z}/{y}/{x}`, '© Esri'],
  ['Mapa', 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', '© OpenStreetMap'],
];

export function makeMap(el) {
  const map = L.map(el, { zoomControl: false, preferCanvas: true, maxZoom: 20 }).setView([40.2, -3.7], 5);
  map.attributionControl.setPrefix('');
  let i = Number(localStorage.getItem('ct_layer')) % LAYERS.length || 0, tiles;
  const set = () => {
    tiles?.remove();
    tiles = L.tileLayer(LAYERS[i][1], { attribution: LAYERS[i][2], maxZoom: 20, maxNativeZoom: 19, crossOrigin: 'anonymous' }).addTo(map);
  };
  set();
  const change = () => {
    i = (i + 1) % LAYERS.length;
    localStorage.setItem('ct_layer', i);
    set();
    toast(LAYERS[i][0]);
  };
  const layerButton = h('button', { class: 'mapbtn', type: 'button', 'aria-label': 'Cambiar el tipo de mapa', onclick: change }, icon('layers'));
  return { map, layerButton };
}

export function drawRoute(target, pts, { width = 5, onclick } = {}) {
  const g = L.featureGroup();
  const ll = p => [p.lat, p.lon];
  L.polyline(pts.map(ll), { color: '#fff', weight: width + 4, opacity: 0.9 }).addTo(g);
  for (const r of colorRuns(pts)) L.polyline(r.pts.map(ll), { color: r.color, weight: width }).addTo(g);
  if (onclick) g.on('click', onclick);
  return g.addTo(target);
}

export const dot = (cls, text = '') => L.divIcon({ className: `dot ${cls}`, html: text, iconSize: [26, 26] });
