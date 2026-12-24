/* Strava (Retake Gym): the first `oauth` provider.
 *
 *   out  every finished workout becomes a Strava activity ("Musculação", the exercises and sets in
 *        the description), sent by the outbox like a webhook, with its retries and its log.
 *   in   runs, walks, rides and swims from Strava (a Garmin, a Coros or the Strava app itself
 *        records them, Strava keeps them) are listed for the app, which files them as cardio
 *        workouts (frontend lib/strava-import.js). The server never writes the training log.
 *
 * No loop between the two: what this sends is a WeightTraining (or, for a cardio-only session
 * logged in the app, a Workout) activity, and only the outdoor and machine sports below are read
 * back; a workout that came from Strava (`src: 'strava'`) is never sent to it.
 *
 * Each server registers its own Strava app (strava.com/settings/api) and puts its id and secret
 * in STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET; the "Authorization Callback Domain" there is the
 * host of ORIGIN. Tokens are sealed in the connection like a webhook URL (store.js), refreshed
 * when they are about to expire (Strava gives six hours), and revoked on Disconnect.
 *
 * Reference: https://developers.strava.com/docs/reference/ and docs/INTEGRATIONS.md. */
import { libraryName, LIB_BY_ID } from '../../coach/core/library.js';
import { NAMES_PT } from '../../coach/core/names-pt.js';

export const AUTHORIZE_URL = 'https://www.strava.com/oauth/authorize';
export const TOKEN_URL = 'https://www.strava.com/oauth/token';
export const DEAUTHORIZE_URL = 'https://www.strava.com/oauth/deauthorize';
export const API = 'https://www.strava.com/api/v3';
export const SCOPE = 'read,activity:read_all,activity:write';
export const TIMEOUT_MS = 15_000;
export const DESC_MAX = 2000;
export const PULL_PAGE = 50;
export const PULL_PAGES = 4;

// What Strava calls the sports that are read back, and what the app files them as: a catalogue
// cardio exercise (run 0685, run on treadmill 2197, walking 2258, walking on treadmill 2259,
// riding outdoor bicycle 5214, swimming crawl 6944, rowing machine 1161, elliptical 2141,
// stepmill 2311). Anything else (yoga, a WeightTraining sent from here) stays on Strava.
export const SPORTS = {
  Run: { ex: '0685', indoor: '2197', label: 'Corrida' },
  TrailRun: { ex: '0685', label: 'Corrida na trilha' },
  VirtualRun: { ex: '2197', label: 'Corrida na esteira' },
  Walk: { ex: '2258', indoor: '2259', label: 'Caminhada' },
  Hike: { ex: '2258', label: 'Trilha' },
  Ride: { ex: '5214', label: 'Pedalada' },
  MountainBikeRide: { ex: '5214', label: 'Mountain bike' },
  GravelRide: { ex: '5214', label: 'Pedalada gravel' },
  EBikeRide: { ex: '5214', label: 'Pedalada elétrica' },
  VirtualRide: { ex: '5214', label: 'Bike indoor' },
  Swim: { ex: '6944', label: 'Natação' },
  Rowing: { ex: '1161', label: 'Remo' },
  Elliptical: { ex: '2141', label: 'Elíptico' },
  StairStepper: { ex: '2311', label: 'Escada' },
};

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)) : []);
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/* ---------- the activity a workout becomes ---------- */

const isWarmup = s => (s?.phase != null && s.phase !== '' ? s.phase === 'warmup' : s?.warmup === true);
const isDone = s => (s?.sides ? s.sides.L?.done === true || s.sides.R?.done === true : s?.done === true);
const fmt = n => (Math.round(n * 10) / 10).toLocaleString('pt-BR');

export function exerciseNamePt(id, doc) {
  const own = list(doc?.customEx).find(c => String(c.id) === String(id));
  const n = clean(own?.n || own?.name, 80) || NAMES_PT[String(id)] || libraryName(String(id)) || String(id);
  return n.charAt(0).toUpperCase() + n.slice(1);
}

const isCardioEntry = (e, doc) => {
  if (e?.target?.mode === 'cardio') return true;
  if (list(e?.sets).some(s => num(s.min) != null || num(s.speed) != null)) return true;
  const own = list(doc?.customEx).find(c => String(c.id) === String(e?.id));
  return (own?.bp || LIB_BY_ID.get(String(e?.id))?.bp) === 'cardio';
};

/** One set as a short text: "10 × 60 kg", "45 s", "20 min a 8 km/h". */
function setText(s, unit) {
  if (s?.sides?.L && s?.sides?.R) return `E ${setText(s.sides.L, unit)} / D ${setText(s.sides.R, unit)}`;
  if (num(s.min) != null) return `${fmt(s.min)} min` + (num(s.speed) ? ` a ${fmt(s.speed)} km/h` : '');
  if (num(s.sec) != null && num(s.r) == null) return `${fmt(s.sec)} s` + (num(s.w) ? ` · ${fmt(s.w)} ${unit}` : '');
  const r = num(s.r);
  if (r == null) return '';
  return num(s.w) ? `${r} × ${fmt(s.w)} ${unit}` : `${r} reps`;
}

/** "3 × (10 × 60 kg), 8 × 65 kg": equal sets in a row counted once. */
function setsLine(sets, unit) {
  const parts = [];
  for (const s of sets) {
    const txt = setText(s, unit);
    if (!txt) continue;
    const last = parts[parts.length - 1];
    if (last && last.txt === txt) last.n++;
    else parts.push({ txt, n: 1 });
  }
  return parts.map(p => (p.n > 1 ? `${p.n} × (${p.txt})` : p.txt)).join(', ');
}

/** The local wall-clock time in `tz`, "YYYY-MM-DDTHH:MM:SS", which is what start_date_local wants. */
export function localTime(ms, tz) {
  const parts = (zone) => new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).reduce((o, p) => (o[p.type] = p.value, o), {});
  let p;
  try { p = parts(tz || 'UTC'); } catch { p = parts('UTC'); }
  const hour = p.hour === '24' ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day}T${hour}:${p.minute}:${p.second}`;
}

/** What POST /activities gets for a finished workout, or null when there is nothing to send. */
export function activityFor(w, doc, { tz } = {}) {
  if (!w || w.src === 'strava') return null;
  const unit = doc?.unit === 'lb' ? 'lb' : 'kg';
  const entries = list(w.entries).map(e => ({ e, sets: list(e.sets).filter(isDone) })).filter(x => x.sets.length);
  if (!entries.length) return null;
  const start = num(w.start) || (typeof w.d === 'string' ? Date.parse(w.d.slice(0, 10) + 'T12:00:00Z') : null);
  if (!start) return null;
  const end = num(w.end);
  const elapsed = Math.max(60, Math.min(24 * 3600, end && end > start ? Math.round((end - start) / 1000) : 3600));
  const cardioOnly = entries.every(x => isCardioEntry(x.e, doc));

  let sets = 0, volume = 0, km = 0;
  const lines = [];
  for (const { e, sets: done } of entries.slice(0, 40)) {
    const work = done.filter(s => !isWarmup(s));
    for (const s of work) {
      sets++;
      const halves = s.sides ? [s.sides.L || {}, s.sides.R || {}] : [s];
      for (const h of halves) volume += (num(h.w) || 0) * (num(h.r) || 0);
      if (num(s.min) && num(s.speed)) km += s.speed * s.min / 60;
    }
    const line = setsLine(work.length ? work : done, unit);
    lines.push(`• ${exerciseNamePt(e.id, doc)}${line ? ': ' + line : ''}`);
  }
  const totals = [`${entries.length} exercício${entries.length === 1 ? '' : 's'}`, `${sets} série${sets === 1 ? '' : 's'}`];
  if (volume > 0) totals.push(`${fmt(Math.round(volume))} ${unit} de volume`);
  const prs = Array.isArray(w.prs) ? w.prs.length : 0;
  if (prs) totals.push(`${prs} recorde${prs === 1 ? '' : 's'} 🏆`);
  const note = clean(w.note, 400);
  let description = [...lines, '', totals.join(' · '), ...(note ? ['', note] : []), '', 'Registrado no Retake Gym'].join('\n');
  if (description.length > DESC_MAX) description = description.slice(0, DESC_MAX - 1) + '…';

  const named = clean(w.name, 80);
  const name = named && named !== 'Workout' ? named : cardioOnly ? 'Cardio' : 'Musculação';
  return {
    name,
    sport_type: cardioOnly ? 'Workout' : 'WeightTraining',
    start_date_local: localTime(start, tz),
    elapsed_time: elapsed,
    description,
    ...(km > 0 ? { distance: Math.round(km * 1000) } : {}),
    trainer: 1,
  };
}

/* ---------- what is read back ---------- */

/** A Strava activity summary as the app gets it, or null for a sport not read back. */
export function activityOut(a) {
  const sport = String(a?.sport_type || a?.type || '');
  const known = SPORTS[sport];
  if (!known || a?.id == null) return null;
  const start = Date.parse(a.start_date);
  if (!Number.isFinite(start)) return null;
  const moving = num(a.moving_time) || num(a.elapsed_time) || 0;
  if (moving < 60) return null;
  return {
    id: String(a.id).slice(0, 30),
    name: clean(a.name, 80) || known.label,
    sport,
    label: known.label,
    exercise: a.trainer && known.indoor ? known.indoor : known.ex,
    start,
    day: typeof a.start_date_local === 'string' ? a.start_date_local.slice(0, 10) : null,
    elapsedSec: num(a.elapsed_time) || moving,
    movingSec: moving,
    distanceM: Math.round(num(a.distance) || 0),
    elevationM: num(a.total_elevation_gain) != null ? Math.round(a.total_elevation_gain) : null,
    avgHr: num(a.average_heartrate) != null ? Math.round(a.average_heartrate) : null,
    maxHr: num(a.max_heartrate) != null ? Math.round(a.max_heartrate) : null,
    kcal: num(a.calories) != null ? Math.round(a.calories) : null,
    indoor: a.trainer === true,
    device: clean(a.device_name, 60) || null,
    // The route, as Strava's summary polyline (Google's encoded-polyline format, a few hundred
    // points); the app decodes and draws it (frontend lib/runs.js). Only its own alphabet passes.
    polyline: polylineOf(a.map),
  };
}

/** The activity's summary polyline when it is one (printable ASCII 63..126, bounded), else null. */
export function polylineOf(map) {
  const p = map && typeof map.summary_polyline === 'string' ? map.summary_polyline : '';
  return p && p.length <= 20000 && /^[\x3f-\x7e]+$/.test(p) ? p : null;
}

/* ---------- talking to Strava ---------- */

const retryAfter = h => {
  const v = Number(h);
  return Number.isFinite(v) && v > 0 ? v * 1000 : 15 * 60_000;
};

export function stravaProvider({ env = process.env, fetchImpl = null, now = Date.now } = {}) {
  const doFetch = fetchImpl || ((url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS) }));
  const clientId = () => String(env.STRAVA_CLIENT_ID || '').trim();
  const clientSecret = () => String(env.STRAVA_CLIENT_SECRET || '').trim();

  async function call(url, { method = 'GET', form, token } = {}) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    let body;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    const started = now();
    let r, data = null;
    try { r = await doFetch(url, { method, headers, body }); }
    catch (e) {
      const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      return { ok: false, net: true, retry: true, code: timeout ? 'timeout' : 'network', msg: timeout ? 'O Strava não respondeu a tempo.' : 'Não foi possível falar com o Strava.', ms: now() - started };
    }
    try { data = await r.json(); } catch { data = null; }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, data, headers: r.headers, ms: now() - started };
  }

  /** { access, refresh, expiresAt } from a token answer. */
  const tokensOf = d => ({ access: String(d.access_token || ''), refresh: String(d.refresh_token || ''), expiresAt: (Number(d.expires_at) || 0) * 1000 });

  /** A valid access token, refreshed (and kept) when it is about to expire. */
  async function accessToken(reveal, keep, force = false) {
    let t;
    try { t = JSON.parse(reveal('tokens') || 'null'); } catch { t = null; }
    if (!t?.refresh) return { error: { ok: false, retry: false, gone: true, code: 'sealed', msg: 'A conexão com o Strava se perdeu. Conecte de novo.' } };
    if (!force && t.access && t.expiresAt - 5 * 60_000 > now()) return { token: t.access };
    const r = await call(TOKEN_URL, { method: 'POST', form: { client_id: clientId(), client_secret: clientSecret(), grant_type: 'refresh_token', refresh_token: t.refresh } });
    if (r.net) return { error: r };
    if (r.status === 400 || r.status === 401) return { error: { ok: false, retry: false, gone: true, status: r.status, code: 'revoked', msg: 'O Strava não aceita mais o acesso (foi revogado?). Conecte de novo.', ms: r.ms } };
    if (!r.ok || !r.data?.access_token) return { error: { ok: false, retry: true, status: r.status, code: 'busy', msg: `O Strava respondeu ${r.status} ao renovar o acesso.`, ms: r.ms } };
    const next = tokensOf(r.data);
    keep('tokens', JSON.stringify(next));
    return { token: next.access };
  }

  /** An authenticated call that refreshes once on a 401. */
  async function authed(url, opts, reveal, keep) {
    let a = await accessToken(reveal, keep);
    if (a.error) return a.error;
    let r = await call(url, { ...opts, token: a.token });
    if (r.status === 401) {
      a = await accessToken(reveal, keep, true);
      if (a.error) return a.error;
      r = await call(url, { ...opts, token: a.token });
    }
    return r;
  }

  return {
    id: 'strava',
    kind: 'oauth',
    category: 'training',
    events: ['workout.finished'],
    env: ['STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET'],
    configured: e => !!(String(e.STRAVA_CLIENT_ID || '').trim() && String(e.STRAVA_CLIENT_SECRET || '').trim()),
    max: 1,
    // Strava's default app limits: 200 requests every 15 minutes, 100 of them reads. Uploads go
    // at most 6 a minute for the whole server and 2 a minute per connection.
    rate: { capacity: 30, refillMs: 10_000 },
    connRate: { capacity: 5, refillMs: 30_000 },

    authorizeUrl({ state, redirectUri }) {
      const q = new URLSearchParams({ client_id: clientId(), redirect_uri: redirectUri, response_type: 'code', approval_prompt: 'auto', scope: SCOPE, state });
      return `${AUTHORIZE_URL}?${q}`;
    },

    /** The code Strava sent back, traded for tokens: what the hub stores. */
    async exchange({ code, scope }, { tz } = {}) {
      const granted = String(scope || '').split(',');
      if (!granted.includes('activity:write')) throw Object.assign(new Error('Sem permissão para publicar atividades: marque a opção no Strava.'), { status: 400, code: 'scope' });
      const r = await call(TOKEN_URL, { method: 'POST', form: { client_id: clientId(), client_secret: clientSecret(), code: String(code || '').slice(0, 200), grant_type: 'authorization_code' } });
      if (!r.ok || !r.data?.access_token) throw Object.assign(new Error(r.net ? r.msg : `O Strava recusou a conexão (${r.status}).`), { status: 502, code: 'exchange' });
      const ath = r.data.athlete || {};
      const label = clean([ath.firstname, ath.lastname].filter(Boolean).join(' '), 60) || 'Strava';
      return {
        label,
        // Publishing is off at first: the watch already sends its runs, and Hevy (when connected)
        // already posts the gym sessions with every set. Switched on in the app if wanted.
        events: [],
        info: { athlete: String(ath.id ?? ''), tz: clean(tz, 60) || 'UTC', read: granted.includes('activity:read_all') || granted.includes('activity:read') ? '1' : '0' },
        secrets: { tokens: JSON.stringify(tokensOf(r.data)) },
      };
    },

    update(input) {
      const patch = {};
      if (input?.publish != null) patch.events = input.publish === true ? ['workout.finished'] : [];
      if (input?.paused != null) patch.paused = input.paused === true;
      return patch;
    },

    /** Whether a queued event is one for Strava at all: not a workout that came from it. */
    accepts(ev) { return ev.type === 'workout.finished' && ev.data?.src !== 'strava'; },

    /** The job's payload, built when it is queued (the doc is at hand then, not later). */
    payload(ev, doc, conn) {
      const activity = activityFor(ev.data, doc, { tz: conn?.info?.tz });
      return activity ? { workout: String(ev.data.id).slice(0, 80), activity } : null;
    },

    async deliver(job, reveal, keep) {
      const activity = job.payload?.activity;
      if (!activity) return { ok: true, msg: 'Nada para enviar.' };
      if (job.ev === 'test') return { ok: true, msg: 'Teste: nada foi publicado.' };
      const r = await authed(`${API}/activities`, { method: 'POST', form: activity }, reveal, keep);
      if (r.net || r.gone || r.code === 'revoked' || r.code === 'sealed') return r;
      if (r.ok) return { ok: true, status: r.status, ms: r.ms };
      if (r.status === 429) return { ok: false, retry: true, status: 429, code: 'busy', msg: 'Limite de envios do Strava, tentando de novo mais tarde.', retryAfterMs: retryAfter(r.headers?.get?.('retry-after')), ms: r.ms };
      if (r.status >= 500) return { ok: false, retry: true, status: r.status, code: 'busy', msg: `O Strava respondeu ${r.status}.`, ms: r.ms };
      if (r.status === 401 || r.status === 403) return { ok: false, retry: false, gone: true, status: r.status, code: 'revoked', msg: 'O Strava não aceita mais o acesso. Conecte de novo.', ms: r.ms };
      const why = list(r.data?.errors).map(e => [e.field, e.code].filter(Boolean).join(' ')).join(', ');
      return { ok: false, retry: false, status: r.status, code: 'refused', msg: `O Strava recusou a atividade (${r.status}${why ? ': ' + why.slice(0, 80) : ''}).`, ms: r.ms };
    },

    /** Activities since `afterSec` (Unix seconds), the sports read back only, oldest first. */
    async pull({ afterSec }, reveal, keep) {
      const out = [];
      for (let page = 1; page <= PULL_PAGES; page++) {
        const q = new URLSearchParams({ after: String(Math.max(0, Math.floor(afterSec || 0))), per_page: String(PULL_PAGE), page: String(page) });
        const r = await authed(`${API}/athlete/activities?${q}`, {}, reveal, keep);
        if (!r.ok) return { error: r };
        const batch = Array.isArray(r.data) ? r.data : [];
        for (const a of batch) { const o = activityOut(a); if (o) out.push(o); }
        if (batch.length < PULL_PAGE) break;
      }
      return { activities: out.sort((a, b) => a.start - b.start) };
    },

    /** Disconnect: tell Strava to forget the app too. Best effort. */
    async revoke(reveal) {
      let t;
      try { t = JSON.parse(reveal('tokens') || 'null'); } catch { t = null; }
      if (!t?.access) return;
      await call(DEAUTHORIZE_URL, { method: 'POST', form: { access_token: t.access } }).catch(() => {});
    },
  };
}
