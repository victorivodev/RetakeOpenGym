import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest, buildMessages, normalize, analyzeMeal, takeQuota, isEnabled, providerOf, DEFAULT_MODELS } from '../meals/analyze.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

test('parseRequest wants a photo or a description', () => {
  assert.ok(parseRequest({}).error);
  assert.ok(parseRequest({ text: '   ' }).error);
  assert.ok(parseRequest({ image: 'http://x/y.png' }).error);
  assert.ok(parseRequest({ image: 'data:image/svg+xml;base64,AAAA' }).error);
  const r = parseRequest({ text: ' 2 ovos ', image: PNG, lang: 'xx"; drop' });
  assert.equal(r.text, '2 ovos');
  assert.equal(r.image.mediaType, 'image/png');
  assert.equal(r.lang, 'pt-BR');
});

test('buildMessages puts the image before the text', () => {
  const m = buildMessages(parseRequest({ text: 'arroz', image: PNG, lang: 'en' }));
  assert.equal(m[0].content[0].type, 'image');
  assert.match(m[0].content[1].text, /Language: en/);
});

test('normalize bounds numbers and drops nameless items', () => {
  const out = normalize({ title: 'x', items: [{ name: 'Arroz', grams: '120', kcal: -5, protein: 3, carbs: 34, fat: 0.3, fiber: 1, confidence: 7 }, { name: '' }] });
  assert.equal(out.items.length, 1);
  assert.deepEqual(out.items[0], { name: 'Arroz', grams: 120, kcal: 0, protein: 3, carbs: 34, fat: 0.3, fiber: 1, confidence: 1 });
});

test('analyzeMeal sends structured-output params and reads the JSON back', async () => {
  let sent;
  const create = async p => { sent = p; return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ title: 'Ovos', notes: '', items: [{ name: 'Ovo mexido', grams: 100, kcal: 150, protein: 10, carbs: 1, fat: 11, fiber: 0, confidence: 0.8 }] }) }] }; };
  const r = await analyzeMeal(parseRequest({ text: '2 ovos' }), { env: {}, provider: 'anthropic', create });
  assert.equal(sent.model, DEFAULT_MODELS.anthropic);
  assert.equal(sent.output_config.format.type, 'json_schema');
  assert.equal(sent.fallbacks, 'default');
  assert.ok(r.ok);
  assert.equal(r.meal.items[0].name, 'Ovo mexido');
});

test('analyzeMeal maps refusals and failures to errors', async () => {
  const provider = 'anthropic';
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { provider, create: async () => ({ stop_reason: 'refusal', content: [] }) })).status, 422);
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { provider, create: async () => { throw Object.assign(new Error('rl'), { status: 429 }); } })).status, 429);
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { provider, create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }) })).status, 502);
});

test('takeQuota caps per user per day', () => {
  const env = { MEAL_AI_DAILY_CAP: '2' };
  const day = new Date('2026-11-10T12:00:00Z');
  assert.ok(takeQuota('u1', env, day));
  assert.ok(takeQuota('u1', env, day));
  assert.equal(takeQuota('u1', env, day), false);
  assert.ok(takeQuota('u2', env, day));
  assert.ok(takeQuota('u1', env, new Date('2026-11-11T12:00:00Z')));
});

test('the provider follows the keys, Gemini first', () => {
  assert.equal(isEnabled({}), false);
  assert.equal(providerOf({ ANTHROPIC_API_KEY: 'sk-ant-x' }), 'anthropic');
  assert.equal(providerOf({ GEMINI_API_KEY: 'AIza', ANTHROPIC_API_KEY: 'sk-ant-x' }), 'gemini');
  assert.equal(providerOf({ GEMINI_API_KEY: 'AIza', ANTHROPIC_API_KEY: 'sk-ant-x', MEAL_AI_PROVIDER: 'anthropic' }), 'anthropic');
  assert.equal(providerOf({ GEMINI_API_KEY: ' ', MEAL_AI_PROVIDER: 'gemini' }), null);
});

test('Gemini gets the photo inline, the schema, and the JSON back', async () => {
  let sent;
  const create = async p => { sent = p; return { candidates: [{ finishReason: 'STOP' }], text: JSON.stringify({ title: 'Prato', notes: '', items: [{ name: 'Arroz', grams: 150, kcal: 192, protein: 3.8, carbs: 42, fat: 0.3, fiber: 2, confidence: 0.8 }] }) }; };
  const r = await analyzeMeal(parseRequest({ text: 'arroz', image: PNG }), { env: {}, provider: 'gemini', create });
  assert.equal(sent.model, DEFAULT_MODELS.gemini);
  assert.equal(sent.contents[0].parts[0].inlineData.mimeType, 'image/png');
  assert.match(sent.contents[0].parts[1].text, /arroz/);
  assert.equal(sent.config.responseMimeType, 'application/json');
  assert.ok(sent.config.responseJsonSchema.properties.items);
  assert.ok(r.ok);
  assert.equal(r.meal.items[0].name, 'Arroz');
});

test('Gemini blocks and cut-offs become errors', async () => {
  const provider = 'gemini';
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { provider, create: async () => ({ promptFeedback: { blockReason: 'SAFETY' } }) })).status, 422);
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { provider, create: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS' }], text: '{' }) })).status, 502);
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { provider, create: async () => { throw Object.assign(new Error('q'), { status: 429 }); } })).status, 429);
});

test('keys go to the Gemini API first unless GEMINI_BACKEND pins Vertex', async () => {
  const { geminiBackendFor } = await import('../meals/analyze.js');
  assert.equal(geminiBackendFor({ GEMINI_API_KEY: 'AIzaSyX' }), 'gemini');
  assert.equal(geminiBackendFor({ GEMINI_API_KEY: 'AQ.Ab8RN6L_x' }), 'gemini');
  assert.equal(geminiBackendFor({ GEMINI_API_KEY: 'AQ.x', GEMINI_BACKEND: 'vertex' }), 'vertex');
});

test('a busy Gemini model falls through to the next one', async () => {
  const tried = [];
  const create = async p => {
    tried.push(p.model);
    if (tried.length === 1) throw Object.assign(new Error('high demand'), { status: 503 });
    return { candidates: [{ finishReason: 'STOP' }], text: JSON.stringify({ title: 'x', notes: '', items: [{ name: 'Ovo', grams: 50, kcal: 70, protein: 6, carbs: 0, fat: 5, fiber: 0, confidence: 0.9 }] }) };
  };
  const list = async () => ['gemini-3.6-flash', DEFAULT_MODELS.gemini];
  const r = await analyzeMeal(parseRequest({ text: 'ovo' }), { env: {}, provider: 'gemini', create, list });
  assert.ok(r.ok);
  assert.deepEqual(tried, [DEFAULT_MODELS.gemini, 'gemini-3.6-flash']);
  const all = await analyzeMeal(parseRequest({ text: 'ovo' }), { env: {}, provider: 'gemini', list, create: async () => { throw Object.assign(new Error('busy'), { status: 503 }); } });
  assert.equal(all.status, 429);
});

test('the fallback list is the key\'s Flash models, newest first, lite last', async () => {
  const { pickFlashModels } = await import('../meals/analyze.js');
  assert.deepEqual(pickFlashModels(['models/gemini-2.5-flash', 'models/gemini-3.6-flash', 'models/gemini-3.8-flash-tts', 'models/gemini-3.5-flash-lite', 'models/gemini-2.5-pro', 'models/gemini-3.10-flash']),
    ['gemini-3.10-flash', 'gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-3.5-flash-lite']);
});

test('gemini: thinks little, and says why it failed', async () => {
  const { geminiThinking } = await import('../meals/analyze.js');
  assert.deepEqual(geminiThinking('gemini-3.8-flash'), { thinkingLevel: 'LOW' });
  assert.deepEqual(geminiThinking('gemini-2.5-flash'), { thinkingBudget: 512 });
  assert.equal(geminiThinking('gemma-4'), undefined);
  const provider = 'gemini';
  const env = { GEMINI_API_KEY: 'k' };
  const seen = [];
  const ok = await analyzeMeal(parseRequest({ text: 'x' }), { env, provider, list: async () => [], create: async p => {
    seen.push(p.config.thinkingConfig)
    if (seen.length === 1) throw Object.assign(new Error('thinking_level is not supported'), { status: 400 });
    return { candidates: [{ finishReason: 'STOP' }], text: JSON.stringify({ title: 't', notes: '', items: [{ name: 'Banana', grams: 70, kcal: 70, protein: 1, carbs: 18, fat: 0, fiber: 2, confidence: 0.9 }] }) };
  } });
  assert.equal(ok.ok, true);
  assert.deepEqual(seen, [{ thinkingLevel: 'LOW' }, undefined]);
  const err = st => async () => { throw Object.assign(new Error('API key not valid'), { status: st }); };
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { env, provider, list: async () => [], create: err(400) })).code, 'auth');
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { env, provider, list: async () => [], create: err(403) })).code, 'auth');
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { env, provider, list: async () => [], create: err(404) })).code, 'model');
  assert.equal((await analyzeMeal(parseRequest({ text: 'x' }), { env, provider, create: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS' }], text: '{' }) })).code, 'cut');
});
