// Retake Gym: the running page (views/Run.jsx). Runs and walks are ordinary workouts in the log,
// one cardio entry each (minutes and km/h, like a treadmill set), so the history, the streak,
// the calendar and the Strava import all see them the same way. This file decides everything
// about them that is not the screen: what a GPS fix adds to the distance, how a run becomes a
// workout, which workouts count as runs (the ones recorded here, typed in by hand, logged as a
// cardio exercise in a session or brought in from Strava, lib/strava-import.js) and the weekly
// sums. Pure, tested beside it.
//
// A run recorded or typed here carries `run: { kind, km, sec, route? }` on the workout: the exact
// distance and moving time (the set's km/h is rounded to a tenth, too coarse to give the distance
// back), and for a GPS run a thinned route of at most ROUTE_MAX points to draw.
import { buildCompletedWorkout } from './finish-workout.js'
import { insertChronological } from './backfill.js'
import { stampWorkout } from './sync-merge.js'
import { isoOf, startOfWeek, MONDAY } from './format.js'

// The catalogue's cardio exercises a run or a walk is filed as (the same ids the Strava import
// uses, api/integrations/providers/strava.js).
export const KINDS = {
  run: { ex: '0685', label: 'Run' },
  walk: { ex: '2258', label: 'Walk' },
  treadmill: { ex: '2197', label: 'Treadmill run' },
  treadmillWalk: { ex: '2259', label: 'Treadmill walk' },
}
const KIND_OF_EX = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [v.ex, k]))
export const kindOfExercise = id => KIND_OF_EX[String(id)] || null
export const isWalk = kind => kind === 'walk' || kind === 'treadmillWalk'
export const isOutdoor = kind => kind === 'run' || kind === 'walk'

/* ---------------- GPS ---------------- */

// A fix less sure of itself than this is ignored: indoors and at the first seconds the phone
// reports 50 to 1000 m, and summing those draws a run that zigzags across the block.
export const MAX_ACCURACY_M = 30
// Faster than this between two fixes is a jump of the fix, not the runner (43 km/h).
export const MAX_SPEED_MS = 12
// Standing still the fix wanders a few metres; a step smaller than this is not added yet (it is
// kept as the anchor, so slow walking still adds up once it passes it).
export const MIN_STEP_M = 4
export const ROUTE_MAX = 300

const R_EARTH = 6371008.8
const rad = x => x * Math.PI / 180
/** Metres between two { lat, lng } points (haversine). */
export function distanceM(a, b) {
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** A track before the first fix. `seg` counts the stretches between pauses. */
export const newTrack = () => ({ m: 0, pts: [], anchor: null, seg: 0 })

/**
 * The track after one fix ({ lat, lng, accuracy, t }), a new object; the old one is left alone.
 * `paused` fixes are not counted, and the first fix after a pause starts a new stretch, so the
 * distance never jumps across the gap (the bus home after a stop does not count).
 */
export function addFix(track, fix, { paused = false } = {}) {
  const tr = track || newTrack()
  if (paused) return tr.anchor ? { ...tr, anchor: null, seg: tr.seg + 1 } : tr
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) || !Number.isFinite(fix.t)) return tr
  if (Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) return tr
  if (Number.isFinite(fix.accuracy) && fix.accuracy > MAX_ACCURACY_M) return tr
  const p = { lat: fix.lat, lng: fix.lng, t: fix.t, s: tr.seg }
  if (!tr.anchor) return { ...tr, anchor: p, pts: [...tr.pts, p] }
  const d = distanceM(tr.anchor, p)
  const dt = (p.t - tr.anchor.t) / 1000
  if (dt <= 0) return tr
  if (d / dt > MAX_SPEED_MS) return tr
  if (d < Math.max(MIN_STEP_M, (fix.accuracy || 0) / 3)) return tr
  return { ...tr, m: tr.m + d, anchor: p, pts: [...tr.pts, p] }
}

/** At most `max` points, evenly picked, the first and the last kept; rounded to ~1 m. */
export function thinRoute(pts, max = ROUTE_MAX) {
  const list = Array.isArray(pts) ? pts.filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng)) : []
  const pick = list.length <= max ? list : Array.from({ length: max }, (_, i) => list[Math.round(i * (list.length - 1) / (max - 1))])
  const r5 = x => Math.round(x * 1e5) / 1e5
  return pick.map(p => [r5(p.lat), r5(p.lng), p.s || 0])
}

/**
 * Google's encoded polyline (what Strava sends as map.summary_polyline) as { lat, lng } points.
 * Stops at the first character outside the format, so a damaged string gives what came before.
 */
export function decodePolyline(str) {
  const s = typeof str === 'string' ? str : ''
  const out = []
  let i = 0, lat = 0, lng = 0
  const next = () => {
    let shift = 0, result = 0, b
    do {
      if (i >= s.length) return null
      b = s.charCodeAt(i++) - 63
      if (b < 0 || b > 63) return null
      result |= (b & 0x1f) << shift
      shift += 5
    } while (b >= 0x20 && shift < 35)
    return result & 1 ? ~(result >> 1) : result >> 1
  }
  while (i < s.length) {
    const dLat = next()
    const dLng = next()
    if (dLat == null || dLng == null) break
    lat += dLat
    lng += dLng
    const p = { lat: lat / 1e5, lng: lng / 1e5 }
    if (Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) break
    out.push(p)
  }
  return out
}

/* ---------------- the clock ---------------- */

/**
 * The live run's moving time in seconds: `live` is { start, pausedAt, pausedMs } (ms). A pause
 * stops the clock until resumed.
 */
export function movingSec(live, now = Date.now()) {
  if (!live || !Number.isFinite(live.start)) return 0
  const end = Number.isFinite(live.pausedAt) ? live.pausedAt : now
  return Math.max(0, Math.floor((end - live.start - (Number(live.pausedMs) || 0)) / 1000))
}

/** Seconds per km, or null without a distance worth dividing by (under 50 m). */
export const paceSec = (km, sec) => (km >= 0.05 && sec > 0 ? Math.round(sec / km) : null)

/** "5:07" (seconds per km as minutes:seconds), or "--:--". */
export function fmtPace(sec) {
  if (!Number.isFinite(sec) || sec <= 0 || sec >= 60 * 60) return '--:--'
  const s = Math.round(sec)
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}

/** "32:10" under an hour, "1:02:03" from one. */
export function fmtClock(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60
  const two = n => String(n).padStart(2, '0')
  return h ? h + ':' + two(m) + ':' + two(x) : m + ':' + two(x)
}

/**
 * Seconds from what was typed: "32" (minutes), "32:10", "1:02:03", "32.5" or "32,5" (minutes).
 * Null when it does not read as a time.
 */
export function parseClock(text) {
  const s = String(text ?? '').trim()
  if (!s) return null
  if (/^\d+([.,]\d+)?$/.test(s)) {
    const min = Number(s.replace(',', '.'))
    return min > 0 ? Math.round(min * 60) : null
  }
  const m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/)
  if (!m) return null
  const [a, b, c] = [m[1], m[2], m[3]].map(x => (x == null ? null : Number(x)))
  if (b > 59 || (c != null && c > 59)) return null
  const sec = c == null ? a * 60 + b : a * 3600 + b * 60 + c
  return sec > 0 ? sec : null
}

/** A distance typed as "5", "5.2" or "5,2" (km). Null when it does not read as one. */
export function parseKm(text) {
  const s = String(text ?? '').trim().replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const km = Number(s)
  return km > 0 && km < 1000 ? km : null
}

/* ---------------- runs as workouts ---------------- */

export const RUN_PREFIX = 'run-'

/**
 * The workout a run becomes: { kind, km, sec, start (ms), d? (ISO day, else start's), route?,
 * note?, name?, id? }. Null when there is no time to it (under a minute).
 */
export function runWorkout({ kind = 'run', km, sec, start, d, route, note, name, id } = {}) {
  if (!KINDS[kind] || !(sec >= 60) || !Number.isFinite(start)) return null
  const dist = km > 0 ? Math.round(km * 1000) / 1000 : 0
  const set = { min: Math.round(sec / 6) / 10, done: true, at: start + sec * 1000 }
  if (dist > 0) set.speed = Math.round(dist / (sec / 3600) * 10) / 10
  const ex = KINDS[kind].ex
  const w = buildCompletedWorkout({
    id: id || RUN_PREFIX + start.toString(36),
    d: typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : isoOf(new Date(start)),
    start,
    name: String(name || '').slice(0, 80),
    bw: null,
    routineIds: [],
    note: String(note || '').trim().slice(0, 500),
    entries: [{ id: ex, sets: [set], target: { id: ex, mode: 'cardio' } }],
  }, { end: start + sec * 1000, prs: [] })
  w.vol = 0
  w.run = { kind, km: dist, sec: Math.round(sec) }
  const r = Array.isArray(route) && route.length > 1 ? route : null
  if (r) w.run.route = r
  return w
}

/** Files a run workout into `S` (mutated), in day order. Answers the workout, or null. */
export function addRun(S, w, now = Date.now()) {
  if (!w) return null
  S.workouts = Array.isArray(S.workouts) ? S.workouts : []
  if (S.workouts.some(x => x?.id === w.id)) return null
  stampWorkout(w, now)
  S.workouts = insertChronological(S.workouts, w)
  S._ts = Math.max(now, (Number(S._ts) || 0) + 1)
  return w
}

const setKm = s => (s && s.min > 0 && s.speed > 0 ? s.min / 60 * s.speed : 0)
const setSec = s => (s && s.min > 0 ? s.min * 60 : 0)

/**
 * Every run and walk in the log, newest first: { id, w, d, start, kind, km, sec, pace, src }.
 * `src` is 'strava' for an imported one, 'gps' for one recorded here with a route, else 'log'.
 * A workout counts when it was saved here (`run`) or holds a cardio entry of a run or walk
 * exercise (a session, the Strava import).
 */
export function runsOf(S) {
  const out = []
  for (const w of Array.isArray(S?.workouts) ? S.workouts : []) {
    if (!w || typeof w !== 'object') continue
    let kind = null, km = 0, sec = 0, most = 0
    if (w.run && KINDS[w.run.kind]) {
      kind = w.run.kind
      km = Number(w.run.km) || 0
      sec = Number(w.run.sec) || 0
    } else {
      for (const e of Array.isArray(w.entries) ? w.entries : []) {
        const k = kindOfExercise(e?.id)
        if (!k) continue
        const sets = (Array.isArray(e.sets) ? e.sets : []).filter(s => s && s.done !== false)
        const ekm = sets.reduce((n, s) => n + setKm(s), 0)
        const esec = sets.reduce((n, s) => n + setSec(s), 0)
        if (!esec) continue
        // A run and a walk in one session: the workout reads as the kind with more time.
        if (esec > most) { kind = k; most = esec }
        km += ekm
        sec += esec
      }
    }
    if (!kind || !(sec > 0)) continue
    km = Math.round(km * 100) / 100
    out.push({
      id: w.id, w, d: w.d, start: Number(w.start) || 0, kind, km, sec: Math.round(sec),
      pace: paceSec(km, sec),
      src: w.src === 'strava' ? 'strava' : w.run?.route ? 'gps' : 'log',
    })
  }
  return out.sort((a, b) => (b.d || '').localeCompare(a.d || '') || b.start - a.start)
}

/** Sums of a list of runs: { count, km, sec, pace, longestKm }. */
export function totals(runs) {
  const list = Array.isArray(runs) ? runs : []
  const km = Math.round(list.reduce((n, r) => n + (r.km || 0), 0) * 100) / 100
  const sec = list.reduce((n, r) => n + (r.sec || 0), 0)
  // Pace over the runs with a distance only, so a treadmill session typed without km does not
  // make the week look slow.
  const withKm = list.filter(r => r.km > 0)
  const pace = paceSec(withKm.reduce((n, r) => n + r.km, 0), withKm.reduce((n, r) => n + r.sec, 0))
  return { count: list.length, km, sec, pace, longestKm: list.reduce((n, r) => Math.max(n, r.km || 0), 0) }
}

/**
 * The last `n` weeks, oldest first, each { week (ISO of its first day), runs, ...totals }, the
 * current week last. `today` is an ISO day, `ws` the first weekday (format.js).
 */
export function weeks(runs, { n = 8, today, ws = MONDAY } = {}) {
  const first = startOfWeek(today, ws)
  const out = []
  for (let i = n - 1; i >= 0; i--) {
    const a = new Date(first)
    a.setDate(a.getDate() - i * 7)
    const b = new Date(a)
    b.setDate(b.getDate() + 7)
    const from = isoOf(a), to = isoOf(b)
    const inWeek = (runs || []).filter(r => r.d >= from && r.d < to)
    out.push({ week: from, runs: inWeek, ...totals(inWeek) })
  }
  return out
}

/** The best (fastest) pace among runs of at least `minKm`, as a run, or null. */
export function fastest(runs, minKm = 1) {
  return (runs || []).filter(r => !isWalk(r.kind) && r.km >= minKm && r.pace).sort((a, b) => a.pace - b.pace)[0] || null
}

/**
 * An SVG path ("M x y L x y ...") of a route in a `size` square, north up, the longer side
 * filling it. Each paused stretch starts with its own M. '' with fewer than two points.
 */
export function routePath(route, size = 100, pad = 6) {
  const pts = (Array.isArray(route) ? route : []).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
  if (pts.length < 2) return ''
  const lat0 = pts.reduce((n, p) => n + p[0], 0) / pts.length
  const kx = Math.cos(rad(lat0))
  const xs = pts.map(p => p[1] * kx), ys = pts.map(p => -p[0])
  const minX = Math.min(...xs), minY = Math.min(...ys)
  const span = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY) || 1e-9
  const k = (size - pad * 2) / span
  const offX = (size - (Math.max(...xs) - minX) * k) / 2, offY = (size - (Math.max(...ys) - minY) * k) / 2
  const f = v => Math.round(v * 10) / 10
  return pts.map((p, i) => (i === 0 || p[2] !== pts[i - 1][2] ? 'M' : 'L') + f(offX + (xs[i] - minX) * k) + ' ' + f(offY + (ys[i] - minY) * k)).join(' ')
}
