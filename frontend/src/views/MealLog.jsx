// Retake Gym — log or edit one meal, built to be quick:
//  - search the food table (TACO plus the person's own foods, lib/food-search.js) and tap to add
//    it at a household portion ("1 unidade", "1 concha"), then step the portion with − and +;
//  - one tap on a recent meal, a favourite or a most-used food;
//  - with the server's meal AI on (GET /api/config `meal_ai`), a photo of the plate is analysed
//    as soon as it is taken (POST /api/meals/analyze), or a description is;
//  - by hand, for anything else. Every item can be corrected before saving.
import { useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, getLang } from '../lib/i18n.js'
import { api } from '../lib/api.js'
import { fmtNum, todayISO, uid } from '../lib/format.js'
import { MEAL_SLOTS, cleanItem, scaleItem, sumMacros } from '../lib/nutrition.js'
import {
  builtInFood, itemFromFood, myFoods, favFoods, favEntry, searchFoods, recentMeals
} from '../lib/food-search.js'
import Icon from '../components/Icon.jsx'
import { slotName } from './Diet.jsx'
import { Button, NumberField, Stepper } from '../components/ui.jsx'

const toast = m => useUI.getState().toast(m)

/** The slot a meal logged now most likely belongs to. */
export function slotForHour(h) {
  if (h < 10) return 'breakfast'
  if (h < 15) return 'lunch'
  if (h < 18) return 'snack'
  if (h < 22) return 'dinner'
  return 'supper'
}

/** A picked photo shrunk to at most `max` px on its long side, as a JPEG data URL. */
export function shrinkPhoto(file, max = 1024) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')) }
    img.src = url
  })
}

// What the server's refusal means for the person, in their language; never its raw JSON.
export function mealAIError(e) {
  const code = e?.data?.code
  if (code === 'cap') return t('You reached today’s limit of AI meal analyses. Add the food by hand.')
  if (code === 'off') return t('The meal AI is not set up on this server.')
  if (code === 'invalid') return t('Send a photo or a short description of the meal.')
  // What the server owner has to fix, said plainly: these are the only way to see it from the app.
  if (code === 'auth') return t('The meal AI refused the server’s key. Check GEMINI_API_KEY in the server’s .env.')
  if (code === 'model') return t('The meal AI model set on the server does not exist. Clear MEAL_AI_MODEL in the server’s .env.')
  if (code === 'cut') return t('The meal AI answer came back cut off. Try again.')
  if (code === 'busy') return t('The meal AI is busy or used up today’s free quota. Try again in a few minutes.')
  if (e?.status === 429) return t('The meal AI is busy right now. Try again in a minute.')
  if (e?.status === 422) return t('The AI could not analyse this. Try another photo or describe the meal.')
  if (e?.status === 413) return t('That photo is too large.')
  return t('The meal AI could not be reached. Try again or add the food by hand.')
}

const macroLine = it => `${fmtNum(Math.round(it.kcal || 0))} kcal · P ${fmtNum(Math.round(it.protein || 0))} · C ${fmtNum(Math.round(it.carbs || 0))} · G ${fmtNum(Math.round(it.fat || 0))}`

// The portions an item can be counted in: the food's household measures, if it has any.
const portionsFor = item => builtInFood(item.ref)?.portions || []

/** An item at a new weight: exact from the table when it came from there, else by its density. */
export function regram(item, grams) {
  const g = Math.max(0, Math.round(grams || 0))
  const food = builtInFood(item.ref)
  if (food && g > 0) return { ...itemFromFood(food, g), name: item.name, unit: item.unit }
  if (item.grams > 0 && g > 0) return scaleItem(item, g)
  return { ...item, grams: g }
}

function ItemRow({ item, onChange, onRemove }) {
  const low = item.confidence != null && item.confidence < 0.5
  const [edit, setEdit] = useState(!item.ref && !(item.kcal > 0))
  const portions = portionsFor(item)
  const unit = portions.find(p => p.label === item.unit)
  const field = (key, label, unitTxt, tone) => <label className={'meal-num meal-num-' + tone}>
    <span className="meal-num-l">{label}</span>
    <span className="meal-num-v">
      <NumberField value={item[key]} nullable onChange={v => onChange({ ...item, [key]: v || 0 })} />
      <i>{unitTxt}</i>
    </span>
  </label>
  return <div className="meal-item">
    <div className="meal-item-top">
      <input className="meal-item-name" value={item.name} maxLength={80} placeholder={t('Food')}
        onChange={e => onChange({ ...item, name: e.target.value })} />
      <button className="iconbtn meal-item-del" onClick={onRemove} aria-label={t('Remove')}><Icon name="trash" /></button>
    </div>
    <div className="meal-item-portion">
      {unit
        ? <Stepper value={Math.round((item.grams / unit.g) * 100) / 100} step={0.5} min={0.5} max={50} ariaLabel={t('Portion')}
          onChange={q => onChange(regram(item, q * unit.g))} />
        : <Stepper value={item.grams} step={10} min={0} max={5000} decimal={false} unit="g" ariaLabel={t('Grams')}
          onChange={g => onChange(regram(item, g))} />}
      {portions.length > 0 && <select className="meal-unit" value={item.unit || ''} aria-label={t('Portion')}
        onChange={e => {
          const p = portions.find(x => x.label === e.target.value)
          onChange(p ? { ...regram(item, p.g), unit: p.label } : { ...item, unit: undefined })
        }}>
        <option value="">{t('grams')}</option>
        {portions.map(p => <option key={p.label} value={p.label}>{p.label} ({fmtNum(p.g)} g)</option>)}
      </select>}
      {unit && <span className="small muted">{fmtNum(item.grams)} g</span>}
    </div>
    <button className="meal-item-macros small" onClick={() => setEdit(e => !e)} aria-expanded={edit}>
      <span>{macroLine(item)}</span><Icon name={edit ? 'chevronUp' : 'pencil'} />
    </button>
    {edit && <div className="meal-item-nums">
      {field('kcal', 'kcal', '', 'kcal')}
      {field('protein', 'P', 'g', 'p')}
      {field('carbs', 'C', 'g', 'c')}
      {field('fat', 'G', 'g', 'f')}
    </div>}
    {low && <div className="small meal-item-warn">{t('Not sure about this one: check the portion.')}</div>}
  </div>
}

// One food in the search results and the quick lists: tap to add, star to keep as a favourite.
function FoodRow({ food, fav, onAdd, onFav }) {
  const p = food.portions?.[0]
  const g = food.lastGrams || p?.g || 100
  const kcal = Math.round((food.kcal * g) / 100)
  const portion = food.lastGrams ? `${fmtNum(g)} g` : p ? `${p.label} (${fmtNum(p.g)} g)` : '100 g'
  return <div className="food-row">
    <button className="food-row-b" onClick={() => onAdd(food)}>
      <span className="food-row-n">{food.name}</span>
      <span className="small muted">{fmtNum(kcal)} kcal · {portion}</span>
    </button>
    <button className={'iconbtn food-fav' + (fav ? ' on' : '')} onClick={() => onFav(food)}
      aria-label={fav ? t('Remove from favourites') : t('Add to favourites')} aria-pressed={fav}>
      <Icon name={fav ? 'starFill' : 'star'} />
    </button>
    <button className="iconbtn food-add" onClick={() => onAdd(food)} aria-label={t('Add')}><Icon name="plus" /></button>
  </div>
}

function MealLog({ meal, date, slot, close }) {
  const aiOn = !!useStore(s => s.config)?.meal_ai
  const allMeals = useStore(s => s.S.meals)
  const favMap = useStore(s => s.S.foodFavs)
  const [items, setItems] = useState(() => (meal?.items || []).map(i => ({ ...i })))
  const [title, setTitle] = useState(meal?.title || '')
  const [mealSlot, setSlot] = useState(meal?.slot || slot || slotForHour(new Date().getHours()))
  const [text, setText] = useState('')
  const [photo, setPhoto] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notes, setNotes] = useState('')
  const [source, setSource] = useState(meal?.source || 'manual')
  const [q, setQ] = useState('')
  const fileRef = useRef(null)

  const mine = useMemo(() => myFoods(allMeals), [allMeals])
  const favs = useMemo(() => favFoods(favMap), [favMap])
  const favKeys = useMemo(() => new Set(favs.map(f => f.key)), [favs])
  const results = useMemo(() => searchFoods(q, { mine, favs, limit: 25 }), [q, mine, favs])
  const recent = useMemo(() => (meal ? [] : recentMeals(allMeals, { slot: mealSlot, limit: 4 })), [allMeals, mealSlot, meal])
  const usual = useMemo(() => mine.filter(f => !favKeys.has(f.key)).slice(0, 6), [mine, favKeys])

  const addFood = food => {
    const it = itemFromFood(food, food.lastGrams)
    const p = !food.lastGrams && food.portions?.[0]
    setItems(list => [...list, p ? { ...it, unit: p.label } : it])
    setQ('')
  }
  const toggleFav = food => useStore.getState().update(s => {
    s.foodFavs = s.foodFavs || {}
    s.foodFavs[food.key] = favKeys.has(food.key) ? { _ts: Date.now(), gone: true } : favEntry(food)
  })
  const repeat = m => {
    setItems(list => [...list, ...m.items.map(i => ({ ...i }))])
    if (!title && m.title) setTitle(m.title)
    if (!items.length) setSource('repeat')
  }

  const analyse = async (img = photo) => {
    if (!img && !text.trim()) { toast(t('Add a photo or describe the meal')); return }
    setBusy(true)
    try {
      const r = await api('/api/meals/analyze', {
        method: 'POST', timeout: 90000,
        body: JSON.stringify({ text: text.trim() || undefined, image: img || undefined, lang: getLang() })
      })
      const got = (r.items || []).map(cleanItem).filter(Boolean)
      if (!got.length) { toast(r.notes || t('No food found. Try another photo or describe it.')); return }
      setItems(list => [...list, ...got])
      if (!title && r.title) setTitle(r.title)
      setNotes(r.notes || '')
      setSource(img ? 'ai-photo' : 'ai-text')
      setPhoto(null); setText('')
    } catch (e) {
      toast(mealAIError(e))
    } finally { setBusy(false) }
  }

  // A photo is analysed as soon as it is taken: one tap from the plate to the foods.
  const pick = async e => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    let img
    try { img = await shrinkPhoto(f) } catch { toast(t('Could not read that photo')); return }
    setPhoto(img)
    analyse(img)
  }

  const addManual = name => setItems(list => [...list, { name: name || '', grams: 100, kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }])

  const save = () => {
    const clean = items.map(cleanItem).filter(Boolean)
    if (!clean.length) { toast(t('Add at least one food')); return }
    const id = meal?.id || uid()
    const now = Date.now()
    useStore.getState().update(s => {
      s.meals = s.meals || {}
      s.meals[id] = {
        id, date: meal?.date || date || todayISO(), slot: mealSlot, title: title.trim().slice(0, 120),
        items: clean, source, at: meal?.at || now, _ts: now
      }
    })
    close()
    toast(t('Meal saved'))
  }

  const tot = sumMacros(items)

  return <div className="meal-log">
    <h3>{meal ? t('Edit meal') : t('Log a meal')}</h3>
    <div className="meal-slots" role="group" aria-label={t('Meal')}>
      {MEAL_SLOTS.map(s => <button key={s} className={s === mealSlot ? 'on' : ''} aria-pressed={s === mealSlot}
        onClick={() => setSlot(s)}>{slotName(s)}</button>)}
    </div>

    {aiOn && <div className="card meal-ai">
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={pick} />
      <button className="meal-ai-photo" onClick={() => fileRef.current?.click()} disabled={busy}>
        <Icon name={busy ? 'sparkles' : 'camera'} />
        <span><b>{busy ? t('Analysing…') : t('Photo of the plate')}</b>
          <span className="small">{t('The AI finds the foods and the portions')}</span></span>
      </button>
      {photo && <div className="meal-photo"><img src={photo} alt="" />{!busy && <button className="iconbtn" onClick={() => setPhoto(null)} aria-label={t('Remove photo')}><Icon name="trash" /></button>}</div>}
      <div className="meal-ai-text">
        <input className="input" maxLength={1000} value={text} onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && text.trim()) analyse() }}
          placeholder={t('Or describe it: 2 eggs, a bread roll and a coffee')} />
        <button className="iconbtn" onClick={() => analyse()} disabled={busy || (!text.trim() && !photo)} aria-label={t('Analyse')}><Icon name="sparkles" /></button>
      </div>
      {notes && <div className="small muted" style={{ marginTop: 8 }}>{notes}</div>}
    </div>}

    {items.length > 0 && <div className="meal-items">
      {items.map((it, i) => <ItemRow key={i} item={it}
        onChange={next => setItems(list => list.map((x, j) => (j === i ? next : x)))}
        onRemove={() => setItems(list => list.filter((_, j) => j !== i))} />)}
      <input className="input" style={{ marginBottom: 10 }} value={title} maxLength={120} placeholder={t('Name of the meal (optional)')}
        onChange={e => setTitle(e.target.value)} />
    </div>}

    <div className="search-row meal-search"><div className={'search' + (q ? ' has-clear' : '')}><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
      <input className="input" value={q} onChange={e => setQ(e.target.value)} placeholder={t('Search food: rice, chicken, banana…')} />
      {q && <button className="clear" onClick={() => setQ('')} aria-label={t('Clear')}><Icon name="xmark" /></button>}</div></div>

    {q.trim() ? <div className="food-list">
      {results.map(f => <FoodRow key={f.key} food={f} fav={favKeys.has(f.key)} onAdd={addFood} onFav={toggleFav} />)}
      <button className="lrow tap diet-add" onClick={() => { addManual(q.trim()); setQ('') }}>
        <Icon name="plus" /><span className="lrow-t">{t('Add “{0}” by hand', q.trim())}</span></button>
      {!results.length && <div className="small muted" style={{ padding: '4px 2px' }}>{t('Not in the table. Add it by hand with the values from the label.')}</div>}
    </div> : <>
      {recent.length > 0 && <div className="food-group">
        <div className="food-group-t">{t('Repeat a meal')}</div>
        {recent.map(m => {
          const s = sumMacros(m.items)
          return <button key={m.id} className="meal-repeat" onClick={() => repeat(m)}>
            <Icon name="repeat" />
            <span className="food-row-b">
              <span className="food-row-n">{m.title || m.items.map(i => i.name.split(',')[0]).join(', ')}</span>
              <span className="small muted">{slotName(m.slot)} · {fmtNum(Math.round(s.kcal))} kcal · {t('{0} foods', m.items.length)}</span>
            </span>
          </button>
        })}
      </div>}
      {favs.length > 0 && <div className="food-group">
        <div className="food-group-t">{t('Favourites')}</div>
        {favs.map(f => <FoodRow key={f.key} food={f} fav onAdd={addFood} onFav={toggleFav} />)}
      </div>}
      {usual.length > 0 && <div className="food-group">
        <div className="food-group-t">{t('You eat often')}</div>
        {usual.map(f => <FoodRow key={f.key} food={f} fav={false} onAdd={addFood} onFav={toggleFav} />)}
      </div>}
      <Button variant="ghost" icon="plus" onClick={() => addManual()}>{t('Add food by hand')}</Button>
    </>}

    <div className="meal-foot">
      {items.length > 0 && <div className="meal-total small">
        <b>{fmtNum(Math.round(tot.kcal))} kcal</b> · P {fmtNum(Math.round(tot.protein))} g · C {fmtNum(Math.round(tot.carbs))} g · G {fmtNum(Math.round(tot.fat))} g
      </div>}
      <div className="meal-foot-btns">
        <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
        <Button variant="primary" onClick={save} disabled={busy || !items.length}>
          {items.length ? t('Save ({0})', items.length) : t('Save')}</Button>
      </div>
    </div>
  </div>
}

export const mealLogSheet = (props = {}) => useUI.getState().openSheet(close => <MealLog {...props} close={close} />)
