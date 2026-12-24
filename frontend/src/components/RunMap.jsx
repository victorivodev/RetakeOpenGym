// Retake Gym: a run's route on a map (views/Run.jsx), the same OpenStreetMap tiles through Leaflet
// as the gym reminder's map (components/GymMap.jsx, lib/gym-places.js TILES), loaded only when a
// map is on screen. `route` is lib/runs.js's shape, [lat, lng, stretch] points; a new stretch after
// each pause is drawn as its own line. With `follow` (the run being recorded) the map keeps the
// newest point in view and marks it; without it the map fits the whole route, start and finish
// marked.
import { useEffect, useRef } from 'react'
import { TILES } from '../lib/gym-places.js'

const stretches = route => {
  const out = []
  for (const p of Array.isArray(route) ? route : []) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue
    const last = out[out.length - 1]
    if (!last || last.s !== (p[2] || 0)) out.push({ s: p[2] || 0, pts: [[p[0], p[1]]] })
    else last.pts.push([p[0], p[1]])
  }
  return out
}

export default function RunMap({ route, follow = false, label, className = '' }) {
  const host = useRef(null)
  const live = useRef(null)
  const routeNow = useRef(route)
  routeNow.current = route

  const draw = () => {
    const m = live.current
    if (!m) return
    const { L, map, layer } = m
    layer.clearLayers()
    const parts = stretches(routeNow.current)
    const all = parts.flatMap(x => x.pts)
    if (!all.length) return
    for (const x of parts) L.polyline(x.pts, { className: 'run-line', weight: 5, interactive: false }).addTo(layer)
    const dot = (p, cls) => L.circleMarker(p, { radius: 6, className: cls, interactive: false }).addTo(layer)
    if (follow) {
      dot(all[all.length - 1], 'run-dot run-dot-now')
      map.setView(all[all.length - 1], Math.max(map.getZoom(), 16), { animate: false })
    } else {
      dot(all[0], 'run-dot run-dot-start')
      if (all.length > 1) dot(all[all.length - 1], 'run-dot run-dot-end')
      map.fitBounds(L.latLngBounds(all), { padding: [24, 24], maxZoom: 17, animate: false })
    }
  }

  useEffect(() => {
    let gone = false
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]).then(([mod]) => {
      const L = mod.default || mod
      if (gone || !host.current) return
      const map = L.map(host.current, { zoomControl: false, attributionControl: true, zoomSnap: 0.5 }).setView([-15.8, -47.9], 3)
      map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>')
      L.tileLayer(TILES.url, { maxZoom: TILES.maxZoom, attribution: TILES.attribution, className: 'gym-tiles' }).addTo(map)
      live.current = { L, map, layer: L.layerGroup().addTo(map) }
      draw()
      // A sheet may still be sliding in: measure once it sits.
      setTimeout(() => { if (!gone && live.current) { map.invalidateSize({ pan: false }); draw() } }, 350)
    }).catch(() => {})
    return () => { gone = true; live.current?.map.remove(); live.current = null }
  }, [])
  useEffect(() => { draw() }, [route])

  return <div className={'run-map ' + className}><div className="gym-map" ref={host} role="img" aria-label={label} /></div>
}
