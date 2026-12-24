// Retake Gym: the run being recorded right now (views/Run.jsx). The clock and the GPS track live
// in this page's storage, not in the synced profile, so a phone that reloads the app or a tab
// that is closed by mistake picks the run up where it was; only the finished run is synced, as a
// workout (lib/runs.js runWorkout). The sums are lib/runs.js addFix/movingSec, pure and tested.
//
// Where the phone is comes from the WebView's own navigator.geolocation. On the phone apps the
// location permission is asked first through the gym reminder's plugin (lib/gym-reminder.js), the
// one that already declares it. A WebView stops reporting fixes with the screen off, so the run
// page keeps the screen on (lib/wakelock.js) while it records.
import { addFix, newTrack } from './runs.js'

export const LIVE_KEY = 'retake_run_live'
const SAVE_EVERY_MS = 10_000

const store = () => { try { return globalThis.localStorage || null } catch { return null } }

export function readLive() {
  try {
    const v = JSON.parse(store()?.getItem(LIVE_KEY) || 'null')
    return v && Number.isFinite(v.start) ? { pausedAt: null, pausedMs: 0, track: newTrack(), ...v } : null
  } catch { return null }
}
let lastSave = 0
export function writeLive(live, force = false) {
  const now = Date.now()
  if (!force && now - lastSave < SAVE_EVERY_MS) return
  lastSave = now
  try {
    if (live) store()?.setItem(LIVE_KEY, JSON.stringify(live))
    else store()?.removeItem(LIVE_KEY)
  } catch { /* full or private: the run still goes on in memory */ }
}

export const startLive = (kind, now = Date.now()) => ({ kind, start: now, pausedAt: null, pausedMs: 0, track: newTrack(), gps: null })
export const pauseLive = (live, now = Date.now()) => (live.pausedAt ? live : { ...live, pausedAt: now, track: addFix(live.track, null, { paused: true }) })
export const resumeLive = (live, now = Date.now()) => (live.pausedAt ? { ...live, pausedMs: (live.pausedMs || 0) + (now - live.pausedAt), pausedAt: null } : live)
export const fixLive = (live, f) => ({ ...live, gps: { accuracy: f.accuracy, t: f.t }, track: addFix(live.track, f, { paused: !!live.pausedAt }) })

/** Asks for location where the app has to (the phone apps); true when it may go on. */
export async function askLocation() {
  try {
    const { MOBILE } = await import('./mobile.js')
    if (!MOBILE) return true
    const { askForegroundLocation } = await import('./gym-reminder.js')
    const r = await askForegroundLocation()
    // An older shell without the plugin answers null: let the WebView ask on its own.
    return r == null || r.location === 'granted' || r.location === undefined
  } catch { return true }
}

/**
 * Starts listening to the GPS: `onFix({ lat, lng, accuracy, t })`, `onError(code)` with
 * 'denied' | 'unavailable' | 'none'. Returns a function that stops it.
 */
export function watchGps(onFix, onError) {
  const geo = typeof navigator !== 'undefined' ? navigator.geolocation : null
  if (!geo) { onError?.('none'); return () => {} }
  const id = geo.watchPosition(
    p => onFix({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, t: p.timestamp || Date.now() }),
    e => onError?.(e?.code === 1 ? 'denied' : 'unavailable'),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 }
  )
  return () => { try { geo.clearWatch(id) } catch { /* already gone */ } }
}
