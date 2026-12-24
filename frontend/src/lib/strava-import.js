// Strava → Retake Gym (Retake Gym): runs, walks, rides and swims that a watch (a Garmin Forerunner,
// a Coros, the Strava app itself) recorded and Strava keeps, filed in the history as cardio
// workouts. The server reads them from Strava (POST /api/integrations/pull, api/integrations/
// providers/strava.js) in a plain shape; this file decides what lands in the log, so it is pure and
// tested beside it.
//
// Each activity becomes one workout with one cardio entry (minutes and km/h, the set's heart rate
// when Strava has it), id `sv-<activity id>`: the same activity read twice is one workout, and one
// the user deleted stays deleted (S.deleted.workouts). It carries `src: 'strava'`, so it is never
// sent back to Strava or on to Hevy (both providers skip it), and `ext.strava`, its activity id.
import { buildCompletedWorkout } from './finish-workout.js'
import { insertChronological } from './backfill.js'
import { stampWorkout } from './sync-merge.js'
import { decodePolyline, thinRoute, kindOfExercise } from './runs.js'

export const FIRST_DAYS = 30
export const STRAVA_PREFIX = 'sv-'
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const localIso = t => {
  const d = new Date(t)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

/** Unix seconds to ask Strava from: just after the newest one already filed, else 30 days back. */
export function stravaAfter(S, now = Date.now()) {
  const mine = (S?.workouts || []).filter(w => w && w.src === 'strava').map(w => num(w.start) || 0)
  const newest = mine.length ? Math.max(...mine) : 0
  return Math.floor((newest ? newest : now - FIRST_DAYS * 86400_000) / 1000) + (newest ? 1 : 0)
}

/** The workout one activity (the server's shape) becomes, or null when it does not fit. */
export function workoutFromActivity(a) {
  if (!a || a.id == null || !a.exercise) return null
  const start = num(a.start)
  const moving = num(a.movingSec) || num(a.elapsedSec)
  if (!start || !moving || moving < 60) return null
  const elapsed = Math.max(moving, num(a.elapsedSec) || 0)
  const min = Math.round(moving / 6) / 10
  const km = (num(a.distanceM) || 0) / 1000
  const set = { min, done: true, at: start + elapsed * 1000 }
  if (km > 0) set.speed = Math.round(km / (moving / 3600) * 10) / 10
  if (num(a.avgHr) && num(a.maxHr) && a.maxHr >= a.avgHr) set.hr = { avg: a.avgHr, max: a.maxHr }
  const bits = []
  if (km > 0) bits.push((Math.round(km * 100) / 100).toLocaleString('pt-BR') + ' km')
  if (num(a.elevationM)) bits.push('+' + a.elevationM + ' m')
  if (num(a.kcal)) bits.push(a.kcal + ' kcal')
  if (a.device) bits.push(a.device)
  const w = buildCompletedWorkout({
    id: STRAVA_PREFIX + String(a.id).slice(0, 30),
    d: typeof a.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.day) ? a.day : localIso(start),
    start,
    name: String(a.name || a.label || 'Strava').slice(0, 80),
    bw: null,
    routineIds: [],
    note: bits.join(' · '),
    entries: [{ id: a.exercise, sets: [set], target: { id: a.exercise, mode: 'cardio' } }],
  }, { end: start + elapsed * 1000, prs: [] })
  w.vol = 0
  w.src = 'strava'
  w.ext = { strava: String(a.id).slice(0, 30) }
  // Retake Gym: the exact distance and, when Strava has one, the route, for the running page's
  // map (lib/runs.js reads `run` before the set's rounded km/h).
  const kind = kindOfExercise(a.exercise)
  if (kind) {
    w.run = { kind, km: Math.round(km * 1000) / 1000, sec: Math.round(moving) }
    const route = routeOf(a)
    if (route) w.run.route = route
  }
  return w
}

/** The activity's route in lib/runs.js's shape, or null without one worth drawing. */
export function routeOf(a) {
  const pts = decodePolyline(a?.polyline)
  return pts.length > 1 ? thinRoute(pts) : null
}

/**
 * File the activities into `S` (mutated): new ones only, in day order. Answers how many were
 * added. A run the user deleted is not brought back.
 */
export function applyStravaImport(S, activities, { now = Date.now() } = {}) {
  S.workouts = Array.isArray(S.workouts) ? S.workouts : []
  const have = new Set(S.workouts.map(w => w?.id))
  const gone = S.deleted && typeof S.deleted.workouts === 'object' ? S.deleted.workouts : {}
  let added = 0, routed = 0
  for (const a of Array.isArray(activities) ? activities : []) {
    const w = workoutFromActivity(a)
    if (!w || Number(gone[w.id]) > 0) continue
    if (have.has(w.id)) {
      // Filed before routes came along: give it its route now, the rest as it is.
      const old = S.workouts.find(x => x?.id === w.id)
      if (old && w.run?.route && !old.run?.route) {
        old.run = { ...(old.run || {}), ...w.run, route: w.run.route }
        stampWorkout(old, now)
        routed++
      }
      continue
    }
    stampWorkout(w, now)
    S.workouts = insertChronological(S.workouts, w)
    have.add(w.id)
    added++
  }
  if (added || routed) S._ts = Math.max(now, (Number(S._ts) || 0) + 1)
  return added
}
