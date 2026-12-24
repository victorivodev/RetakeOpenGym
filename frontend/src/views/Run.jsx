// Retake Gym: the running page. Record a run or a walk with the phone's GPS (the clock, the
// distance and the pace as it goes), type one in by hand, and see the week: kilometres, runs,
// time and pace, the last eight weeks side by side, the bests and every run, the ones Strava
// brought in from the watch included. The sums are lib/runs.js; the run being recorded is
// lib/run-live.js.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, tn } from '../lib/i18n.js'
import { fmtDate, fmtNum, todayISO, weekStartOf } from '../lib/format.js'
import {
  KINDS, isOutdoor, isWalk, runsOf, totals, weeks, fastest, paceSec, fmtPace, fmtClock, parseClock, parseKm,
  runWorkout, addRun, thinRoute, routePath, movingSec
} from '../lib/runs.js'
import { readLive, writeLive, startLive, pauseLive, resumeLive, fixLive, askLocation, watchGps } from '../lib/run-live.js'
import { useWakeLock } from '../lib/wakelock.js'
import Icon from '../components/Icon.jsx'
import RunMap from '../components/RunMap.jsx'
import EmptyState from '../components/EmptyState.jsx'
import { Button, Section, SelectRow, Segmented, TextField, TextArea } from '../components/ui.jsx'
import { confirmSheet, workoutDetailSheet } from '../sheets.jsx'

const update = fn => useStore.getState().update(fn)
const toast = m => useUI.getState().toast(m)
// Functions, so the words are looked up in the language showing at the time.
export const kindName = k => ({ run: t('Run'), walk: t('Walk'), treadmill: t('Treadmill run'), treadmillWalk: t('Treadmill walk') })[k] || k
const km = v => fmtNum(Math.round((v || 0) * 100) / 100) + ' km'
const kmShort = v => fmtNum(Math.round((v || 0) * 10) / 10)

/** The tiny drawing of a GPS run's route. */
function Route({ route, size = 44 }) {
  const d = routePath(route, 100)
  if (!d) return null
  return <svg className="run-route" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

/* ---------------- typing a run in ---------------- */

function RunLog({ close }) {
  const [kind, setKind] = useState('run')
  const [day, setDay] = useState(todayISO())
  const [dist, setDist] = useState('')
  const [time, setTime] = useState('')
  const [note, setNote] = useState('')
  const kmVal = parseKm(dist)
  const sec = parseClock(time)
  const pace = paceSec(kmVal || 0, sec || 0)
  const save = () => {
    if (!sec || sec < 60) { toast(t('Enter the time, like 32:10')); return }
    if (isOutdoor(kind) && !kmVal) { toast(t('Enter the distance in km')); return }
    // The day picked, at this time of day (or noon for another day), so it sorts with the others.
    const now = new Date()
    const at = new Date(day + 'T12:00:00')
    if (day === todayISO()) at.setHours(now.getHours(), now.getMinutes(), 0, 0)
    const start = at.getTime() - sec * 1000
    const w = runWorkout({ kind, km: kmVal || 0, sec, start, d: day, note })
    update(S => { addRun(S, w) })
    toast(isWalk(kind) ? t('Walk saved') : t('Run saved'))
    close()
  }
  return <>
    <h3>{t('Log a run')}</h3>
    <Section>
      <SelectRow title={t('Type')} value={kind} onChange={setKind}
        options={Object.keys(KINDS).map(k => ({ value: k, label: kindName(k) }))} />
    </Section>
    <div className="run-form">
      <label><span className="small muted">{t('Date')}</span>
        <TextField type="date" value={day} max={todayISO()} onChange={e => setDay(e.target.value || todayISO())} /></label>
      <label><span className="small muted">{t('Distance (km)')}</span>
        <TextField inputMode="decimal" placeholder="5,0" value={dist} onChange={e => setDist(e.target.value)} /></label>
      <label><span className="small muted">{t('Time (min:sec or h:min:sec)')}</span>
        <TextField inputMode="numeric" placeholder="32:10" value={time} onChange={e => setTime(e.target.value)} /></label>
      <label><span className="small muted">{t('Note')}</span>
        <TextArea rows={2} value={note} onChange={e => setNote(e.target.value)} /></label>
    </div>
    <div className="run-preview muted small">{pace ? t('Pace {0} per km', fmtPace(pace)) : '\u00a0'}</div>
    <Button variant="primary" icon="check" onClick={save}>{t('Save')}</Button>
  </>
}
export const runLogSheet = () => useUI.getState().openSheet(close => <RunLog close={close} />)

/* ---------------- recording a run ---------------- */

function useNow(on) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [on])
  return now
}

function LiveRun({ live, setLive }) {
  const now = useNow(true)
  const [gpsErr, setGpsErr] = useState(null)
  const liveRef = useRef(live)
  liveRef.current = live
  const outdoor = isOutdoor(live.kind)
  useWakeLock(true)
  useEffect(() => {
    if (!outdoor) return
    let stop = () => {}
    let gone = false
    askLocation().then(ok => {
      if (gone) return
      if (!ok) { setGpsErr('denied'); return }
      stop = watchGps(f => {
        setGpsErr(null)
        const next = fixLive(liveRef.current, f)
        liveRef.current = next
        setLive(next)
        writeLive(next)
      }, setGpsErr)
    })
    return () => { gone = true; stop() }
  }, [outdoor])

  const sec = movingSec(live, now)
  const pts = live.track?.pts
  const route = useMemo(() => thinRoute(pts, 2000), [pts])
  const dist = (live.track?.m || 0) / 1000
  const pace = paceSec(dist, sec)
  const paused = !!live.pausedAt
  const gpsAge = live.gps ? (now - live.gps.t) / 1000 : null
  const gpsText = !outdoor ? null
    : gpsErr === 'denied' ? t('Location is not allowed. Allow it in the phone settings to count the distance.')
      : gpsErr === 'none' ? t('This device has no GPS. Log the run by hand at the end.')
        : !live.gps || gpsAge > 20 ? t('Looking for GPS...')
          : t('GPS good, {0} m', Math.round(live.gps.accuracy || 0))

  const set = next => { setLive(next); writeLive(next, true) }
  const finish = () => {
    const end = Date.now()
    const s = movingSec(live, end)
    if (s < 60) {
      confirmSheet({ title: t('Discard this run?'), message: t('It lasted less than a minute.'), confirmText: t('Discard'), danger: true, onConfirm: () => set(null) })
      return
    }
    const w = runWorkout({
      kind: live.kind, km: (live.track?.m || 0) / 1000, sec: s, start: live.start,
      route: outdoor ? thinRoute(live.track?.pts) : null,
    })
    update(S => { addRun(S, w) })
    set(null)
    toast(isWalk(live.kind) ? t('Walk saved') : t('Run saved'))
  }
  const discard = () => confirmSheet({
    title: t('Discard this run?'), message: t('The time and the distance are lost.'), confirmText: t('Discard'), danger: true,
    onConfirm: () => set(null)
  })

  return <div className={'card run-live' + (paused ? ' paused' : '')}>
    <div className="row between"><span className="lbl2">{kindName(live.kind)}{paused ? ' · ' + t('Paused') : ''}</span>
      <button className="iconbtn" onClick={discard} aria-label={t('Discard')}><Icon name="trash" /></button></div>
    <div className="run-clock" aria-live="off">{fmtClock(sec)}</div>
    {outdoor && <div className="run-stats">
      <div><b>{fmtNum(Math.round(dist * 100) / 100)}</b><span>km</span></div>
      <div><b>{fmtPace(pace)}</b><span>{t('min/km')}</span></div>
    </div>}
    {outdoor && route.length > 0 && <RunMap route={route} follow label={t('Route')} className="run-map-live" />}
    {gpsText && <div className={'small ' + (gpsErr ? 'run-warn' : 'muted')}>{gpsText}</div>}
    {outdoor && <div className="small dim run-tip">{t('Keep the screen on: with it off the phone stops counting the distance.')}</div>}
    <div className="run-actions">
      {paused
        ? <Button variant="tinted" icon="play" onClick={() => set(resumeLive(live))}>{t('Resume')}</Button>
        : <Button variant="tinted" icon="pause" onClick={() => set(pauseLive(live))}>{t('Pause')}</Button>}
      <Button variant="primary" icon="flag" onClick={finish}>{t('Finish')}</Button>
    </div>
  </div>
}

/* ---------------- one run ---------------- */

function RunDetail({ r, close }) {
  return <>
    <h3>{kindName(r.kind)} · {fmtDate(r.d, true)}</h3>
    <RunMap route={r.w.run.route} label={t('Route')} className="run-map-detail" />
    <div className="run-week">
      <div><b>{kmShort(r.km)}</b><span>km</span></div>
      <div><b>{fmtClock(r.sec)}</b><span>{t('time')}</span></div>
      <div><b>{fmtPace(r.pace)}</b><span>{t('min/km')}</span></div>
    </div>
    {r.w.note && <div className="muted small" style={{ marginBottom: 10 }}>{r.w.note}</div>}
    <Button variant="ghost" trailingIcon="chevronRight" onClick={() => { close(); workoutDetailSheet(r.w) }}>{t('Workout details')}</Button>
  </>
}
const openRun = r => (r.w.run?.route ? useUI.getState().openSheet(close => <RunDetail r={r} close={close} />) : workoutDetailSheet(r.w))

/* ---------------- the page ---------------- */

function WeekBars({ list }) {
  const max = Math.max(1, ...list.map(w => w.km))
  return <div className="run-bars" role="img" aria-label={t('Kilometres in the last {0} weeks', list.length)}>
    {list.map((w, i) => <div key={w.week} className={'run-bar' + (i === list.length - 1 ? ' now' : '')}>
      <span className="run-bar-n">{w.km ? kmShort(w.km) : ''}</span>
      <i style={{ height: Math.max(2, Math.round(w.km / max * 64)) + 'px' }} />
      <span className="run-bar-d">{w.week.slice(8, 10) + '/' + w.week.slice(5, 7)}</span>
    </div>)}
  </div>
}

export default function Run() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const [live, setLive] = useState(() => readLive())
  const [kind, setKind] = useState('run')
  const runs = useMemo(() => runsOf(S), [S.workouts])
  const ws = weekStartOf(S)
  const last = useMemo(() => weeks(runs, { n: 8, today: todayISO(), ws }), [runs, ws])
  const week = last[last.length - 1]
  const best = useMemo(() => fastest(runs, 1), [runs])
  const longest = useMemo(() => runs.filter(r => !isWalk(r.kind)).sort((a, b) => b.km - a.km)[0] || null, [runs])
  const all = useMemo(() => totals(runs), [runs])
  const [shown, setShown] = useState(20)

  const start = () => { const l = startLive(kind); setLive(l); writeLive(l, true) }

  return <div className="narrow run-page">
    <div className="hdr"><button className="iconbtn" data-back="/home" onClick={() => nav('/home')} aria-label={t('Home')}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginInlineStart: 12 }}><h1>{t('Running')}</h1>
        <div className="sub">{t('{0} this week', km(week.km))} · {tn('{0} run', '{0} runs', week.count)}</div></div>
      <button className="iconbtn" onClick={runLogSheet} aria-label={t('Log a run')} title={t('Log a run')}><Icon name="plus" /></button></div>

    {live ? <LiveRun live={live} setLive={setLive} /> : <div className="card run-start">
      <Segmented value={kind} onChange={setKind} options={[
        { value: 'run', label: t('Run') }, { value: 'walk', label: t('Walk') }, { value: 'treadmill', label: t('Treadmill') }]} />
      <Button variant="primary" icon="play" onClick={start}>{kind === 'walk' ? t('Start walk') : t('Start run')}</Button>
      <Button variant="ghost" icon="pencil" onClick={runLogSheet}>{t('Log a run by hand')}</Button>
    </div>}

    <div className="card">
      <div className="lbl2">{t('This week')}</div>
      <div className="run-week">
        <div><b>{kmShort(week.km)}</b><span>km</span></div>
        <div><b>{week.count}</b><span>{tn('run', 'runs', week.count)}</span></div>
        <div><b>{fmtClock(week.sec)}</b><span>{t('time')}</span></div>
        <div><b>{fmtPace(week.pace)}</b><span>{t('min/km')}</span></div>
      </div>
      <WeekBars list={last} />
    </div>

    {runs.length > 0 && <div className="card run-bests">
      <div className="lbl2">{t('Your bests')}</div>
      <div className="run-week">
        <div><b>{best ? fmtPace(best.pace) : '--:--'}</b><span>{t('best pace')}</span></div>
        <div><b>{longest ? kmShort(longest.km) : '0'}</b><span>{t('longest, km')}</span></div>
        <div><b>{kmShort(all.km)}</b><span>{t('total, km')}</span></div>
      </div>
    </div>}

    <h2 className="sect-t">{t('Runs')}</h2>
    {runs.length ? <div className="list">
      {runs.slice(0, shown).map(r => <button key={r.id} className="card run-row" onClick={() => openRun(r)}>
        <span className="run-row-ic">{r.w.run?.route ? <Route route={r.w.run.route} /> : <Icon name={isWalk(r.kind) ? 'steps' : 'figureRun'} />}</span>
        <span className="run-row-m">
          <span className="run-row-t">{r.km ? km(r.km) : fmtClock(r.sec)} · {kindName(r.kind)}</span>
          <span className="small muted">{fmtDate(r.d)} · {fmtClock(r.sec)}{r.pace ? ' · ' + t('{0} /km', fmtPace(r.pace)) : ''}</span>
        </span>
        {r.src === 'strava' && <span className="chip run-src">Strava</span>}
        <Icon name="chevronRight" className="chev" />
      </button>)}
      {runs.length > shown && <Button variant="ghost" onClick={() => setShown(n => n + 20)}>{t('Show more')}</Button>}
    </div> : <EmptyState icon="figureRun" text={t('No runs yet. Start one above, log one by hand, or connect Strava to bring in the ones from your watch.')} />}
  </div>
}
