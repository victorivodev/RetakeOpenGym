// Retake Gym — the food search behind the meal log: TACO (foods/taco.js) plus a few extras
// (foods/extra.js), the person's own foods read back from the meals they logged, and their
// favourites (S.foodFavs). Pure helpers, no React, no store.
//
// A food is { key, name, kcal, protein, carbs, fat, fiber, portions: [{ label, g }], src }
// with the numbers per 100 g. src: 'taco' | 'extra' | 'mine' | 'fav'.
// An item made from a food (itemFromFood) carries `ref: key`, so the same food is recognised
// again in the history, in favourites and when its portion changes.
import { TACO } from './foods/taco.js'
import { EXTRA, PORTIONS } from './foods/extra.js'
import { mealsList, sumMacros } from './nutrition.js'

const r1 = v => Math.round(v * 10) / 10
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const portionsOf = key => (PORTIONS[key] || []).map(([label, g]) => ({ label, g }))

/** Lower case, no accents, punctuation as spaces: how names are compared. */
export const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const row = (key, name, kcal, protein, carbs, fat, fiber, src) =>
  ({ key, name, kcal, protein, carbs, fat, fiber, portions: portionsOf(key), src })

let builtIn
/** TACO and the extras, built once. */
export function builtInFoods() {
  if (!builtIn) {
    builtIn = [
      ...TACO.map(([id, ...r]) => row('taco:' + id, ...r, 'taco')),
      ...EXTRA.map(r => row(...r, 'extra'))
    ]
    for (const f of builtIn) f.n = norm(f.name)
  }
  return builtIn
}

const builtInByKey = () => {
  if (!builtInFoods.byKey) builtInFoods.byKey = new Map(builtInFoods().map(f => [f.key, f]))
  return builtInFoods.byKey
}

/** The food behind an item ref, from the built-in table, or null. */
export const builtInFood = key => (key && builtInByKey().get(key)) || null

/** An item for `grams` of a food, its numbers scaled from the food's per-100 g values. */
export function itemFromFood(food, grams) {
  const g = grams > 0 ? Math.round(grams) : (food.portions?.[0]?.g || 100)
  const f = g / 100
  return {
    name: food.name, grams: g,
    kcal: r1(num(food.kcal) * f), protein: r1(num(food.protein) * f), carbs: r1(num(food.carbs) * f),
    fat: r1(num(food.fat) * f), fiber: r1(num(food.fiber) * f), ref: food.key
  }
}

/** A logged item turned back into a food (per 100 g), or null when it has no weight. */
export function foodFromItem(item, src = 'mine') {
  if (!item || !(item.grams > 0) || !item.name) return null
  const k = 100 / item.grams
  const key = item.ref || 'mine:' + norm(item.name)
  return {
    key, name: item.name, src,
    kcal: r1(num(item.kcal) * k), protein: r1(num(item.protein) * k), carbs: r1(num(item.carbs) * k),
    fat: r1(num(item.fat) * k), fiber: r1(num(item.fiber) * k),
    portions: builtInFood(key)?.portions || []
  }
}

/**
 * The foods in the person's meals, most eaten first (then most recent): each with how many
 * times it was logged and the portion it was last eaten at (`lastGrams`). The numbers come from
 * the latest time it was logged, so a correction made once sticks.
 */
export function myFoods(meals) {
  const by = new Map()
  for (const m of mealsList(meals)) {
    for (const it of m.items) {
      const f = foodFromItem(it)
      if (!f) continue
      const had = by.get(f.key)
      by.set(f.key, { ...f, count: (had?.count || 0) + 1, lastGrams: it.grams, last: m.date + ':' + String(m.at || 0).padStart(14, '0') })
    }
  }
  return [...by.values()].sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1))
}

/** The live favourites in S.foodFavs as foods, by name. */
export function favFoods(favs) {
  if (!favs || typeof favs !== 'object') return []
  return Object.entries(favs)
    .filter(([, v]) => v && !v.gone && v.name)
    .map(([key, v]) => ({ ...v, key, src: 'fav', portions: builtInFood(key)?.portions || [] }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The favourite entry to store for a food: its numbers per 100 g, so it works on its own. */
export const favEntry = (food, now = Date.now()) => ({
  name: food.name, kcal: food.kcal, protein: food.protein, carbs: food.carbs, fat: food.fat,
  fiber: food.fiber || 0, ...(food.lastGrams ? { lastGrams: food.lastGrams } : {}), _ts: now
})

// Cooked and ready-to-eat forms are what people log; raw rice is rarely what was on the plate.
const READY = /\b(cozid[oa]s?|grelhad[oa]s?|assad[oa]s?|frit[oa]s?|refogad[oa]s?)\b/

function score(food, tokens) {
  const words = food.n.split(' ')
  let s = 0
  for (const t of tokens) {
    const i = words.findIndex(w => w.startsWith(t))
    if (i < 0) {
      if (!food.n.includes(t)) return -1
      s += 1
    } else s += i === 0 ? 30 : 10
  }
  if (food.src === 'mine' || food.src === 'fav') s += 40 + Math.min(20, (food.count || 0) * 2)
  if (food.portions?.length) s += 12
  if (READY.test(food.n)) s += 6
  if (/\bcru[as]?\b/.test(food.n)) s -= 4
  return s - food.n.length / 20
}

/**
 * Foods matching `query`, best first: every word typed has to start a word of the name (or at
 * least appear in it). The person's own foods and favourites come before the table, and a food
 * found in both shows once, as theirs. `limit` caps the list.
 */
export function searchFoods(query, { mine = [], favs = [], limit = 30 } = {}) {
  const tokens = norm(query).split(' ').filter(Boolean)
  if (!tokens.length) return []
  const seen = new Set()
  const pool = []
  for (const f of [...favs, ...mine, ...builtInFoods()]) {
    if (seen.has(f.key)) continue
    seen.add(f.key)
    pool.push(f.n ? f : { ...f, n: norm(f.name) })
  }
  return pool
    .map(f => ({ f, s: score(f, tokens) }))
    .filter(x => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(x => x.f)
}

/** A short signature of a meal's foods, to tell repeated meals apart. */
const mealSig = m => m.items.map(i => i.ref || norm(i.name)).sort().join('|')

/**
 * The person's recent meals, newest first, one per distinct set of foods, for "repeat a meal".
 * `slot` puts the meals of that slot first.
 */
export function recentMeals(meals, { limit = 8, slot } = {}) {
  const seen = new Set()
  const out = []
  for (const m of mealsList(meals).reverse()) {
    const sig = mealSig(m)
    if (!sig || seen.has(sig)) continue
    seen.add(sig)
    out.push(m)
  }
  if (slot) out.sort((a, b) => (a.slot === slot ? 0 : 1) - (b.slot === slot ? 0 : 1))
  return out.slice(0, limit)
}

/** A copy of a meal for another day (and slot), as a new meal to store under `id`. */
export function copyMeal(meal, { id, date, slot, now = Date.now() }) {
  return {
    id, date, slot: slot || meal.slot, title: meal.title || '',
    items: meal.items.map(i => ({ ...i })), source: 'repeat', at: now, _ts: now
  }
}

/** The meals of a slot on a day: what "repeat yesterday" copies. */
export const slotMeals = (meals, date, slot) => mealsList(meals).filter(m => m.date === date && m.slot === slot)

/** kcal of a list of meals, rounded. */
export const mealsKcal = list => Math.round(sumMacros(list).kcal)
