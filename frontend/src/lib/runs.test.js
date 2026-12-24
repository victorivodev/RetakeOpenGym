import { describe, expect, it } from 'vitest'
import {
  KINDS, addFix, newTrack, distanceM, thinRoute, movingSec, paceSec, fmtPace, fmtClock, parseClock, parseKm,
  runWorkout, addRun, runsOf, totals, weeks, fastest, routePath, kindOfExercise, decodePolyline
} from './runs.js'

// ~11.1 m per 0.0001 degree of latitude.
const fix = (i, extra = {}) => ({ lat: -23.5 + i * 0.0001, lng: -46.6, accuracy: 8, t: 1_000_000 + i * 5000, ...extra })

describe('distanceM', () => {
  it('one degree of latitude is about 111 km', () => {
    expect(distanceM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111195, -2)
  })
})

describe('addFix', () => {
  it('adds up steps between good fixes', () => {
    let tr = newTrack()
    for (let i = 0; i <= 10; i++) tr = addFix(tr, fix(i))
    expect(tr.m).toBeGreaterThan(105)
    expect(tr.m).toBeLessThan(118)
    expect(tr.pts).toHaveLength(11)
  })
  it('ignores vague fixes and jumps faster than a runner', () => {
    let tr = addFix(newTrack(), fix(0))
    tr = addFix(tr, fix(1, { accuracy: 200 }))
    expect(tr.m).toBe(0)
    // 1 km in 5 s
    tr = addFix(tr, { lat: -23.5 + 0.009, lng: -46.6, accuracy: 5, t: 1_005_000 })
    expect(tr.m).toBe(0)
    expect(tr.pts).toHaveLength(1)
  })
  it('keeps the anchor while standing still, so slow steps still add up', () => {
    let tr = addFix(newTrack(), fix(0))
    tr = addFix(tr, { ...fix(0), lat: -23.5 + 0.00002, t: 1_002_000 })
    expect(tr.m).toBe(0)
    tr = addFix(tr, { ...fix(0), lat: -23.5 + 0.00006, t: 1_004_000 })
    expect(tr.m).toBeGreaterThan(6)
  })
  it('does not count the distance across a pause', () => {
    let tr = addFix(newTrack(), fix(0))
    tr = addFix(tr, fix(1))
    const before = tr.m
    tr = addFix(tr, null, { paused: true })
    tr = addFix(tr, fix(50, { t: 1_000_000 + 600_000 }))
    expect(tr.m).toBe(before)
    tr = addFix(tr, fix(51, { t: 1_000_000 + 605_000 }))
    expect(tr.m).toBeGreaterThan(before + 10)
    expect(tr.pts.at(-1).s).toBe(1)
  })
  it('leaves the old track alone', () => {
    const tr = addFix(newTrack(), fix(0))
    addFix(tr, fix(1))
    expect(tr.pts).toHaveLength(1)
  })
})

describe('thinRoute and routePath', () => {
  it('keeps the first and last points and at most max', () => {
    const pts = Array.from({ length: 1000 }, (_, i) => fix(i))
    const r = thinRoute(pts, 50)
    expect(r).toHaveLength(50)
    expect(r[0][0]).toBeCloseTo(pts[0].lat, 5)
    expect(r.at(-1)[0]).toBeCloseTo(pts.at(-1).lat, 5)
  })
  it('draws north up, a new stroke after each pause', () => {
    const d = routePath([[0, 0, 0], [0.001, 0, 0], [0.002, 0, 1], [0.003, 0, 1]], 100, 0)
    expect(d.match(/M/g)).toHaveLength(2)
    expect(d.startsWith('M50 100')).toBe(true)
    expect(routePath([[0, 0, 0]])).toBe('')
  })
})

describe('clock and pace', () => {
  it('stops the clock while paused', () => {
    const live = { start: 0, pausedMs: 60_000, pausedAt: null }
    expect(movingSec(live, 600_000)).toBe(540)
    expect(movingSec({ ...live, pausedAt: 300_000 }, 600_000)).toBe(240)
  })
  it('formats', () => {
    expect(fmtClock(1930)).toBe('32:10')
    expect(fmtClock(3723)).toBe('1:02:03')
    expect(fmtPace(307)).toBe('5:07')
    expect(fmtPace(null)).toBe('--:--')
    expect(paceSec(5, 1500)).toBe(300)
    expect(paceSec(0.01, 100)).toBe(null)
  })
  it('reads typed times and distances', () => {
    expect(parseClock('32')).toBe(1920)
    expect(parseClock('32:10')).toBe(1930)
    expect(parseClock('1:02:03')).toBe(3723)
    expect(parseClock('32,5')).toBe(1950)
    expect(parseClock('5:75')).toBe(null)
    expect(parseClock('abc')).toBe(null)
    expect(parseKm('5,2')).toBe(5.2)
    expect(parseKm('0')).toBe(null)
    expect(parseKm('x')).toBe(null)
  })
})

describe('runWorkout and runsOf', () => {
  const start = new Date('2026-12-21T07:00:00').getTime()
  it('files a run as a cardio workout with the exact distance kept', () => {
    const w = runWorkout({ kind: 'run', km: 5.123, sec: 1650, start, route: [[0, 0, 0], [0.01, 0, 0]] })
    expect(w.d).toBe('2026-12-21')
    expect(w.entries).toHaveLength(1)
    expect(w.entries[0].id).toBe(KINDS.run.ex)
    expect(w.entries[0].sets[0]).toMatchObject({ min: 27.5, speed: 11.2, done: true })
    expect(w.run).toMatchObject({ kind: 'run', km: 5.123, sec: 1650 })
    expect(w.run.route).toHaveLength(2)
    expect(w.vol).toBe(0)
  })
  it('refuses a run under a minute', () => {
    expect(runWorkout({ km: 0.1, sec: 30, start })).toBe(null)
  })
  it('finds runs saved here, imported from Strava and logged in a session', () => {
    const S = { workouts: [] }
    addRun(S, runWorkout({ kind: 'walk', km: 3, sec: 1800, start }))
    S.workouts.push({ id: 'sv-1', d: '2026-12-22', start: start + 86400_000, src: 'strava', entries: [{ id: '0685', sets: [{ min: 30, speed: 10, done: true }] }] })
    S.workouts.push({ id: 'g', d: '2026-12-23', start: start + 2 * 86400_000, entries: [{ id: '0001', sets: [{ w: 50, r: 10, done: true }] }, { id: '2197', sets: [{ min: 10, speed: 9, done: true }] }] })
    S.workouts.push({ id: 'lift', d: '2026-12-23', start: start + 2 * 86400_000 + 1, entries: [{ id: '0001', sets: [{ w: 50, r: 10, done: true }] }] })
    const runs = runsOf(S)
    expect(runs.map(r => r.id)).toEqual(['g', 'sv-1', runs[2].id])
    expect(runs[0]).toMatchObject({ kind: 'treadmill', km: 1.5, sec: 600, src: 'log' })
    expect(runs[1]).toMatchObject({ kind: 'run', km: 5, sec: 1800, pace: 360, src: 'strava' })
    expect(runs[2]).toMatchObject({ kind: 'walk', km: 3, sec: 1800 })
  })
  it('does not file the same run twice', () => {
    const S = { workouts: [] }
    const w = runWorkout({ km: 5, sec: 1500, start })
    expect(addRun(S, w)).toBe(w)
    expect(addRun(S, { ...w })).toBe(null)
    expect(S.workouts).toHaveLength(1)
    expect(S.workouts[0]._ts).toBeGreaterThan(0)
  })
  it('knows its exercises', () => {
    expect(kindOfExercise('2259')).toBe('treadmillWalk')
    expect(kindOfExercise('0001')).toBe(null)
  })
})

describe('weekly sums', () => {
  const runs = [
    { d: '2026-12-22', km: 5, sec: 1500, kind: 'run', pace: 300 },
    { d: '2026-12-21', km: 10, sec: 3300, kind: 'run', pace: 330 },
    { d: '2026-12-20', km: 0, sec: 1200, kind: 'treadmill', pace: null },
    { d: '2026-12-10', km: 3, sec: 1800, kind: 'walk', pace: 600 },
  ]
  it('totals pace over the runs with a distance only', () => {
    expect(totals(runs.slice(0, 3))).toMatchObject({ count: 3, km: 15, sec: 6000, pace: 320, longestKm: 10 })
  })
  it('splits by week, current week last, Monday or Sunday first', () => {
    const w = weeks(runs, { n: 3, today: '2026-12-23' })
    expect(w.map(x => x.week)).toEqual(['2026-12-07', '2026-12-14', '2026-12-21'])
    expect(w.map(x => x.count)).toEqual([1, 1, 2])
    const sun = weeks(runs, { n: 1, today: '2026-12-23', ws: 0 })
    expect(sun[0]).toMatchObject({ week: '2026-12-20', count: 3 })
  })
  it('fastest skips walks and short runs', () => {
    expect(fastest(runs).d).toBe('2026-12-22')
    expect(fastest(runs, 6).d).toBe('2026-12-21')
  })
})

describe('decodePolyline', () => {
  it('reads Google\'s own example', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      { lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 }])
  })
  it('gives what came before a damaged part, and nothing for nothing', () => {
    expect(decodePolyline('_p~iF~ps|U_ulL')).toHaveLength(1)
    expect(decodePolyline('_p~iF~ps|U' + ' ')).toHaveLength(1)
    expect(decodePolyline(null)).toEqual([])
  })
})
