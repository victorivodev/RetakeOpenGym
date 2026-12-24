import { describe, it, expect } from 'vitest'
import { stravaAfter, workoutFromActivity, applyStravaImport, FIRST_DAYS } from './strava-import.js'

const NOW = Date.parse('2026-12-23T21:00:00Z')
const run = (over = {}) => ({
  id: '10', name: 'Corrida matinal', sport: 'Run', label: 'Corrida', exercise: '0685',
  start: Date.parse('2026-12-22T09:00:00Z'), day: '2026-12-22', elapsedSec: 1900, movingSec: 1800,
  distanceM: 5000, elevationM: 30, avgHr: 152, maxHr: 175, kcal: 380, device: 'Garmin Forerunner 55', ...over,
})

describe('strava import', () => {
  it('a run becomes a cardio workout: minutes, km/h, heart rate, the Strava marks', () => {
    const w = workoutFromActivity(run())
    expect(w.id).toBe('sv-10')
    expect(w.d).toBe('2026-12-22')
    expect(w.src).toBe('strava')
    expect(w.ext).toEqual({ strava: '10' })
    expect(w.end - w.start).toBe(1900 * 1000)
    expect(w.entries).toHaveLength(1)
    expect(w.entries[0].id).toBe('0685')
    expect(w.entries[0].sets[0]).toMatchObject({ min: 30, speed: 10, done: true, hr: { avg: 152, max: 175 } })
    expect(w.note).toBe('5 km · +30 m · 380 kcal · Garmin Forerunner 55')
  })

  it('no distance, no speed; under a minute or without an exercise, nothing', () => {
    expect(workoutFromActivity(run({ distanceM: 0 })).entries[0].sets[0].speed).toBeUndefined()
    expect(workoutFromActivity(run({ movingSec: 30, elapsedSec: 30 }))).toBeNull()
    expect(workoutFromActivity(run({ exercise: null }))).toBeNull()
  })

  it('files new ones in day order, once, and leaves a deleted one deleted', () => {
    const S = { workouts: [{ id: 'a', d: '2026-12-21', start: Date.parse('2026-12-21T20:00:00Z') }, { id: 'b', d: '2026-12-23', start: Date.parse('2026-12-23T20:00:00Z') }], deleted: { workouts: { 'sv-11': NOW - 1000 } } }
    expect(applyStravaImport(S, [run(), run({ id: '11' })], { now: NOW })).toBe(1)
    expect(S.workouts.map(w => w.id)).toEqual(['a', 'sv-10', 'b'])
    expect(S.workouts[1]._ts).toBe(NOW)
    expect(applyStravaImport(S, [run()], { now: NOW })).toBe(0)
  })

  it('asks from just after the newest imported one, or 30 days back', () => {
    expect(stravaAfter({ workouts: [] }, NOW)).toBe(Math.floor((NOW - FIRST_DAYS * 86400_000) / 1000))
    const S = { workouts: [workoutFromActivity(run())] }
    expect(stravaAfter(S, NOW)).toBe(Date.parse('2026-12-22T09:00:00Z') / 1000 + 1)
  })

  it('keeps the exact distance and the route for the running page', () => {
    const w = workoutFromActivity(run({ distanceM: 5012, polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }))
    expect(w.run).toMatchObject({ kind: 'run', km: 5.012, sec: 1800 })
    expect(w.run.route).toEqual([[38.5, -120.2, 0], [40.7, -120.95, 0], [43.252, -126.453, 0]])
    expect(workoutFromActivity(run()).run.route).toBeUndefined()
  })

  it('gives a run filed before routes its route, once', () => {
    const S = { workouts: [] }
    applyStravaImport(S, [run()], { now: NOW })
    expect(S.workouts[0].run.route).toBeUndefined()
    applyStravaImport(S, [run({ polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' })], { now: NOW + 1000 })
    expect(S.workouts).toHaveLength(1)
    expect(S.workouts[0].run.route).toHaveLength(3)
    expect(S.workouts[0]._ts).toBe(NOW + 1000)
  })
})
