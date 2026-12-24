/* Hevy (Retake Gym): every finished workout is posted to the person's Hevy account, sets and all,
 * through Hevy's public API (https://api.hevyapp.com/docs/). Hevy then does what it already does
 * with its own workouts, Strava included, so a session logged here shows up there with every set.
 *
 * The API needs Hevy Pro: the key is made at hevy.com/settings?developer and pasted once. It is
 * checked against Hevy before anything is stored, then sealed in the connection (store.js).
 *
 * Hevy files a set under one of its exercise templates. A catalogue exercise Hevy also has goes
 * under Hevy's own (hevy-templates.js, the import table read the other way); any other one gets a
 * custom template in the person's Hevy, named as in the app, made once and remembered in the
 * connection (the sealed `templates` map). If Hevy will not make one, the exercise is listed in
 * the workout's description instead, so nothing logged is silently lost.
 *
 * A workout that came from Strava (src: 'strava', a run the watch recorded) is never sent: Hevy
 * would post it back to Strava as a duplicate. */
import { LIB_BY_ID } from '../../coach/core/library.js';
import { HEVY_TEMPLATE_OF } from './hevy-templates.js';
import { exerciseNamePt } from './strava.js';

export const API = 'https://api.hevyapp.com/v1';
export const TIMEOUT_MS = 15_000;
export const TEMPLATES_MAX = 60;   // remembered custom templates (the sealed map stays under 4 KB)

const LB_TO_KG = 0.45359237;
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)) : []);
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const isWarmup = s => (s?.phase != null && s.phase !== '' ? s.phase === 'warmup' : s?.warmup === true);
const isDone = s => (s?.sides ? s.sides.L?.done === true || s.sides.R?.done === true : s?.done === true);

/* ---------- the catalogue in Hevy's words ---------- */

const EQUIPMENT = [
  [/barbell|ez|trap bar|smith/, 'barbell'], [/dumbbell/, 'dumbbell'], [/kettlebell/, 'kettlebell'],
  [/cable|lever|machine|sled|assisted/, 'machine'], [/band/, 'resistance_band'], [/suspension|trx/, 'suspension'],
  [/body ?weight|none/, 'none'],
];
const MUSCLE = [
  [/abs|abdominal|core|oblique|waist/, 'abdominals'], [/delt|shoulder/, 'shoulders'], [/bicep/, 'biceps'], [/tricep/, 'triceps'],
  [/forearm|wrist|grip/, 'forearms'], [/quad/, 'quadriceps'], [/hamstring/, 'hamstrings'], [/calf|calves/, 'calves'],
  [/glute/, 'glutes'], [/abductor/, 'abductors'], [/adductor/, 'adductors'], [/lat/, 'lats'], [/trap/, 'traps'],
  [/upper back|rhomboid/, 'upper_back'], [/lower back|spine|erector/, 'lower_back'], [/pec|chest/, 'chest'],
  [/cardio/, 'cardio'], [/neck/, 'neck'],
];
const BODY_PART = { chest: 'chest', back: 'upper_back', shoulders: 'shoulders', 'upper arms': 'biceps', 'lower arms': 'forearms', 'upper legs': 'quadriceps', 'lower legs': 'calves', waist: 'abdominals', cardio: 'cardio', neck: 'neck' };
const pick = (table, text, fallback) => (table.find(([re]) => re.test(String(text || '').toLowerCase())) || [null, fallback])[1];

function exerciseInfo(id, doc) {
  const own = list(doc?.customEx).find(c => String(c.id) === String(id));
  const lib = LIB_BY_ID.get(String(id));
  const bp = own?.bp || lib?.bp || '';
  return { eq: own?.eq || lib?.eq || '', tg: own?.tg || lib?.tg || '', bp, custom: !!own };
}

/** What kind of exercise Hevy needs a custom template to be, read off how it was logged. */
function templateFor(id, sets, doc) {
  const info = exerciseInfo(id, doc);
  const cardio = info.bp === 'cardio' || sets.some(s => num(s.min) != null);
  const timed = sets.some(s => num(s.sec) != null && num(s.r) == null);
  const loaded = sets.some(s => num(s.w) > 0 || num(s.sides?.L?.w) > 0);
  const equipment = pick(EQUIPMENT, info.eq, 'other');
  return {
    title: exerciseNamePt(id, doc).slice(0, 80),
    exercise_type: cardio ? 'distance_duration' : timed ? (loaded ? 'weight_duration' : 'duration') : loaded ? (equipment === 'none' ? 'bodyweight_reps' : 'weight_reps') : 'reps_only',
    equipment_category: equipment,
    muscle_group: pick(MUSCLE, info.tg, BODY_PART[info.bp] || 'other'),
    other_muscles: [],
  };
}

/** One set in Hevy's shape. Weights are kg on Hevy's side whatever the profile shows. */
function setOut(s, unit) {
  const kg = w => (num(w) != null && w > 0 ? Math.round((unit === 'lb' ? w * LB_TO_KG : w) * 100) / 100 : null);
  let w = s.w, r = s.r;
  if (s?.sides?.L && s?.sides?.R) {
    w = Math.max(num(s.sides.L.w) || 0, num(s.sides.R.w) || 0);
    r = (num(s.sides.L.r) || 0) + (num(s.sides.R.r) || 0);
  }
  const o = { type: isWarmup(s) ? 'warmup' : s.failure === true ? 'failure' : 'normal' };
  if (kg(w) != null) o.weight_kg = kg(w);
  if (num(r) != null) o.reps = Math.round(r);
  if (num(s.min) != null) {
    o.duration_seconds = Math.round(s.min * 60);
    if (num(s.speed)) o.distance_meters = Math.round(s.speed * s.min / 60 * 1000);
  } else if (num(s.sec) != null) o.duration_seconds = Math.round(s.sec);
  if (num(s.rpe) != null && s.rpe >= 6 && s.rpe <= 10) o.rpe = Math.round(s.rpe * 2) / 2;
  return o;
}

/** The job a finished workout becomes: Hevy's workout, minus the template ids still to be found. */
export function hevyWorkoutFor(w, doc) {
  if (!w || w.src === 'strava') return null;
  const unit = doc?.unit === 'lb' ? 'lb' : 'kg';
  const start = num(w.start) || (typeof w.d === 'string' ? Date.parse(w.d.slice(0, 10) + 'T12:00:00Z') : null);
  if (!start) return null;
  const end = num(w.end) && w.end > start ? w.end : start + 3600_000;
  const exercises = [];
  const supersets = new Map();
  for (const e of list(w.entries).slice(0, 40)) {
    const sets = list(e.sets).filter(isDone).slice(0, 50);
    if (!sets.length) continue;
    const id = String(e.id).slice(0, 40);
    if (e.sg != null && !supersets.has(e.sg)) supersets.set(e.sg, supersets.size);
    exercises.push({
      id,
      template: HEVY_TEMPLATE_OF[id] || null,
      ...(HEVY_TEMPLATE_OF[id] ? {} : { custom: templateFor(id, sets, doc) }),
      superset_id: e.sg != null ? supersets.get(e.sg) : null,
      notes: clean(e.note, 300),
      sets: sets.map(s => setOut(s, unit)),
    });
  }
  if (!exercises.length) return null;
  const named = clean(w.name, 80);
  return {
    workout: String(w.id).slice(0, 80),
    title: named && named !== 'Workout' ? named : 'Treino',
    description: [clean(w.note, 500), 'Registrado no Retake Gym'].filter(Boolean).join('\n\n'),
    start_time: new Date(start).toISOString(),
    end_time: new Date(end).toISOString(),
    exercises,
  };
}

/* ---------- talking to Hevy ---------- */

export function hevyProvider({ fetchImpl = null, now = Date.now } = {}) {
  const doFetch = fetchImpl || ((url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS) }));

  async function call(key, path, { method = 'GET', body } = {}) {
    const started = now();
    let r, data = null;
    try {
      r = await doFetch(API + path, { method, headers: { 'api-key': key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      return { ok: false, net: true, retry: true, code: timeout ? 'timeout' : 'network', msg: timeout ? 'O Hevy não respondeu a tempo.' : 'Não foi possível falar com o Hevy.', ms: now() - started };
    }
    try { data = await r.json(); } catch { data = null; }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, data, ms: now() - started };
  }

  const judge = (r, what) => {
    if (r.net) return r;
    if (r.ok) return { ok: true, status: r.status, ms: r.ms };
    if (r.status === 401 || r.status === 403) return { ok: false, retry: false, gone: true, status: r.status, code: 'key', msg: 'O Hevy não aceita mais a chave (o Pro acabou ou a chave mudou). Conecte de novo.', ms: r.ms };
    if (r.status === 429 || r.status >= 500) return { ok: false, retry: true, status: r.status, code: 'busy', msg: `O Hevy respondeu ${r.status}.`, ms: r.ms };
    const why = clean(r.data?.error || r.data?.message || '', 100);
    return { ok: false, retry: false, status: r.status, code: 'refused', msg: `O Hevy recusou ${what} (${r.status}${why ? ': ' + why : ''}).`, ms: r.ms };
  };

  return {
    id: 'hevy',
    kind: 'apikey',
    category: 'training',
    events: ['workout.finished'],
    env: [],
    configured: () => true,
    max: 1,
    rate: { capacity: 60, refillMs: 2000 },
    connRate: { capacity: 10, refillMs: 6000 },

    /** The key works (Hevy answers with it) before anything is stored. */
    async verify(input) {
      const key = clean(input?.apiKey, 200);
      if (!/^[A-Za-z0-9-]{20,100}$/.test(key)) throw Object.assign(new Error('Cole a chave da API do Hevy (hevy.com/settings?developer).'), { status: 400, code: 'key' });
      const r = await call(key, '/workouts/count');
      if (r.status === 401 || r.status === 403) throw Object.assign(new Error('O Hevy recusou a chave. Ela precisa do Hevy Pro.'), { status: 400, code: 'key' });
      if (!r.ok) throw Object.assign(new Error(r.net ? r.msg : `O Hevy respondeu ${r.status}. Tente de novo.`), { status: 502, code: 'upstream' });
    },
    connect(input) {
      const key = clean(input?.apiKey, 200);
      return { label: 'Hevy', events: ['workout.finished'], info: { key: '…' + key.slice(-4) }, secrets: { key, templates: '{}' } };
    },
    update(input) {
      const patch = {};
      if (input?.paused != null) patch.paused = input.paused === true;
      return patch;
    },

    accepts(ev) { return ev.type === 'workout.finished' && ev.data?.src !== 'strava'; },
    payload(ev, doc) { const w = hevyWorkoutFor(ev.data, doc); return w ? { hevy: w } : null; },

    async deliver(job, reveal, keep) {
      const w = job.payload?.hevy;
      if (job.ev === 'test') {
        const key = reveal('key');
        if (!key) return { ok: false, retry: false, gone: true, code: 'sealed', msg: 'A chave não pode mais ser lida. Conecte de novo.' };
        return judge(await call(key, '/workouts/count'), 'a chave');
      }
      if (!w) return { ok: true, msg: 'Nada para enviar.' };
      const key = reveal('key');
      if (!key) return { ok: false, retry: false, gone: true, code: 'sealed', msg: 'A chave não pode mais ser lida. Conecte de novo.' };
      let known;
      try { known = JSON.parse(reveal('templates') || '{}') || {}; } catch { known = {}; }
      const left = [];
      const exercises = [];
      for (const e of w.exercises) {
        let tpl = e.template || known[e.id];
        if (!tpl && e.custom) {
          const r = await call(key, '/exercise_templates', { method: 'POST', body: { exercise: e.custom } });
          if (r.net || r.status === 429 || r.status >= 500) return judge(r, 'o exercício');
          if (r.status === 401 || r.status === 403) return judge(r, 'o exercício');
          tpl = r.ok ? String(r.data?.id ?? r.data?.exercise_template?.id ?? r.data?.exercise_template_id ?? '') || null : null;
          if (tpl) {
            known = Object.fromEntries([...Object.entries(known), [e.id, tpl]].slice(-TEMPLATES_MAX));
            keep('templates', JSON.stringify(known));
          }
        }
        if (!tpl) { left.push(e); continue; }
        exercises.push({ exercise_template_id: tpl, superset_id: e.superset_id, notes: e.notes || null, sets: e.sets });
      }
      const extra = left.map(e => `• ${e.custom?.title || e.id}: ${e.sets.filter(s => s.type !== 'warmup').map(s => [s.reps, s.weight_kg != null ? s.weight_kg + ' kg' : null, s.duration_seconds ? s.duration_seconds + ' s' : null].filter(Boolean).join(' × ')).join(', ')}`);
      if (!exercises.length) return { ok: false, retry: false, code: 'refused', msg: 'Nenhum exercício deste treino existe no Hevy.' };
      const description = [w.description, ...(extra.length ? ['Também feito:', ...extra] : [])].filter(Boolean).join('\n').slice(0, 2000);
      const r = await call(key, '/workouts', { method: 'POST', body: { workout: { title: w.title, description, start_time: w.start_time, end_time: w.end_time, is_private: false, exercises } } });
      return judge(r, 'o treino');
    },
  };
}
