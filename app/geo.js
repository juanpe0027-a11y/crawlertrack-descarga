// Cálculos sin pantalla: distancias, color de la inclinación y seguimiento de una ruta.

const RAD = Math.PI / 180;

export function dist(aLat, aLon, bLat, bLon) {
  const dLat = (bLat - aLat) * RAD, dLon = (bLon - aLon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Punto más cercano del tramo a-b (aproximación plana, como en la app). */
export function nearestOnSegment(lat, lon, a, b) {
  const kx = Math.cos(lat * RAD) * 111320, ky = 110540;
  const ax = (a.lon - lon) * kx, ay = (a.lat - lat) * ky;
  const dx = (b.lon - a.lon) * kx, dy = (b.lat - a.lat) * ky;
  const l2 = dx * dx + dy * dy;
  const u = l2 === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / l2));
  return { d: Math.hypot(ax + u * dx, ay + u * dy), u, lat: a.lat + u * (b.lat - a.lat), lon: a.lon + u * (b.lon - a.lon) };
}

const NAMES = ['norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste'];
/** Hacia dónde queda b visto desde a. */
export function direction(aLat, aLon, bLat, bLon) {
  const x = (bLon - aLon) * Math.cos(aLat * RAD), y = bLat - aLat;
  return NAMES[Math.round(((Math.atan2(x, y) / RAD + 360) % 360) / 45) % 8];
}

// Misma escala que app/lib/theme.dart
const STOPS = [[0, 61, 220, 132], [15, 245, 195, 59], [30, 255, 90, 31], [45, 224, 38, 60]];
export function inclColor(angle) {
  const a = Math.abs(angle);
  for (let i = 1; i < STOPS.length; i++) {
    const lo = STOPS[i - 1], hi = STOPS[i];
    if (a <= hi[0]) {
      const t = (a - lo[0]) / (hi[0] - lo[0]);
      const c = k => Math.round(lo[k] + (hi[k] - lo[k]) * t);
      return `rgb(${c(1)},${c(2)},${c(3)})`;
    }
  }
  return '#E0263C';
}

/** Tramos seguidos del mismo color (cada 2,5°), para pintar menos líneas. */
export function colorRuns(pts) {
  const out = [];
  const key = p => Math.round(Math.min(45, Math.abs(p.incl || 0)) / 2.5);
  for (let i = 1; i < pts.length; i++) {
    const k = key(pts[i]);
    const run = out[out.length - 1];
    if (run && run.k === k) run.pts.push(pts[i]);
    else out.push({ k, color: inclColor(k * 2.5), pts: [pts[i - 1], pts[i]] });
  }
  return out;
}

/** PostgREST devuelve las geografías como EWKB en hexadecimal; se lee un POINT. */
export function parsePoint(v) {
  if (v && Array.isArray(v.coordinates)) return { lat: v.coordinates[1], lon: v.coordinates[0] };
  if (typeof v !== 'string' || v.length < 42) return null;
  const b = new Uint8Array(v.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(v.substr(i * 2, 2), 16);
  const d = new DataView(b.buffer), little = b[0] === 1;
  const off = d.getUint32(1, little) & 0x20000000 ? 9 : 5;
  if (b.length < off + 16) return null;
  return { lon: d.getFloat64(off, little), lat: d.getFloat64(off + 8, little) };
}

const BASE = 15; // metros, como en la app

/**
 * Sigue una ruta con las posiciones del GPS.
 * update() devuelve:
 *   state: 'weak' (GPS flojo) | 'far' (aún no ha llegado) | 'on' | 'off' | 'done'
 *   event: 'join' | 'leave' | 'back' | 'done' | null   (lo que acaba de pasar)
 */
export class Follower {
  constructor(pts) {
    this.pts = pts;
    this.cum = [0];
    for (let i = 1; i < pts.length; i++) {
      this.cum.push(this.cum[i - 1] + dist(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon));
    }
    this.total = this.cum[this.cum.length - 1];
    this.idx = 0;
    this.joined = false;
    this.off = false;
    this.done = false;
    this.strikes = 0;
    this.walked = 0; // metros de ruta recorridos hacia delante
    this.along = 0;
  }

  _scan(lat, lon, from, to) {
    let best = null;
    for (let i = Math.max(0, from); i < Math.min(this.pts.length - 1, to); i++) {
      const n = nearestOnSegment(lat, lon, this.pts[i], this.pts[i + 1]);
      if (!best || n.d < best.d) best = { ...n, i };
    }
    return best;
  }

  /** Primer sitio de la ruta que queda a menos de lim (si empieza y acaba igual, gana el principio). */
  _firstWithin(lat, lon, lim) {
    let best = null;
    for (let i = 0; i < this.pts.length - 1; i++) {
      const n = nearestOnSegment(lat, lon, this.pts[i], this.pts[i + 1]);
      if (n.d <= lim) {
        if (!best || n.d < best.d) best = { ...n, i };
      } else if (best) break;
    }
    return best;
  }

  _alongOf(n) {
    return this.cum[n.i] + n.u * (this.cum[n.i + 1] - this.cum[n.i]);
  }

  /** Tramos a menos de 60 m por detrás y 250 m por delante de donde iba. */
  _window() {
    let a = this.idx, b = this.idx + 1;
    while (a > 0 && this.along - this.cum[a] < 60) a--;
    while (b < this.pts.length - 1 && this.cum[b] - this.along < 250) b++;
    return [a, b];
  }

  /** En ida y vuelta por el mismo camino, los dos sentidos están igual de cerca: gana seguir hacia delante. */
  _track(lat, lon, lim) {
    const [a, b] = this._window();
    let best = this._scan(lat, lon, a, b);
    if (best.d > lim) return best;
    const d = best.d;
    let cost = Infinity;
    for (let i = a; i < b; i++) {
      const n = { ...nearestOnSegment(lat, lon, this.pts[i], this.pts[i + 1]), i };
      if (n.d > lim) continue;
      const step = this._alongOf(n) - this.along;
      const c = n.d + (step < 0 ? -step * 0.1 : step * 0.02);
      if (c < cost) {
        cost = c;
        best = n;
      }
    }
    return { ...best, d };
  }

  update(lat, lon, acc = 5) {
    // Con mal GPS se da más margen para no avisar sin motivo.
    const lim = Math.max(BASE, Math.min(acc * 1.5, 40));
    let near, event = null;
    if (!this.joined) {
      near = this._firstWithin(lat, lon, lim) || this._scan(lat, lon, 0, this.pts.length);
    } else {
      near = this._track(lat, lon, lim);
      if (near.d > 40) {
        const all = this._scan(lat, lon, 0, this.pts.length);
        if (all.d <= lim) near = all; // ha cogido la ruta por otro sitio
        else if (all.d < near.d) near = all;
      }
    }
    const res = state => ({
      state, event, d: near.d, near: { lat: near.lat, lon: near.lon },
      along: this.along, left: Math.max(0, this.total - this.along), total: this.total,
    });

    if (acc > 50) return res('weak');

    if (!this.joined) {
      if (near.d > lim) return res('far');
      this.joined = true;
      event = 'join';
      this.idx = near.i;
      this.along = this._alongOf(near);
      return res('on');
    }

    if (near.d <= lim) {
      this.strikes = 0;
      const to = this._alongOf(near), step = to - this.along;
      if (step > 0 && step < 250) this.walked += step;
      this.idx = near.i;
      this.along = to;
      if (this.off) {
        this.off = false;
        event = 'back';
      }
      if (!this.done && this.total - this.along < BASE && this.walked > this.total * 0.5) {
        this.done = true;
        event = 'done';
      }
      return res(this.done ? 'done' : 'on');
    }

    if (this.done) return res('done');
    // Dos posiciones seguidas fuera: un salto suelto del GPS no cuenta.
    if (!this.off && ++this.strikes >= 2) {
      this.off = true;
      event = 'leave';
    }
    return res(this.off ? 'off' : 'on');
  }
}
