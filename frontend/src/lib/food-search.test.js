import { describe, it, expect } from 'vitest'
import {
  norm, builtInFoods, builtInFood, itemFromFood, foodFromItem, myFoods, favFoods, favEntry,
  searchFoods, recentMeals, copyMeal, slotMeals
} from './food-search.js'
import { cleanItem } from './nutrition.js'

const meal = (id, date, slot, items, at = 0) => ({ id, date, slot, items, at, _ts: 1 })
const rice = itemFromFood(builtInFood('taco:3'), 100)

describe('the built-in table', () => {
  it('has TACO and the extras, per 100 g', () => {
    const foods = builtInFoods()
    expect(foods.length).toBeGreaterThan(590)
    const r = builtInFood('taco:3')
    expect(r.name).toBe('Arroz, tipo 1, cozido')
    expect(r.kcal).toBe(128)
    expect(r.portions[0]).toEqual({ label: 'colher de sopa cheia', g: 25 })
    expect(builtInFood('leite-integral').kcal).toBe(60)
  })
  it('every food has numbers that agree with its macros', () => {
    for (const f of builtInFoods()) {
      expect(f.kcal).toBeGreaterThanOrEqual(0)
      for (const k of ['protein', 'carbs', 'fat', 'fiber']) expect(typeof f[k]).toBe('number')
    }
  })
  it('every portion points at a food', () => {
    for (const f of builtInFoods()) for (const p of f.portions) expect(p.g).toBeGreaterThan(0)
  })
})

describe('norm', () => {
  it('drops accents, case and punctuation', () => {
    expect(norm('Pão, trigo, FRANCÊS')).toBe('pao trigo frances')
  })
})

describe('itemFromFood / foodFromItem', () => {
  it('scales from 100 g and keeps the ref', () => {
    const it = itemFromFood(builtInFood('taco:53'), 50)
    expect(it).toMatchObject({ name: 'Pão, trigo, francês', grams: 50, kcal: 150, protein: 4, ref: 'taco:53' })
  })
  it('starts at the first portion when no grams are given', () => {
    expect(itemFromFood(builtInFood('taco:488')).grams).toBe(50)
    expect(itemFromFood(builtInFood('taco:2')).grams).toBe(100)
  })
  it('round-trips through cleanItem with the ref', () => {
    expect(cleanItem(rice).ref).toBe('taco:3')
  })
  it('turns an item back into per-100 g numbers', () => {
    const f = foodFromItem({ name: 'Marmita da Ana', grams: 400, kcal: 600, protein: 40, carbs: 60, fat: 20 })
    expect(f).toMatchObject({ key: 'mine:marmita da ana', kcal: 150, protein: 10, carbs: 15, fat: 5, src: 'mine' })
    expect(foodFromItem({ name: 'x', grams: 0 })).toBeNull()
  })
})

describe('myFoods', () => {
  it('counts foods across meals, most eaten first, with the last portion', () => {
    const meals = {
      a: meal('a', '2026-12-20', 'lunch', [{ ...rice, grams: 100 }, { name: 'Bife', grams: 120, kcal: 250, protein: 30, carbs: 0, fat: 14 }]),
      b: meal('b', '2026-12-21', 'lunch', [{ ...itemFromFood(builtInFood('taco:3'), 150) }]),
      c: { _ts: 2, gone: true }
    }
    const list = myFoods(meals)
    expect(list[0]).toMatchObject({ key: 'taco:3', count: 2, lastGrams: 150 })
    expect(list[1]).toMatchObject({ key: 'mine:bife', count: 1 })
  })
})

describe('favourites', () => {
  it('stores per-100 g numbers and reads back live ones', () => {
    const e = favEntry(builtInFood('taco:410'), 5)
    expect(e).toMatchObject({ name: 'Frango, peito, sem pele, grelhado', _ts: 5 })
    const list = favFoods({ 'taco:410': e, 'x': { gone: true, _ts: 3 } })
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ key: 'taco:410', src: 'fav' })
    expect(list[0].portions[0].label).toBe('filé médio')
  })
})

describe('searchFoods', () => {
  it('finds cooked rice first for "arroz"', () => {
    const r = searchFoods('arroz')
    expect(r[0].name).toMatch(/^Arroz, .*cozido/)
  })
  it('ignores accents and matches word starts in any order', () => {
    expect(searchFoods('pao frances')[0].key).toBe('taco:53')
    expect(searchFoods('frango grelh')[0].key).toBe('taco:410')
    expect(searchFoods('leite')[0].key).toBe('leite-integral')
  })
  it('puts the person\'s own foods first, once', () => {
    const mine = [{ ...foodFromItem({ name: 'Arroz da marmita', grams: 100, kcal: 130 }), count: 3 }]
    const r = searchFoods('arroz', { mine })
    expect(r[0].name).toBe('Arroz da marmita')
    const ownRice = [{ ...foodFromItem(rice), count: 1 }]
    const r2 = searchFoods('arroz tipo 1', { mine: ownRice })
    expect(r2.filter(f => f.key === 'taco:3')).toHaveLength(1)
    expect(r2[0].src).toBe('mine')
  })
  it('is empty for an empty query and honours the limit', () => {
    expect(searchFoods('  ')).toEqual([])
    expect(searchFoods('a', { limit: 5 })).toHaveLength(5)
  })
})

describe('recentMeals / copyMeal / slotMeals', () => {
  const meals = {
    a: meal('a', '2026-12-20', 'breakfast', [rice], 1),
    b: meal('b', '2026-12-21', 'lunch', [rice], 2),
    c: meal('c', '2026-12-21', 'dinner', [{ name: 'Sopa', grams: 300, kcal: 200 }], 3)
  }
  it('keeps one meal per set of foods, newest first, the slot asked for first', () => {
    expect(recentMeals(meals).map(m => m.id)).toEqual(['c', 'b'])
    expect(recentMeals(meals, { slot: 'lunch' }).map(m => m.id)).toEqual(['b', 'c'])
  })
  it('copies a meal to another day as a new one', () => {
    const c = copyMeal(meals.b, { id: 'z', date: '2026-12-23', now: 9 })
    expect(c).toMatchObject({ id: 'z', date: '2026-12-23', slot: 'lunch', source: 'repeat', at: 9, _ts: 9 })
    expect(c.items).toEqual(meals.b.items)
    expect(c.items[0]).not.toBe(meals.b.items[0])
  })
  it('lists the meals of one slot on one day', () => {
    expect(slotMeals(meals, '2026-12-21', 'dinner').map(m => m.id)).toEqual(['c'])
  })
})
