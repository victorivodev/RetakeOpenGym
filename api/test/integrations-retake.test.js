/* Retake Gym's Strava and Hevy providers, and the hub's OAuth and pull paths, with a fake fetch so
 * nothing leaves the machine. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { activityFor, activityOut, localTime, stravaProvider } = await import('../integrations/providers/strava.js');
const { hevyWorkoutFor, hevyProvider } = await import('../integrations/providers/hevy.js');
const { HEVY_TEMPLATE_OF } = await import('../integrations/providers/hevy-templates.js');
const { createIntegrations } = await import('../integrations/index.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gym-rt-'));
const SECRET = 'd'.repeat(64);
const NOW = Date.parse('2026-12-23T21:00:00Z');

const bench = HEVY_TEMPLATE_OF['0025'] ? '0025' : Object.keys(HEVY_TEMPLATE_OF)[0];
const workout = (over = {}) => ({
  id: 'w1', d: '2026-12-23', start: NOW, end: NOW + 55 * 60000, name: 'Treino A',
  entries: [
    { id: bench, sets: [{ w: 20, r: 12, done: true, warmup: true }, { w: 60, r: 10, done: true }, { w: 60, r: 10, done: true }, { w: 65, r: 8, done: true }, { w: 70, r: 6, done: false }] },
    { id: 'mc-x', sets: [{ r: 15, done: true }] },
  ],
  prs: [bench],
  ...over,
});
const doc = { unit: 'kg', customEx: [{ id: 'mc-x', n: 'abdominal na bola', bp: 'waist', eq: 'body weight' }] };

/* ---------- Strava: the activity a workout becomes ---------- */

test('a gym workout becomes a WeightTraining activity at local time, sets in Portuguese', () => {
  const a = activityFor(workout(), doc, { tz: 'America/Sao_Paulo' });
  assert.equal(a.sport_type, 'WeightTraining');
  assert.equal(a.name, 'Treino A');
  assert.equal(a.start_date_local, '2026-12-23T18:00:00', 'UTC-3');
  assert.equal(a.elapsed_time, 55 * 60);
  assert.match(a.description, /2 × \(10 × 60 kg\), 8 × 65 kg/);
  assert.ok(!a.description.includes('70 kg'), 'a set not done is not sent');
  assert.ok(!a.description.includes('12 × 20'), 'warm-ups are left out when there is work');
  assert.match(a.description, /Abdominal na bola: 15 reps/);
  assert.match(a.description, /1 recorde/);
  assert.match(a.description, /Registrado no Retake Gym$/);
});

test('cardio only is a Workout with its distance; a workout from Strava is never sent back', () => {
  const run = { id: 'w2', d: '2026-12-23', start: NOW - 30 * 60000, end: NOW, entries: [{ id: '2197', sets: [{ min: 30, speed: 10, done: true }] }] };
  const a = activityFor(run, {}, { tz: 'UTC' });
  assert.equal(a.sport_type, 'Workout');
  assert.equal(a.distance, 5000);
  assert.equal(activityFor({ ...run, src: 'strava' }, {}), null);
  assert.equal(localTime(Date.parse('2026-01-01T02:30:00Z'), 'Not/AZone'), '2026-01-01T02:30:00', 'a bad zone falls back to UTC');
});

test('only the cardio sports are read back from Strava, as catalogue exercises', () => {
  const run = activityOut({ id: 9, name: 'Corrida matinal', sport_type: 'Run', start_date: '2026-12-22T09:00:00Z', start_date_local: '2026-12-22T06:00:00Z', elapsed_time: 1900, moving_time: 1800, distance: 5012.4, average_heartrate: 151.6, device_name: 'Garmin Forerunner 55' });
  assert.equal(run.exercise, '0685');
  assert.equal(run.day, '2026-12-22');
  assert.equal(run.distanceM, 5012);
  assert.equal(run.avgHr, 152);
  assert.equal(run.device, 'Garmin Forerunner 55');
  assert.equal(run.polyline, null, 'no map, no route');
  assert.equal(activityOut({ id: 4, sport_type: 'Run', start_date: '2026-12-22T09:00:00Z', moving_time: 600, map: { summary_polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' } }).polyline, '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.equal(activityOut({ id: 5, sport_type: 'Run', start_date: '2026-12-22T09:00:00Z', moving_time: 600, map: { summary_polyline: '<script>' } }).polyline, null);
  assert.equal(activityOut({ id: 1, sport_type: 'Run', trainer: true, start_date: '2026-12-22T09:00:00Z', moving_time: 600 }).exercise, '2197');
  assert.equal(activityOut({ id: 2, sport_type: 'WeightTraining', start_date: '2026-12-22T09:00:00Z', moving_time: 3600 }), null);
  assert.equal(activityOut({ id: 3, sport_type: 'Walk', start_date: '2026-12-22T09:00:00Z', moving_time: 20 }), null, 'under a minute');
});

/* ---------- a fake Strava and Hevy ---------- */

function fakeNet(clock = () => NOW) {
  const calls = [];
  let tokenN = 0;
  const reply = (status, body) => ({ status, json: async () => body, headers: new Map() });
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const form = opts.body && opts.headers?.['Content-Type']?.includes('urlencoded') ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
    const json = opts.body && !form ? JSON.parse(opts.body) : null;
    calls.push({ url: u.origin + u.pathname, method: opts.method || 'GET', form, json, headers: opts.headers, query: Object.fromEntries(u.searchParams) });
    if (u.pathname === '/oauth/token') {
      tokenN++;
      if (form.grant_type === 'authorization_code' && form.code !== 'good') return reply(400, { message: 'Bad Request' });
      return reply(200, { access_token: 'acc' + tokenN, refresh_token: 'ref' + tokenN, expires_at: Math.floor(clock() / 1000) + 6 * 3600, athlete: { id: 42, firstname: 'Victor', lastname: 'I' } });
    }
    if (u.pathname === '/api/v3/activities') return reply(201, { id: 777 });
    if (u.pathname === '/api/v3/athlete/activities') return reply(200, [
      { id: 10, sport_type: 'Run', name: 'Corrida', start_date: '2026-12-22T09:00:00Z', start_date_local: '2026-12-22T06:00:00Z', moving_time: 1800, elapsed_time: 1850, distance: 5000 },
      { id: 11, sport_type: 'WeightTraining', name: 'Musculação', start_date: '2026-12-22T20:00:00Z', moving_time: 3600 },
    ]);
    if (u.pathname === '/oauth/deauthorize') return reply(200, {});
    if (u.host === 'api.hevyapp.com') {
      if (opts.headers['api-key'] !== '11111111-2222-3333-4444-555555555555') return reply(401, { error: 'Invalid api key' });
      if (u.pathname === '/v1/workouts/count') return reply(200, { workout_count: 3 });
      if (u.pathname === '/v1/exercise_templates') return reply(200, { id: 'CUSTOM01' });
      if (u.pathname === '/v1/workouts') return reply(201, { workout: { id: 'hw1' } });
    }
    return reply(404, {});
  };
  return { calls, fetchImpl };
}

const hubWith = (net, env = {}) => createIntegrations({
  dataDir: tmp(), secret: SECRET, now: () => NOW, fetchImpl: net.fetchImpl, origin: 'https://gym.example.com',
  env: { INTEGRATIONS: 'webhook,strava,hevy', STRAVA_CLIENT_ID: '123', STRAVA_CLIENT_SECRET: 'shh', ...env },
});

test('Strava stays off without its client id and secret', () => {
  const hub = createIntegrations({ dataDir: tmp(), secret: SECRET, env: { INTEGRATIONS: 'strava' } });
  assert.equal(hub.active, false);
});

test('Strava OAuth end to end: start, callback once, import runs, publish when switched on, disconnect', async () => {
  const net = fakeNet();
  const hub = hubWith(net);
  const { url, redirectUri } = hub.oauthStart('u1', 'strava', { tz: 'America/Sao_Paulo' });
  assert.equal(redirectUri, 'https://gym.example.com/api/integrations/oauth/callback');
  const q = new URL(url).searchParams;
  assert.equal(q.get('client_id'), '123');
  assert.match(q.get('scope'), /activity:write/);
  const state = q.get('state');

  // A forged state, a refusal, then the real thing (once only).
  assert.match(await hub.oauthCallback({ state: state.slice(0, -2) + 'xx', code: 'good', scope: 'read,activity:write' }), /oauth=error/);
  const ok = await hub.oauthCallback({ state, code: 'good', scope: 'read,activity:read_all,activity:write' });
  assert.equal(ok, 'https://gym.example.com/#/settings/integrations?strava=connected');
  assert.match(await hub.oauthCallback({ state, code: 'good', scope: 'read,activity:write' }), /strava=error/, 'a state is good for one callback');

  const conn = hub.describe('u1').connections.find(c => c.provider === 'strava');
  assert.equal(conn.label, 'Victor I');
  assert.deepEqual(conn.events, [], 'publishing starts off');
  assert.equal(conn.info.tz, 'America/Sao_Paulo');
  assert.ok(!JSON.stringify(hub.describe('u1')).includes('acc1'), 'tokens never reach the app');

  // Nothing is queued while publishing is off.
  assert.equal(hub.onStateWrite('u1', { workouts: [] }, { workouts: [workout()], ...doc }), 0);

  const pulled = await hub.pull('u1', 'strava', { afterSec: 0 });
  assert.deepEqual(pulled.activities.map(a => a.id), ['10']);

  hub.update('u1', conn.id, { publish: true });
  assert.equal(hub.onStateWrite('u1', { workouts: [] }, { workouts: [workout(), { ...workout({ id: 'w9' }), src: 'strava' }], ...doc }), 1, 'the Strava one is skipped');
  await hub._outbox().run();
  const post = net.calls.find(c => c.url.endsWith('/api/v3/activities'));
  assert.equal(post.headers.Authorization, 'Bearer acc1');
  assert.equal(post.form.sport_type, 'WeightTraining');
  assert.equal(post.form.start_date_local, '2026-12-23T18:00:00');

  hub.disconnect('u1', conn.id);
  await new Promise(r => setTimeout(r, 10));
  assert.ok(net.calls.some(c => c.url.endsWith('/oauth/deauthorize')));
  assert.equal(hub.describe('u1').connections.length, 0);
  hub.stop();
});

test('an expired Strava token is refreshed and the new one kept', async () => {
  let clock = NOW;
  const net = fakeNet(() => clock);
  const hub = createIntegrations({
    dataDir: tmp(), secret: SECRET, now: () => clock, fetchImpl: net.fetchImpl, origin: 'https://gym.example.com',
    env: { INTEGRATIONS: 'strava', STRAVA_CLIENT_ID: '1', STRAVA_CLIENT_SECRET: '2' },
  });
  const state = new URL(hub.oauthStart('u1', 'strava', {}).url).searchParams.get('state');
  await hub.oauthCallback({ state, code: 'good', scope: 'activity:write,activity:read_all' });
  clock = NOW + 7 * 3600_000;
  await hub.pull('u1', 'strava', { afterSec: 0 });
  await hub.pull('u1', 'strava', { afterSec: 0 });
  const reads = net.calls.filter(c => c.url.endsWith('/athlete/activities'));
  assert.equal(reads[0].headers.Authorization, 'Bearer acc2');
  assert.equal(reads[1].headers.Authorization, 'Bearer acc2', 'refreshed once, then reused');
  assert.equal(net.calls.filter(c => c.form?.grant_type === 'refresh_token').length, 1);
  hub.stop();
});

/* ---------- Hevy ---------- */

test('a workout in Hevy shape: kg, warm-ups typed, the Hevy template where there is one', () => {
  const h = hevyWorkoutFor(workout(), doc);
  assert.equal(h.title, 'Treino A');
  assert.equal(h.exercises[0].template, HEVY_TEMPLATE_OF[bench]);
  assert.deepEqual(h.exercises[0].sets.map(s => s.type), ['warmup', 'normal', 'normal', 'normal']);
  assert.equal(h.exercises[0].sets[1].weight_kg, 60);
  assert.equal(h.exercises[1].template, null);
  assert.equal(h.exercises[1].custom.title, 'Abdominal na bola');
  assert.equal(h.exercises[1].custom.exercise_type, 'reps_only');
  const lb = hevyWorkoutFor(workout(), { ...doc, unit: 'lb' });
  assert.equal(lb.exercises[0].sets[1].weight_kg, 27.22);
  assert.equal(hevyWorkoutFor({ ...workout(), src: 'strava' }, doc), null);
});

test('Hevy: a wrong key is refused, a good one posts the workout and makes a custom template once', async () => {
  const net = fakeNet();
  const hub = hubWith(net);
  await assert.rejects(hub.connectChecked('u1', 'hevy', { apiKey: '99999999-2222-3333-4444-555555555555' }), /recusou/);
  const { connection } = await hub.connectChecked('u1', 'hevy', { apiKey: '11111111-2222-3333-4444-555555555555' });
  assert.equal(connection.info.key, '…5555');
  assert.equal(hub.onStateWrite('u1', { workouts: [] }, { workouts: [workout()], ...doc }), 1);
  await hub._outbox().run();
  const posted = net.calls.find(c => c.url.endsWith('/v1/workouts') && c.method === 'POST');
  assert.equal(posted.json.workout.exercises.length, 2);
  assert.equal(posted.json.workout.exercises[1].exercise_template_id, 'CUSTOM01');
  assert.equal(posted.json.workout.start_time, new Date(NOW).toISOString());

  // The next workout with the same custom exercise reuses the template.
  hub.onStateWrite('u1', { workouts: [workout()] }, { workouts: [workout(), workout({ id: 'w2' })], ...doc });
  await hub._outbox().run();
  assert.equal(net.calls.filter(c => c.url.endsWith('/v1/exercise_templates')).length, 1);
  assert.equal(net.calls.filter(c => c.url.endsWith('/v1/workouts') && c.method === 'POST').length, 2);
  hub.stop();
});
