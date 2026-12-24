// Retake Gym: the running card on Home. This week's kilometres and runs, the run being recorded
// if there is one, and the way to the running page (views/Run.jsx).
import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { t, tn } from '../lib/i18n.js'
import { fmtNum, todayISO, weekStartOf } from '../lib/format.js'
import { runsOf, weeks } from '../lib/runs.js'
import { readLive } from '../lib/run-live.js'
import CardHead from './CardHead.jsx'
import { Button } from './ui.jsx'

export default function RunHomeCard({ S }) {
  const nav = useNavigate()
  const week = useMemo(() => weeks(runsOf(S), { n: 1, today: todayISO(), ws: weekStartOf(S) })[0], [S.workouts, S.weekStart])
  const live = readLive()
  const sub = live ? t('Run in progress')
    : week.count ? fmtNum(Math.round(week.km * 10) / 10) + ' km · ' + tn('{0} run this week', '{0} runs this week', week.count)
      : t('No runs this week yet')
  return <div className="card tap-host run-home">
    <CardHead icon="figureRun" tint="var(--orange)" title={t('Running')} sub={sub} open={{ onClick: () => nav('/run') }}
      action={<Button size="xs" variant="tinted" icon="play" onClick={() => nav('/run')}>{live ? t('Open') : t('Start')}</Button>} />
  </div>
}
