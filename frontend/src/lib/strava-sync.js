// Retake Gym: bringing the Strava runs in (lib/strava-import.js decides what lands; this file only
// asks the server and hands the answer to the store). Runs when the app opens and comes back to
// the front, at most every THROTTLE_MS, and from the Strava sheet's "Import now".
import { api } from './api.js'
import { stravaAfter, applyStravaImport, FIRST_DAYS } from './strava-import.js'

export const THROTTLE_MS = 30 * 60_000
const KEY = 'retake_strava_pull_at'
// Once per device: ask again from FIRST_DAYS back, so the runs filed before routes were read get
// their maps (applyStravaImport fills the route of one it already has).
const ROUTES_KEY = 'retake_strava_routes_v1'
const routesDone = () => { try { return localStorage.getItem(ROUTES_KEY) === '1' } catch { return true } }
const markRoutes = () => { try { localStorage.setItem(ROUTES_KEY, '1') } catch { /* private mode */ } }
let running = null

const lastAt = () => { try { return Number(localStorage.getItem(KEY)) || 0 } catch { return 0 } }
const markAt = t => { try { localStorage.setItem(KEY, String(t)) } catch { /* private mode */ } }

/** { added } or { skipped }; throws the server's refusal only when `force` (the button) asked. */
export function syncStrava({ getS, update, force = false, now = Date.now() } = {}) {
  if (running) return running
  if (!force && now - lastAt() < THROTTLE_MS) return Promise.resolve({ skipped: true })
  markAt(now)
  running = (async () => {
    try {
      const again = !routesDone()
      const after = again ? Math.floor((now - FIRST_DAYS * 86400_000) / 1000) : stravaAfter(getS(), now)
      const r = await api('/api/integrations/pull', { method: 'POST', body: JSON.stringify({ provider: 'strava', after }) })
      if (again) markRoutes()
      const list = Array.isArray(r?.activities) ? r.activities : []
      let added = 0
      if (list.length) update(S => { added = applyStravaImport(S, list, { now: Date.now() }) })
      return { added }
    } catch (e) {
      if (force) throw e
      return { skipped: true }
    } finally { running = null }
  })()
  return running
}
