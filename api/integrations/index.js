/* Integrations (v1.4.4): the hub that ties providers, the connection store and the outbox
 * together. server.js creates one, hands its routes the session helpers, and calls
 * onStateWrite after every successful PUT /api/data.
 *
 * Off unless the admin names providers: INTEGRATIONS=webhook (comma-separated, more to come).
 * With it unset nothing here runs, nothing is written, and /api/config says nothing, so the app
 * looks exactly as it did.
 *
 * A provider is a plain object (providers/webhook.js is the first):
 *
 *   id, kind ('webhook' | 'apikey' | 'oauth'), category, events: [types it can receive]
 *   env: [names of the env vars it needs], configured(env) -> whether they are all there
 *   max: connections per profile
 *   rate / connRate: { capacity, refillMs } token buckets, per instance and per connection
 *   connect(input) -> { label, events, info, secrets, reveal }   validate a form, say what to store
 *   update(input) -> patch                                       label / events / paused
 *   deliver(job, reveal) -> { ok, retry, retryAfterMs, gone, status, ms, code, msg }
 *
 * The OAuth kind (Strava, providers/strava.js) adds authorizeUrl({ state, redirectUri }) and
 * exchange(query, { tz }) for the oauthStart / oauthCallback pair below, refreshes its own tokens
 * inside deliver (keep(name, value) reseals a secret), and may have:
 *   accepts(ev) -> whether an event is one for it at all
 *   payload(ev, doc, conn) -> its own job payload instead of the webhook envelope (null: skip)
 *   pull(input, reveal, keep) -> what it reads back for the app (Strava: runs and walks)
 *   revoke(reveal) -> told on Disconnect, best effort */
import path from 'node:path';
import { createStore } from './store.js';
import { createOutbox, createBuckets } from './outbox.js';
import { deriveKey, newId } from './crypto.js';
import { detectEvents, eventData, envelope, testData, EVENTS } from './events.js';
import { webhookProvider } from './providers/webhook.js';
import { stravaProvider } from './providers/strava.js';
import { hevyProvider } from './providers/hevy.js';
import crypto from 'node:crypto';

const on = v => /^(1|true|yes|on)$/i.test(String(v || ''));

/** The provider ids an admin switched on, known ones only. */
export function enabledIds(env, known) {
  const ids = String(env.INTEGRATIONS || '').split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
  const out = [];
  for (const id of ids) {
    if (!known.includes(id)) { console.warn(`INTEGRATIONS: "${id.slice(0, 30)}" is not an integration this server has, ignored`); continue; }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export const OAUTH_CALLBACK = '/api/integrations/oauth/callback';
export const OAUTH_STATE_MS = 15 * 60_000;

export function createIntegrations({ dataDir, secret, env = process.env, now = Date.now, transport = null, fetchImpl = null, version = 'dev', origin = env.ORIGIN || 'http://localhost:8080' }) {
  const allowLan = on(env.INTEGRATIONS_ALLOW_LAN);
  const all = { webhook: webhookProvider({ allowLan, transport, version }), strava: stravaProvider({ env, fetchImpl, now }), hevy: hevyProvider({ fetchImpl, now }) };
  const base = String(origin).replace(/\/+$/, '');
  const redirectUri = base + OAUTH_CALLBACK;
  const ids = enabledIds(env, Object.keys(all)).filter(id => {
    if (all[id].configured(env)) return true;
    console.warn(`INTEGRATIONS: ${id} needs ${all[id].env.join(', ')}; left off`);
    return false;
  });
  const providers = Object.fromEntries(ids.map(id => [id, all[id]]));
  const active = ids.length > 0;

  // Nothing is created on disk for an instance that never turned this on.
  const dir = path.join(dataDir, 'integrations');
  let store = null, outbox = null;
  const ensure = () => {
    if (store) return;
    const key = deriveKey(secret);
    store = createStore({ dir, key, now });
    outbox = createOutbox({
      file: path.join(dir, 'outbox.json'), now,
      deliver: job => {
        const p = providers[job.provider];
        const rec = store.get(job.uid, job.conn);
        if (!p || !rec) return { ok: false, retry: false, code: 'gone', msg: 'Disconnected.' };
        if (rec.paused) return { defer: 3600_000 };
        return p.deliver(job, name => store.reveal(job.uid, rec, name), keeper(job.uid, job.conn));
      },
      rateOf: job => {
        const p = providers[job.provider];
        if (!p) return [];
        return [{ key: 'p:' + p.id, ...p.rate }, ...(p.connRate ? [{ key: 'c:' + job.conn, ...p.connRate }] : [])];
      },
      onSettled: (job, res, { final }) => settle(job.uid, job.conn, job.ev, res, final),
    });
  };
  if (active) ensure();

  // A provider renewing its own secret (an OAuth token refreshed mid-delivery) seals it back.
  const keeper = (uid, id) => (name, value) => store.update(uid, id, r => { r.secrets = { ...r.secrets, [name]: store.seal(uid, id, name, value) }; });

  // The OAuth state: who asked, for what, until when, signed, and good for one callback.
  const usedStates = new Map();
  const stateKey = () => crypto.createHmac('sha256', deriveKey(secret)).update('oauth-state').digest();
  const signState = obj => {
    const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
    return body + '.' + crypto.createHmac('sha256', stateKey()).update(body).digest('base64url');
  };
  const readState = raw => {
    const [body, mac] = String(raw || '').split('.');
    if (!body || !mac) return null;
    const want = crypto.createHmac('sha256', stateKey()).update(body).digest();
    const got = Buffer.from(mac, 'base64url');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  };

  // What a person may do per minute: connect, change and test.
  const userActs = createBuckets({ now });
  const userLimit = (uid, what) => {
    const wait = userActs.take(what + ':' + uid, what === 'test' ? { capacity: 6, refillMs: 10_000 } : { capacity: 20, refillMs: 3000 });
    if (wait) throw Object.assign(new Error('slow down a little'), { status: 429, code: 'rate', retryAfter: Math.ceil(wait / 1000) });
  };

  function settle(uid, id, ev, res, final) {
    store.update(uid, id, r => {
      r.log = [...r.log, { at: now(), ev, ok: !!res?.ok, status: res?.status, ms: res?.ms, msg: res?.ok ? '' : res?.msg }];
      if (res?.ok) { r.status = 'ok'; r.failures = 0; r.lastOk = now(); r.lastError = null; return; }
      r.failures = (r.failures || 0) + 1;
      r.lastError = { at: now(), msg: res?.msg || 'Delivery failed.', code: res?.code };
      if (final || res?.gone) r.status = 'attention';
      if (res?.gone) r.paused = true;
    });
  }

  const fail = (status, message, code) => { throw Object.assign(new Error(message), { status, code }); };
  const off = () => fail(404, 'integrations are off on this server', 'off');
  const own = (uid, id) => {
    const rec = typeof id === 'string' ? store.get(uid, id) : null;
    if (!rec || !providers[rec.provider]) fail(404, 'no such connection', 'missing');
    return rec;
  };

  /** A connection as the app gets it: never a secret, never the full URL. */
  function view(uid, rec) {
    const sealed = Object.keys(rec.secrets).length > 0 && Object.keys(rec.secrets).some(k => store.reveal(uid, rec, k) == null);
    const counts = outbox.counts(uid, rec.id);
    return {
      id: rec.id, provider: rec.provider, label: rec.label, events: rec.events, paused: rec.paused,
      status: sealed || rec.status === 'attention' ? 'attention' : rec.paused ? 'paused' : 'connected',
      info: rec.info, createdAt: rec.createdAt, lastOk: rec.lastOk,
      lastError: sealed ? { at: rec.updatedAt, msg: 'Its settings cannot be read any more. Add it again.', code: 'sealed' } : rec.lastError,
      failures: rec.failures, queued: counts.queued, failed: counts.failed,
    };
  }

  const hub = {
    active,
    allowLan,
    ids,
    /** For /api/config: which integrations this server offers, or null for none. */
    publicConfig: () => (active ? { providers: ids, ...(allowLan ? { lan: true } : {}) } : null),

    describe(uid) {
      if (!active) return { providers: [], connections: [] };
      return {
        providers: ids.map(id => ({ id, kind: providers[id].kind, ...(providers[id].kind === 'oauth' ? { redirectUri } : {}), category: providers[id].category, events: providers[id].events, max: providers[id].max, ...(id === 'webhook' && allowLan ? { lan: true } : {}) })),
        connections: store.list(uid).filter(r => providers[r.provider]).map(r => view(uid, r)),
      };
    },

    connect(uid, providerId, input) {
      if (!active) off();
      const p = providers[providerId];
      if (!p) fail(404, 'no such integration', 'missing');
      if (p.kind === 'oauth') fail(400, 'this one connects through its own sign-in page', 'oauth');
      userLimit(uid, 'act');
      if (store.list(uid).filter(r => r.provider === p.id).length >= p.max) fail(409, `at most ${p.max} of these per profile`, 'too-many');
      const made = p.connect(input || {});
      const id = newId('c');
      const secrets = Object.fromEntries(Object.entries(made.secrets || {}).map(([k, v]) => [k, store.seal(uid, id, k, v)]));
      const rec = store.add(uid, { id, provider: p.id, label: made.label, events: made.events, info: made.info, secrets, log: [{ at: now(), ev: 'connected', ok: true }] });
      return { connection: view(uid, rec), ...(made.reveal ? { reveal: made.reveal } : {}) };
    },

    /** connect, after the provider checked the input with its service (an API key that works). */
    async connectChecked(uid, providerId, input) {
      if (!active) off();
      const p = providers[providerId];
      if (!p) fail(404, 'no such integration', 'missing');
      if (p.verify) {
        userLimit(uid, 'act');
        await p.verify(input || {});
      }
      // One per profile (max 1): connecting again with a new key replaces the old connection.
      if (p.max === 1 && p.kind === 'apikey') for (const old of store.list(uid).filter(r => r.provider === p.id)) { store.remove(uid, old.id); outbox.dropConnection(uid, old.id); }
      return hub.connect(uid, providerId, input);
    },

    update(uid, id, input) {
      if (!active) off();
      const rec = own(uid, id);
      userLimit(uid, 'act');
      const patch = providers[rec.provider].update ? providers[rec.provider].update(input || {}) : {};
      const next = store.update(uid, id, r => {
        Object.assign(r, patch);
        // Switching a paused one back on is also the user saying "I fixed it".
        if (patch.paused === false) { r.status = 'ok'; r.failures = 0; }
      });
      return { connection: view(uid, next) };
    },

    /** Step one of an OAuth connection: the provider's page to send the person to. */
    oauthStart(uid, providerId, input = {}) {
      if (!active) off();
      const p = providers[providerId];
      if (!p || p.kind !== 'oauth') fail(404, 'no such integration', 'missing');
      userLimit(uid, 'act');
      const tz = typeof input.tz === 'string' ? input.tz.slice(0, 60) : '';
      const back = input.back === 'app' ? 'app' : 'web';
      const state = signState({ u: uid, p: p.id, tz, b: back, x: now() + OAUTH_STATE_MS, n: newId('n') });
      return { url: p.authorizeUrl({ state, redirectUri }), redirectUri };
    },

    /** Step two: the provider sent the person back with a code (or a refusal). Answers where to
     *  send them now; never throws for something the person did, the page they land on says it. */
    async oauthCallback(query) {
      const back = (ok, provider, why) => base + '/#/settings/integrations?' + new URLSearchParams({ [provider || 'oauth']: ok ? 'connected' : 'error', ...(why ? { why: String(why).slice(0, 160) } : {}) });
      if (!active) return back(false, null, 'Integrações desligadas neste servidor.');
      const st = readState(query.state);
      if (!st || typeof st.u !== 'string' || !providers[st.p]) return back(false, null, 'Link inválido. Tente conectar de novo.');
      const p = providers[st.p];
      if (st.x < now()) return back(false, p.id, 'O link expirou. Tente conectar de novo.');
      if (usedStates.has(st.n)) return back(false, p.id, 'Este link já foi usado.');
      for (const [k, x] of usedStates) if (x < now()) usedStates.delete(k);
      usedStates.set(st.n, st.x);
      if (query.error || !query.code) return back(false, p.id, query.error === 'access_denied' ? 'Você cancelou no ' + (p.id === 'strava' ? 'Strava' : p.id) + '.' : 'Nada foi autorizado.');
      let made;
      try { made = await p.exchange({ code: query.code, scope: query.scope }, { tz: st.tz }); }
      catch (e) { return back(false, p.id, e?.message || 'Não foi possível conectar.'); }
      // One per profile for an OAuth provider: connecting again replaces the old connection.
      for (const old of store.list(st.u).filter(r => r.provider === p.id)) { store.remove(st.u, old.id); outbox.dropConnection(st.u, old.id); }
      const id = newId('c');
      const secrets = Object.fromEntries(Object.entries(made.secrets || {}).map(([k, v]) => [k, store.seal(st.u, id, k, v)]));
      store.add(st.u, { id, provider: p.id, label: made.label, events: made.events, info: made.info, secrets, log: [{ at: now(), ev: 'connected', ok: true }] });
      return back(true, p.id);
    },

    /** What an OAuth provider reads back for the app (Strava: runs, walks, rides since a time). */
    async pull(uid, providerId, input = {}) {
      if (!active) off();
      const p = providers[providerId];
      if (!p?.pull) fail(404, 'no such integration', 'missing');
      const rec = store.list(uid).find(r => r.provider === p.id);
      if (!rec) fail(404, 'not connected', 'missing');
      userLimit(uid, 'act');
      const out = await p.pull(input, name => store.reveal(uid, rec, name), keeper(uid, rec.id));
      if (out.error) {
        if (out.error.gone) store.update(uid, rec.id, r => { r.status = 'attention'; r.lastError = { at: now(), msg: out.error.msg, code: out.error.code }; });
        fail(out.error.gone ? 409 : 502, out.error.msg || 'Strava did not answer.', out.error.code || 'upstream');
      }
      return out;
    },

    disconnect(uid, id) {
      if (!active) off();
      const rec = own(uid, id);
      const p = providers[rec.provider];
      if (p.revoke) Promise.resolve(p.revoke(name => store.reveal(uid, rec, name))).catch(() => {});
      store.remove(uid, id);
      outbox.dropConnection(uid, id);
      return { ok: true, provider: rec.provider, label: rec.label };
    },

    /** "Send test event": straight to the receiver, not through the outbox, answered at once. */
    async test(uid, id, type) {
      if (!active) off();
      const rec = own(uid, id);
      userLimit(uid, 'test');
      const ev = EVENTS.includes(type) ? type : rec.events[0] || 'workout.finished';
      const job = { id: newId('evt'), uid, conn: id, provider: rec.provider, ev: 'test', payload: envelope({ id: newId('evt'), type: ev, data: testData(ev, now()), at: now(), test: true }) };
      const res = await providers[rec.provider].deliver(job, name => store.reveal(uid, rec, name), keeper(uid, id));
      settle(uid, id, 'test', res, !res.ok && !res.retry);
      return { ok: !!res.ok, status: res.status ?? null, ms: res.ms ?? null, msg: res.ok ? null : res.msg, connection: view(uid, store.get(uid, id)) };
    },

    /** The Retry button: failed deliveries go back into the queue and are sent now. */
    async retry(uid, id) {
      if (!active) off();
      own(uid, id);
      userLimit(uid, 'act');
      const n = outbox.retry(uid, id);
      store.update(uid, id, r => { if (r.status === 'attention') { r.status = 'ok'; r.failures = 0; } });
      await outbox.run();
      return { requeued: n, connection: view(uid, store.get(uid, id)) };
    },

    log(uid, id) {
      if (!active) off();
      const rec = own(uid, id);
      return { log: [...rec.log].reverse(), ...outbox.counts(uid, id) };
    },

    /** After a stored PUT /api/data: queue what the profile's connections asked to hear about. */
    onStateWrite(uid, prev, next) {
      if (!active || !store.has(uid)) return 0;
      // Settings → Modules: Integrations off pauses every connection (nothing is queued meanwhile,
      // nothing is disconnected). Switched back on, the next new event goes out as usual.
      if (next?.modules?.integrations === false) return 0;
      const conns = store.list(uid).filter(r => providers[r.provider] && !r.paused);
      if (!conns.length) return 0;
      const evs = detectEvents(prev, next, { now: now() });
      let n = 0;
      for (const ev of evs) {
        for (const c of conns) {
          if (!c.events.includes(ev.type) || ev.at < c.createdAt) continue;
          const p = providers[c.provider];
          if (p.accepts && !p.accepts(ev)) continue;
          const eid = newId('evt');
          const payload = p.payload ? p.payload(ev, next, c) : envelope({ id: eid, type: ev.type, data: eventData(ev, next), at: ev.at });
          if (!payload) continue;
          const r = outbox.enqueue({
            id: eid, key: `${c.provider}:${uid}:${c.id}:${ev.type}:${ev.entity}`, uid, conn: c.id, provider: c.provider, ev: ev.type,
            payload,
          });
          if (r === 'queued') n++;
          else if (r === 'full') settle(uid, c.id, ev.type, { ok: false, msg: 'Too much waiting to be sent, this one was skipped.' }, false);
        }
      }
      return n;
    },

    removeUser(uid) {
      if (!store) return;
      store.removeUser(uid);
      outbox.dropUser(uid);
    },

    start(everyMs) { if (active) outbox.start(everyMs); },
    stop() { outbox?.stop(); },
    // For the tests.
    _outbox: () => outbox,
    _store: () => store,
  };
  return hub;
}
