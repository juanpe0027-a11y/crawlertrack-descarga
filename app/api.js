// Único archivo que habla con el servidor (igual que app/lib/cloud.dart, ADR-0011).
import { SUPABASE_KEY, SUPABASE_URL } from './config.js';
import { parsePoint } from './geo.js';

const KEY = 'ct_session';

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const MESSAGES = {
  'Invalid login credentials': 'Correo o contraseña incorrectos',
  'Email not confirmed': 'Todavía no has activado la cuenta',
  'Token has expired or is invalid': 'El código no es correcto o ha caducado',
  'User already registered': 'Ya hay una cuenta con ese correo',
};
export const NOT_CONFIRMED = MESSAGES['Email not confirmed'];

const readSession = () => JSON.parse(localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || 'null');
let session = null;
try {
  session = readSession();
} catch { /* guardado estropeado: se vuelve a entrar */ }
let onLogout = () => {};

export const uid = () => session?.u ?? null;
export const email = () => session?.e ?? '';
export const setOnLogout = f => { onLogout = f; };

/** keep: dejar la sesión abierta al cerrar el navegador. Sin decirlo, se queda como estaba. */
function store(s, keep) {
  keep ??= !sessionStorage.getItem(KEY);
  session = s;
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
  if (s) (keep ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(s));
}

function accept(j, keep) {
  store({
    a: j.access_token,
    r: j.refresh_token,
    u: j.user?.id ?? session?.u,
    e: j.user?.email ?? session?.e ?? '',
    x: Math.floor(Date.now() / 1000) + (j.expires_in ?? 3600),
  }, keep);
}

async function raw(method, path, { json, blob, token } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 40000);
  let res, body;
  try {
    res = await fetch(SUPABASE_URL + path, {
      method,
      signal: ctl.signal,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${token ?? SUPABASE_KEY}`,
        ...(json !== undefined && { 'Content-Type': 'application/json' }),
        ...(blob && { 'Content-Type': blob.type }),
      },
      body: blob ?? (json === undefined ? undefined : JSON.stringify(json)),
    });
    body = await res.arrayBuffer();
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'El servidor no responde' : 'Sin conexión con el servidor', 0);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  if (body.byteLength) {
    if (!res.ok || (res.headers.get('content-type') || '').includes('json')) {
      try {
        data = JSON.parse(new TextDecoder().decode(body));
      } catch { /* no era JSON */ }
    } else {
      data = body;
    }
  }
  if (res.ok) return data;
  if (res.status >= 500) {
    throw new ApiError(`El servidor no funciona ahora mismo (error ${res.status}). Prueba dentro de un rato.`, res.status);
  }
  const m = String(data?.msg ?? data?.message ?? data?.error_description ?? data?.error ?? '');
  throw new ApiError(MESSAGES[m] ?? (m || `Error ${res.status}`), res.status);
}

let refreshing = null;
function refresh() {
  refreshing ??= (async () => {
    const saved = readSession(); // otra pestaña puede haberla renovado ya
    if (saved?.u === session.u && saved.x > Date.now() / 1000 + 60) {
      session = saved;
      return;
    }
    try {
      accept(await raw('POST', '/auth/v1/token?grant_type=refresh_token', { json: { refresh_token: session.r } }));
    } catch (e) {
      if (e.code === 400 || e.code === 401) {
        store(null);
        onLogout();
      }
      throw e;
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function send(method, path, json, blob) {
  if (!session) throw new ApiError('No has iniciado sesión', 401);
  if (Date.now() / 1000 >= session.x - 60) await refresh();
  return raw(method, path, { json, blob, token: session.a });
}

// --- Cuentas -----------------------------------------------------------------

export const usernameAvailable = u => raw('POST', '/rest/v1/rpc/username_available', { json: { u: u.toLowerCase() } });

/** true si ya queda dentro; false si falta el código del correo. */
export async function signUp(mail, password, name, username, keep) {
  const j = await raw('POST', '/auth/v1/signup', { json: { email: mail, password, data: { name, username } } });
  if (j?.access_token) {
    accept(j, keep);
    return true;
  }
  // Si el correo ya existe, el servidor no da error: responde sin "identities".
  if (!j?.identities?.length) throw new ApiError('Ese correo ya tiene cuenta. Pulsa ENTRAR.', 409);
  return false;
}
export const signIn = async (mail, password, keep) =>
  accept(await raw('POST', '/auth/v1/token?grant_type=password', { json: { email: mail, password } }), keep);
export const verify = async (mail, token, keep) =>
  accept(await raw('POST', '/auth/v1/verify', { json: { type: 'signup', email: mail, token } }), keep);
export const resend = mail => raw('POST', '/auth/v1/resend', { json: { type: 'signup', email: mail } });

export async function signOut() {
  try {
    await send('POST', '/auth/v1/logout?scope=local'); // solo esta web: la app de Android sigue abierta
  } catch { /* sin red también se sale */ }
  store(null);
  onLogout();
}

// --- Rutas -------------------------------------------------------------------

const publicUrl = (bucket, path) => path ? `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}` : null;
export const avatarUrl = path => publicUrl('avatars', path);

function fromFeed(j) {
  const c = j.path_geojson?.coordinates ?? [];
  if (c.length < 2) return null;
  return {
    id: j.id,
    owner: j.owner,
    title: j.title || 'Ruta',
    place: j.place || '',
    car: j.car_name || '',
    origin: j.origin,
    author: j.author_name || 'Piloto',
    avatar: avatarUrl(j.author_avatar),
    date: j.started_at,
    seconds: j.duration_s ?? 0,
    meters: j.distance_m ?? 0,
    gain: j.gain_m ?? 0,
    maxIncl: Number(j.max_incl ?? 0),
    rollovers: j.rollovers ?? 0,
    isPublic: j.is_public,
    likes: j.likes ?? 0,
    comments: j.comments ?? 0,
    liked: !!j.liked,
    score: j.score ?? 0,
    track: j.track_path,
    pts: c.map((p, i) => ({ lat: p[1], lon: p[0], incl: Number(j.path_incl?.[i] ?? 0) })),
  };
}
const routes = rows => rows.map(fromFeed).filter(Boolean);

export const feed = async () => routes(await send('GET', '/rest/v1/route_feed?select=*&order=started_at.desc&limit=60'));
export const near = async (lat, lon) => routes(await send('POST', '/rest/v1/rpc/routes_near', { lat, lon, radius_km: 100 }));
export const pilotRoutes = async id =>
  routes(await send('GET', `/rest/v1/route_feed?select=*&owner=eq.${id}&order=started_at.desc&limit=100`));
export const route = async id => routes(await send('GET', `/rest/v1/route_feed?select=*&id=eq.${id}`))[0] ?? null;

/** Trazado completo (el del listado va simplificado). null si no se puede leer. */
export async function fullTrack(r) {
  if (!r.track || !('DecompressionStream' in window)) return null;
  try {
    let data = await send('GET', `/storage/v1/object/authenticated/tracks/${r.track}`);
    if (data instanceof ArrayBuffer) {
      const b = new Uint8Array(data);
      if (b[0] === 0x1f && b[1] === 0x8b) {
        data = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      }
      data = JSON.parse(new TextDecoder().decode(data));
    }
    const pts = data.pts.map(p => ({ lat: p[1], lon: p[2], incl: p[9] ?? Math.max(Math.abs(p[4]), Math.abs(p[5])) }));
    return pts.length > 1 ? pts : null;
  } catch {
    return null;
  }
}

export const loadComments = id => send('GET',
  `/rest/v1/comments?select=text,created_at,user_id,user:profiles(name,avatar_path)&route_id=eq.${id}&order=created_at`);

export async function details(id) {
  const [events, photos, comments] = await Promise.all([
    send('GET', `/rest/v1/route_events?select=type,value,point&route_id=eq.${id}`),
    send('GET', `/rest/v1/route_photos?select=storage_path,point,caption&route_id=eq.${id}&order=t_ms`),
    loadComments(id),
  ]);
  return {
    events: events.map(e => ({ type: e.type, at: parsePoint(e.point) })).filter(e => e.at),
    photos: photos.map(p => ({ caption: p.caption || '', at: parsePoint(p.point), src: publicUrl('photos', p.storage_path) })),
    comments,
  };
}

// --- Social ------------------------------------------------------------------

export const setLike = (id, on) => on
  ? send('POST', '/rest/v1/likes', { route_id: id, user_id: uid() })
  : send('DELETE', `/rest/v1/likes?route_id=eq.${id}&user_id=eq.${uid()}`);
export const comment = (id, text) => send('POST', '/rest/v1/comments', { route_id: id, user_id: uid(), text });
export const isFollowing = async id =>
  (await send('GET', `/rest/v1/follows?select=followee&follower=eq.${uid()}&followee=eq.${id}`)).length > 0;
export const setFollow = (id, on) => on
  ? send('POST', '/rest/v1/follows', { follower: uid(), followee: id })
  : send('DELETE', `/rest/v1/follows?follower=eq.${uid()}&followee=eq.${id}`);

// --- Garaje --------------------------------------------------------------------

const cars = owner => send('GET', `/rest/v1/cars?select=*&owner=eq.${owner}&order=is_main.desc,created_at`);
export const car = async id => (await send('GET', `/rest/v1/cars?select=*&id=eq.${id}&owner=eq.${uid()}`))[0] ?? null;

const removeFile = async path => {
  if (!path) return;
  try {
    await send('DELETE', `/storage/v1/object/avatars/${path}`);
  } catch { /* queda un archivo suelto, pero el coche está bien */ }
};

/**
 * Crea (old = null) o cambia un coche.
 * photo: Blob nuevo, null para quitar la foto, undefined para dejarla como está.
 */
export async function saveCar(old, fields, photo) {
  const row = { ...fields };
  if (photo) {
    row.photo_path = `${uid()}/coche_${Date.now()}.jpg`;
    await send('POST', `/storage/v1/object/avatars/${row.photo_path}`, undefined, photo);
  } else if (photo === null) {
    row.photo_path = null;
  }
  try {
    if (old) {
      await send('PATCH', `/rest/v1/cars?id=eq.${old.id}&owner=eq.${uid()}`, row);
    } else {
      const first = (await cars(uid())).length === 0;
      await send('POST', '/rest/v1/cars', { ...row, owner: uid(), is_main: first, client_id: `web-${crypto.randomUUID()}` });
    }
  } catch (e) {
    if (photo) removeFile(row.photo_path);
    throw e;
  }
  if (photo !== undefined) await removeFile(old?.photo_path);
}

export async function deleteCar(c) {
  await send('DELETE', `/rest/v1/cars?id=eq.${c.id}&owner=eq.${uid()}`);
  await removeFile(c.photo_path);
}

export async function pilot(id) {
  const [p, s, garage] = await Promise.all([
    send('GET', `/rest/v1/profile_stats?select=*&id=eq.${id}`),
    send('GET', `/rest/v1/leaderboard?select=*&id=eq.${id}`),
    cars(id),
  ]);
  return p[0] ? { ...p[0], stats: s[0] ?? null, cars: garage } : null;
}
export const searchPilots = q => send('POST', '/rest/v1/rpc/search_pilots', { q });
export const challenges = () => send('POST', '/rest/v1/rpc/challenge_board', {});
export const leaderboard = field => send('GET', `/rest/v1/leaderboard?select=*&order=${field}.desc&limit=50`);
