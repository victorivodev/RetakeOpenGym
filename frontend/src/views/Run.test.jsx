// @vitest-environment happy-dom
// Retake Gym: the running page. The week's sums, the list with the Strava runs in it, a run typed
// by hand landing in the log, and a recorded run surviving a reload.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { todayISO } from '../lib/format.js'
import { LIVE_KEY } from '../lib/run-live.js'
import Run from './Run.jsx'

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../sheets.jsx', () => ({ confirmSheet: vi.fn(), workoutDetailSheet: vi.fn() }))

let host, root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.removeItem(LIVE_KEY)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const now = Date.now()
const strava = { id: 'sv-9', d: todayISO(), start: now - 3600_000, src: 'strava', name: 'Corrida', entries: [{ id: '0685', sets: [{ min: 30, speed: 10, done: true }] }] }
const mountWith = patch => {
  useStore.setState(s => ({ S: { ...s.S, workouts: [], weekStart: 1, ...patch }, user: null }))
  act(() => root.render(<Run />))
}

describe('the running page', () => {
  it('sums the week and lists the Strava run', () => {
    mountWith({ workouts: [strava] })
    expect(host.querySelector('.run-week').textContent).toContain('5')
    expect(host.querySelectorAll('.run-row')).toHaveLength(1)
    expect(host.querySelector('.run-src').textContent).toBe('Strava')
  })

  it('files a run typed by hand', () => {
    mountWith({})
    act(() => host.querySelector('.hdr .iconbtn:last-child').click())
    const sheet = useUI.getState().sheets.at(-1)
    expect(sheet).toBeTruthy()
    const shost = document.createElement('div')
    document.body.appendChild(shost)
    const sroot = createRoot(shost)
    act(() => sroot.render(sheet.render(() => {})))
    const [, dist, time] = shost.querySelectorAll('input')
    const type = (el, v) => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    act(() => { type(dist, '5,2'); type(time, '28:36') })
    expect(shost.textContent).toContain('5:30')
    act(() => [...shost.querySelectorAll('button')].find(b => b.textContent === 'Save').click())
    const w = useStore.getState().S.workouts.at(-1)
    expect(w.run).toMatchObject({ kind: 'run', km: 5.2, sec: 1716 })
    act(() => sroot.unmount())
    shost.remove()
  })

  it('picks a recorded run up after a reload', () => {
    localStorage.setItem(LIVE_KEY, JSON.stringify({ kind: 'treadmill', start: Date.now() - 125_000, pausedAt: null, pausedMs: 0 }))
    mountWith({})
    expect(host.querySelector('.run-clock').textContent).toMatch(/^2:0[4-6]$/)
  })
})
