// The example profile behind the demo build (see demo.js). Imported dynamically, so it stays
// out of the bundle self-hosters ship.
import { isoOf, uid } from './format.js'
import { starterRoutines } from './starter.js'
import { modeOf } from './history.js'
import { emptyMeasurement } from './measurements.js'
import { builtInFood, itemFromFood } from './food-search.js'

// Starting weight and weekly increment per exercise of the starter plan (kg).
// Chest dips are body-weight only here, so they log reps at 0 added weight.
const PROG = {
  '0025': [60, 1.25], '0047': [45, 1], '0426': [20, 0.5], '0334': [10, 0.25], '0241': [25, 0.75], '0251': [0, 0],
  '2330': [50, 1.25], '0027': [50, 1], '1323': [45, 1], '0031': [30, 0.5], '0313': [12, 0.3],
  '0043': [70, 1.5], '0085': [60, 1.25], '0739': [120, 3], '0585': [45, 1], '0586': [40, 1], '0605': [60, 1.5]
}
const WEEKS = 12                       // how much history to fabricate
const BW_FROM = 82.4, BW_TO = 78.3     // body-weight trend across those weeks
const TARGET_W = 77

// --- Effort -----------------------------------------------------------------------------
// The demo has to show the effort stats, not just the volume ones, so the history carries
// ratings. Flat ratings would draw a flat trend and prove nothing, so this fabricates the
// shape the charts exist to make visible: a block grinding toward failure, a deload jumping
// back off it, another block going a little deeper than the first.
const DELOAD_WEEK = 5
// Reps left in the tank the block is aiming for, by week.
const weekTarget = wk =>
  wk === DELOAD_WEEK ? 4.5
    : wk < DELOAD_WEEK ? 2.8 - wk * 0.3
      : 2.6 - (wk - DELOAD_WEEK - 1) * 0.26
// Leg day is trained further from failure than the upper body — deliberate, so the muscle
// map's "hard sets" mode shows a different picture from its all-sets mode.
const EASY = new Set(['0043', '0085', '0739', '0585', '0586'])
// One exercise nobody ever rates: partial coverage is the normal case (rating is optional and
// off by default), and it shows the per-exercise Effort toggle correctly staying away.
const NEVER_RATED = '0605'
const UNRATED = 0.1                    // …plus this share of the remaining sets, at random
// The first weeks are logged in RPE, as if they came out of another app before the profile
// switched to RIR. A set is never rewritten (see history.js), so the stats have to average a
// mixed history as one series — the demo should be showing that, not hiding it.
const RPE_UNTIL = 3
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// Deterministic PRNG — the demo should look the same on every visit and in screenshots.
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const round = (w, step) => Math.round(w / step) * step
const at = (date, h, m) => { const d = new Date(date); d.setHours(h, m, 0, 0); return d.getTime() }
// The Monday of a date. The effort trend is plotted per calendar week, so the training block
// has to run on calendar weeks too — a deload counted off the first day of the history would
// straddle two points and average itself away in both.
const monday = date => { const d = new Date(date); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); d.setHours(12, 0, 0, 0); return +d }

// A full example profile: 12 weeks of Mon/Wed/Fri sessions on the starter plan, with linear
// progression, the odd missed session, twice-weekly weigh-ins trending toward the goal, and
// per-set effort ratings on most (not all) of it.
export function buildDemoState() {
  const rnd = rng(20260723)
  // Measurements draw from their own stream. They are logged on a different cadence than the
  // training they sit next to, so taking them from `rnd` would slide every later draw along —
  // the weigh-in jitter, the missed-session roll, the rep drop-offs, the session start times —
  // and silently rewrite the demo history that mcp/test/tools.test.js pins exact values against.
  // Anything added here later wants its own generator too, not a share of this one.
  const mrnd = rng(20260724)
  const [push, pull, legs] = starterRoutines()
  const byWeekday = { 1: push, 3: pull, 5: legs }

  const nowH = new Date().getHours()
  const today = new Date(); today.setHours(12, 0, 0, 0)
  const start = new Date(today); start.setDate(start.getDate() - WEEKS * 7)

  const workouts = []
  const bodyweight = []
  const measurements = []
  const exWeights = {}
  const best = {}

  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    const day = new Date(d)
    const iso = isoOf(day)
    const weekIdx = Math.floor((day - start) / (7 * 86400000))
    const p = Math.min(1, weekIdx / WEEKS)

    // weigh-ins: Monday and Thursday mornings
    if (day.getDay() === 1 || day.getDay() === 4) {
      const w = BW_FROM + (BW_TO - BW_FROM) * p + (rnd() - 0.5) * 0.7
      bodyweight.push({ d: iso, w: Math.round(w * 10) / 10, t: at(day, 7, 30) })
    }

    // A fortnightly tape check gives every measurement chart enough points to be useful in
    // the public demo. The asymmetry is intentional and small — real bodies are not mirrored.
    if (day.getDay() === 0 && weekIdx % 2 === 0) {
      const e = emptyMeasurement(iso)
      e.t = at(day, 8, 10)
      e.neck = Math.round((39.8 - p * 0.8 + (mrnd() - 0.5) * 0.2) * 10) / 10
      e.shoulders = Math.round((119.5 + p * 1.6 + (mrnd() - 0.5) * 0.4) * 10) / 10
      e.chest = Math.round((103 - p * 1.4 + (mrnd() - 0.5) * 0.3) * 10) / 10
      e.waist = Math.round((89 - p * 7.2 + (mrnd() - 0.5) * 0.5) * 10) / 10
      e.hips = Math.round((101 - p * 3.1 + (mrnd() - 0.5) * 0.3) * 10) / 10
      e.upperArmLeft = Math.round((35.2 + p * 0.9 + (mrnd() - 0.5) * 0.2) * 10) / 10
      e.upperArmRight = Math.round((35.5 + p * 0.9 + (mrnd() - 0.5) * 0.2) * 10) / 10
      e.forearmLeft = Math.round((28.6 + p * 0.4) * 10) / 10
      e.forearmRight = Math.round((28.9 + p * 0.4) * 10) / 10
      e.thighLeft = Math.round((58.1 + p * 0.5) * 10) / 10
      e.thighRight = Math.round((58.5 + p * 0.5) * 10) / 10
      e.calfLeft = Math.round((38.2 + p * 0.3) * 10) / 10
      e.calfRight = Math.round((38.5 + p * 0.3) * 10) / 10
      e.bodyFat = Math.round((20.4 - p * 3.8 + (mrnd() - 0.5) * 0.3) * 10) / 10
      measurements.push(e)
    }

    const routine = byWeekday[day.getDay()]
    if (!routine) continue
    if (rnd() < 0.09) continue                      // life happens — a few missed sessions
    if (iso === isoOf(today) && nowH < 18) continue   // leave today's session to try out, unless it's already evening

    const prs = []
    const blockWk = Math.round((monday(day) - monday(start)) / (7 * 86400000))
    const rir0 = weekTarget(blockWk)
    const scale = blockWk < RPE_UNTIL ? 'rpe' : 'rir'
    const entries = routine.ex.map((cfg, exIdx) => {
      const [base, inc] = PROG[cfg.id] || [20, 0.5]
      const step = base >= 40 ? 2.5 : 1.25
      // The deload pulls the weight back too — effort dropping on its own would look like the
      // same session suddenly got easy.
      const back = blockWk === DELOAD_WEEK ? 0.88 : 1
      const w = base ? Math.max(step, round((base + inc * weekIdx) * back, step)) : 0
      const rateable = modeOf(cfg) === 'reps' && cfg.id !== NEVER_RATED
      const sets = []
      for (let i = 0; i < cfg.sets; i++) {
        // last set is where reps usually start slipping
        const drop = i === cfg.sets - 1 && rnd() < 0.55 ? (rnd() < 0.4 ? 2 : 1) : 0
        const s = { w, r: Math.max(4, cfg.reps - drop), done: true }
        const rir = clamp(round(rir0
          + (cfg.sets - 1 - i) * 0.6      // a first set sits further from failure than a last
          - exIdx * 0.12                  // …and fatigue accumulates across the session
          + (EASY.has(cfg.id) ? 1.2 : 0)
          - (drop ? 0.5 : 0)              // reps slipping is the set that ran out of room
          + (rnd() - 0.5), 0.5), 0, 6)
        if (rateable && rnd() > UNRATED) {
          // RPE's floor of 6 is a convention about which sets are worth rating, so an easy
          // set logged in RPE genuinely loses the distance it was from failure.
          if (scale === 'rpe') s.rpe = clamp(10 - rir, 6, 10)
          else s.rir = rir
        }
        sets.push(s)
      }
      if (w > (best[cfg.id] || 0)) { best[cfg.id] = w; prs.push(cfg.id) }
      exWeights[cfg.id] = { w: Math.max(w, exWeights[cfg.id]?.w || 0), d: iso }
      return { id: cfg.id, sets, topW: w || null }
    })

    const bw = bodyweight.length ? bodyweight[bodyweight.length - 1].w : BW_FROM
    const startMs = at(day, 18, 5 + Math.floor(rnd() * 25))
    const w = {
      id: uid(), d: iso, start: startMs, end: startMs + (46 + Math.floor(rnd() * 26)) * 60000,
      routineId: routine.id, name: routine.name, bw,
      entries,
      prs: weekIdx === 0 ? [] : prs   // the very first session isn't a PR party
    }
    w.vol = entries.reduce((v, e) => v + e.sets.reduce((n, s) => n + s.w * s.r, 0), 0)
    workouts.push(w)
  }

  // A visitor should always have something to press "Start" on, so if they land on a rest day
  // the next routine in the rotation is moved onto today — which also shows off rescheduling.
  const dayPlan = {}
  const tIso = isoOf(today)
  if (!byWeekday[today.getDay()] && !workouts.some(w => w.d === tIso)) {
    const order = [push, pull, legs]
    const lastName = workouts.length ? workouts[workouts.length - 1].name : legs.name
    dayPlan[tIso] = order[(order.findIndex(r => r.name === lastName) + 1) % order.length].id
  }

  // Retake Gym: a diet goal and today's breakfast and lunch, so the Diet tab has something to show.
  const nowMs = Date.now()
  const meals = {
    dm1: { id: 'dm1', date: tIso, slot: 'breakfast', title: 'Ovos mexidos com pão e café', source: 'ai-photo', at: nowMs - 5 * 3600000, _ts: nowMs, items: [
      { name: 'Ovos mexidos', grams: 110, kcal: 165, protein: 12.5, carbs: 1.2, fat: 12.1, fiber: 0, confidence: 0.85 },
      { name: 'Pão francês', grams: 50, kcal: 150, protein: 4, carbs: 29.3, fat: 1.6, fiber: 1.2, confidence: 0.9 },
      { name: 'Café com leite', grams: 200, kcal: 84, protein: 4.4, carbs: 6.8, fat: 4.4, fiber: 0, confidence: 0.7 }] },
    dm2: { id: 'dm2', date: tIso, slot: 'lunch', title: 'Arroz, feijão, frango grelhado e salada', source: 'ai-text', at: nowMs - 2 * 3600000, _ts: nowMs, items: [
      { name: 'Arroz branco', grams: 150, kcal: 192, protein: 3.8, carbs: 42.2, fat: 0.3, fiber: 2.4, confidence: 0.8 },
      { name: 'Feijão carioca', grams: 100, kcal: 76, protein: 4.8, carbs: 13.6, fat: 0.5, fiber: 8.5, confidence: 0.8 },
      { name: 'Frango grelhado', grams: 130, kcal: 208, protein: 41.6, carbs: 0, fat: 4.6, fiber: 0, confidence: 0.75 },
      { name: 'Salada de alface e tomate', grams: 80, kcal: 14, protein: 0.9, carbs: 2.5, fat: 0.2, fiber: 1.6, confidence: 0.6 }] },
    // Yesterday's dinner, from the food table, so "repeat yesterday" and the quick lists have one.
    dm3: { id: 'dm3', date: isoOf(new Date(today.getTime() - 86400000)), slot: 'dinner', title: '', source: 'manual', at: nowMs - 22 * 3600000, _ts: nowMs, items: [
      itemFromFood(builtInFood('taco:3'), 100), itemFromFood(builtInFood('taco:561'), 140),
      itemFromFood(builtInFood('taco:490'), 100), itemFromFood(builtInFood('taco:157'), 100)] }
  }

  return {
    routines: [push, pull, legs],
    week: { 1: push.id, 3: pull.id, 5: legs.id },
    dayPlan,
    workouts, bodyweight, measurements, exWeights,
    targetW: TARGET_W,
    // The history is rated, so the demo turns the column on and the stats get a scale to
    // label their aggregates with instead of guessing one (see displayScale).
    effort: 'rir',
    // Retake Gym: the demo starts in Brazilian Portuguese, like a fresh profile.
    lang: 'pt-BR',
    diet: { sex: 'male', heightCm: 178, birthYear: 1993, activity: 'moderate', goal: 'lose', ratePerWeekKg: 0.5 },
    meals, water: { [tIso]: { ml: 1250, _ts: nowMs } }
  }
}
