import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, BookOpen, Building2, CalendarDays, CheckCircle2, CreditCard, ExternalLink, Fuel, LockKeyhole, RefreshCw, Save, Wallet } from 'lucide-react'
import { supabase } from './lib/supabase'
import type { BusinessUnit, Profile } from './types'
import './fuel-limit.css'

type FuelLimitPage = 'limits' | 'references'
type FuelCardDirectory = {
  business_unit_id: string
  fuel_company: string | null
  fuel_card_number: string | null
  cabinet_url: string | null
  updated_at?: string | null
}
type FuelFpForecast = { business_unit_id: string; period_month: string; fp_amount: number; updated_at?: string | null }
type FuelLimitEntry = {
  id: string
  business_unit_id: string
  period_month: string
  balance_amount: number | null
  fp_amount_snapshot: number
  agreed_limit_amount: number
  fuel_company_snapshot: string | null
  fuel_card_number_snapshot: string | null
  cabinet_url_snapshot: string | null
  calculation_method?: string | null
  saved_at?: string | null
}
type FuelLimitModuleProps = {
  page: FuelLimitPage
  profile: Profile
  units: BusinessUnit[]
  onNavigate: (page: FuelLimitPage) => void
  onNotice: (message: string) => void
  onError: (message: string) => void
}

const portalRole = (profile: Profile) => profile.portal_role || profile.role
const isAdminRole = (profile: Profile) => ['admin', 'super_admin'].includes(portalRole(profile))
const money = (value: number | null | undefined) => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 }).format(Number(value || 0))
const monthDate = (value: string) => new Date(`${value.slice(0, 7)}-01T00:00:00`)
const monthLabel = (value: string) => monthDate(value).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })
const balanceDateLabel = (value: string) => { const date = monthDate(shiftMonth(value, -1)); return `25.${String(date.getMonth() + 1).padStart(2, '0')}.${date.getFullYear()}` }
const shiftMonth = (value: string, delta: number) => {
  const date = monthDate(value)
  date.setMonth(date.getMonth() + delta)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}
const moscowDate = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const year = Number(parts.find((part) => part.type === 'year')?.value)
  const month = Number(parts.find((part) => part.type === 'month')?.value)
  const day = Number(parts.find((part) => part.type === 'day')?.value)
  return { year, month, day }
}
const activeBudgetPeriod = () => {
  const { year, month, day } = moscowDate()
  const date = new Date(year, month - 1 + (day >= 25 ? 1 : 0), 1)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}
const roundUpThousand = (amount: number) => Math.max(0, Math.ceil((amount - 1e-8) / 1000) * 1000)

export default function FuelLimitModule({ page, profile, units, onNavigate, onNotice, onError }: FuelLimitModuleProps) {
  const role = portalRole(profile)
  const isAdmin = isAdminRole(profile)
  const assignedBeId = profile.business_unit_id
  const allBeUnits = useMemo(() => units.filter((unit) => unit.kind === 'BE'), [units])
  const visibleBeUnits = useMemo(() => isAdmin ? allBeUnits : allBeUnits.filter((unit) => unit.id === assignedBeId), [allBeUnits, assignedBeId, isAdmin])
  const [period, setPeriod] = useState(activeBudgetPeriod)
  const [selectedBeId, setSelectedBeId] = useState(assignedBeId || '')
  const [directoryRows, setDirectoryRows] = useState<FuelCardDirectory[]>([])
  const [forecastRows, setForecastRows] = useState<FuelFpForecast[]>([])
  const [entryRows, setEntryRows] = useState<FuelLimitEntry[]>([])
  const [balanceDrafts, setBalanceDrafts] = useState<Record<string, string>>({})
  const [referenceDraft, setReferenceDraft] = useState({ fuel_company: '', fuel_card_number: '', cabinet_url: '' })
  const [fpDraft, setFpDraft] = useState('')
  const [loading, setLoading] = useState(false)
  const [savingEntryId, setSavingEntryId] = useState<string | null>(null)
  const [savingReference, setSavingReference] = useState(false)
  const [savingForecast, setSavingForecast] = useState(false)

  const activePeriod = activeBudgetPeriod()
  const readOnlyPeriod = period < activePeriod
  const futurePeriod = period > activePeriod
  const canEdit = !readOnlyPeriod && !futurePeriod
  const periodIsActive = period === activePeriod
  const selectedUnit = visibleBeUnits.find((unit) => unit.id === selectedBeId) || visibleBeUnits[0] || null
  const selectedForecast = forecastRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === period) || null

  const loadData = useCallback(async () => {
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    if (!visibleBeUnits.length) {
      setDirectoryRows([]); setForecastRows([]); setEntryRows([]); setBalanceDrafts({})
      return
    }
    setLoading(true)
    try {
      const ids = visibleBeUnits.map((unit) => unit.id)
      const [directoryResult, forecastResult, entryResult] = await Promise.all([
        db.from('fuel_card_directory').select('business_unit_id,fuel_company,fuel_card_number,cabinet_url,updated_at').in('business_unit_id', ids),
        db.from('fuel_fp_forecasts').select('business_unit_id,period_month,fp_amount,updated_at').in('business_unit_id', ids).eq('period_month', period),
        db.from('fuel_limit_entries').select('id,business_unit_id,period_month,balance_amount,fp_amount_snapshot,agreed_limit_amount,fuel_company_snapshot,fuel_card_number_snapshot,cabinet_url_snapshot,calculation_method,saved_at').in('business_unit_id', ids).eq('period_month', period)
      ])
      if (directoryResult.error) throw directoryResult.error
      if (forecastResult.error) throw forecastResult.error
      if (entryResult.error) throw entryResult.error
      const directory = (directoryResult.data || []) as FuelCardDirectory[]
      const forecasts = (forecastResult.data || []) as FuelFpForecast[]
      const entries = (entryResult.data || []) as FuelLimitEntry[]
      setDirectoryRows(directory)
      setForecastRows(forecasts)
      setEntryRows(entries)
      setBalanceDrafts(Object.fromEntries(visibleBeUnits.map((unit) => {
        const entry = entries.find((item) => item.business_unit_id === unit.id)
        return [unit.id, entry?.balance_amount == null ? '' : String(entry.balance_amount)]
      })))
      const ref = directory.find((row) => row.business_unit_id === selectedBeId) || directory[0]
      if (ref) setReferenceDraft({ fuel_company: ref.fuel_company || '', fuel_card_number: ref.fuel_card_number || '', cabinet_url: ref.cabinet_url || '' })
      else setReferenceDraft({ fuel_company: '', fuel_card_number: '', cabinet_url: '' })
      const fp = forecasts.find((row) => row.business_unit_id === selectedBeId)
      setFpDraft(fp ? String(fp.fp_amount) : '')
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось загрузить данные лимита ГСМ.')
    } finally { setLoading(false) }
  }, [visibleBeUnits, period, selectedBeId, onError])

  useEffect(() => { void loadData() }, [loadData])
  useEffect(() => {
    if (!isAdmin && assignedBeId) setSelectedBeId(assignedBeId)
    else if (isAdmin && !visibleBeUnits.some((unit) => unit.id === selectedBeId)) setSelectedBeId(visibleBeUnits[0]?.id || '')
  }, [assignedBeId, isAdmin, selectedBeId, visibleBeUnits])
  useEffect(() => {
    const ref = directoryRows.find((row) => row.business_unit_id === selectedBeId)
    const historicalEntry = entryRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === period)
    const shownRef = readOnlyPeriod && historicalEntry
      ? { fuel_company: historicalEntry.fuel_company_snapshot, fuel_card_number: historicalEntry.fuel_card_number_snapshot, cabinet_url: historicalEntry.cabinet_url_snapshot }
      : ref
    setReferenceDraft({ fuel_company: shownRef?.fuel_company || '', fuel_card_number: shownRef?.fuel_card_number || '', cabinet_url: shownRef?.cabinet_url || '' })
    const forecast = forecastRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === period)
    setFpDraft(forecast ? String(forecast.fp_amount) : '')
  }, [selectedBeId, directoryRows, forecastRows, entryRows, period, readOnlyPeriod])

  const periodInputValue = period.slice(0, 7)
  const setPeriodInputValue = (value: string) => {
    if (!/^\d{4}-\d{2}$/.test(value)) return
    const candidate = `${value}-01`
    if (candidate <= activePeriod) setPeriod(candidate)
  }
  const previousPeriod = shiftMonth(period, -1)
  const nextPeriod = shiftMonth(period, 1)

  const forecastByBe = useMemo(() => new Map(forecastRows.map((row) => [row.business_unit_id, Number(row.fp_amount)])), [forecastRows])
  const entryByBe = useMemo(() => new Map(entryRows.map((row) => [row.business_unit_id, row])), [entryRows])
  const directoryByBe = useMemo(() => new Map(directoryRows.map((row) => [row.business_unit_id, row])), [directoryRows])
  const entriesSaved = entryRows.length
  const totalLimit = entryRows.reduce((sum, row) => sum + Number(row.agreed_limit_amount || 0), 0)

  async function saveLimit(unit: BusinessUnit) {
    const balanceText = balanceDrafts[unit.id] ?? ''
    const forecast = forecastByBe.get(unit.id)
    const unitKey = unit.name.trim().toLocaleLowerCase('ru-RU')
    const isSharedCalculationUnit = unitKey.startsWith('иваново') || unitKey.startsWith('вологда')
    const isSharedBalanceSource = unitKey.startsWith('иваново')
    const balance = balanceText.trim() ? Number(balanceText.replace(',', '.')) : null
    if (!canEdit) { onError('Предыдущий период доступен только для просмотра.'); return }
    if (isSharedCalculationUnit && !isSharedBalanceSource) { onError('Для Вологды отдельный остаток не вводится. Лимит рассчитывается автоматически по общему остатку Иваново.'); return }
    if (balance === null || !Number.isFinite(balance) || balance < 0) { onError('Укажите корректный остаток на топливной карте.'); return }
    if (forecast === undefined || !Number.isFinite(forecast) || forecast < 0) { onError(`Для БЕ «${unit.name}» сначала заполните ФП за ${monthLabel(period)} в разделе «Справочник».`); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingEntryId(unit.id); onError('')
    try {
      const { error } = await db.rpc('fuel_limit_save_entry', { p_business_unit_id: unit.id, p_period_month: period, p_balance_amount: balance })
      if (error) throw error
      onNotice(`Лимит ГСМ для БЕ «${unit.name}» рассчитан и сохранён.`)
      await loadData()
    } catch (error) { onError(error instanceof Error ? error.message : 'Не удалось сохранить остаток и рассчитать лимит ГСМ.') }
    finally { setSavingEntryId(null) }
  }

  async function saveCardReference() {
    if (!selectedUnit) { onError('Не выбрана бизнес-единица.'); return }
    if (!canEdit) { onError('Справочник предыдущего периода доступен только для просмотра.'); return }
    if (!referenceDraft.fuel_company.trim()) { onError('Укажите наименование топливной компании.'); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingReference(true); onError('')
    try {
      const { error } = await db.rpc('fuel_limit_save_card_directory', {
        p_business_unit_id: selectedUnit.id,
        p_period_month: period,
        p_fuel_company: referenceDraft.fuel_company.trim(),
        p_fuel_card_number: referenceDraft.fuel_card_number.trim() || null,
        p_cabinet_url: referenceDraft.cabinet_url.trim() || null
      })
      if (error) throw error
      onNotice('Справочные данные топливной карты сохранены.')
      await loadData()
    } catch (error) { onError(error instanceof Error ? error.message : 'Не удалось сохранить справочник топливной карты.') }
    finally { setSavingReference(false) }
  }

  async function saveForecast() {
    if (!selectedUnit) { onError('Не выбрана бизнес-единица.'); return }
    const fp = Number(fpDraft.replace(',', '.'))
    if (!canEdit) { onError('ФП предыдущего периода доступен только для просмотра.'); return }
    if (!fpDraft.trim() || !Number.isFinite(fp) || fp < 0) { onError('Укажите корректное значение ФП за выбранный месяц.'); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingForecast(true); onError('')
    try {
      const { error } = await db.from('fuel_fp_forecasts').upsert({ business_unit_id: selectedUnit.id, period_month: period, fp_amount: fp, updated_by: profile.id }, { onConflict: 'business_unit_id,period_month' })
      if (error) throw error
      onNotice(`ФП для БЕ «${selectedUnit.name}» за ${monthLabel(period)} сохранён.`)
      await loadData()
    } catch (error) { onError(error instanceof Error ? error.message : 'Не удалось сохранить ФП.') }
    finally { setSavingForecast(false) }
  }

  const isReferencePage = page === 'references'
  if (!['be', 'admin', 'super_admin'].includes(role)) {
    return <section className="surface-card fuel-limit-denied"><LockKeyhole size={24}/><h2>Нет доступа к разделу</h2><p>«Лимит ГСМ» и справочник доступны бизнес-единицам и администраторам портала.</p></section>
  }
  if (role === 'be' && !assignedBeId) {
    return <section className="surface-card fuel-limit-denied"><AlertCircle size={24}/><h2>Не назначена бизнес-единица</h2><p>Обратитесь к администратору, чтобы назначить вашу БЕ в профиле пользователя.</p></section>
  }

  return <div className="fuel-limit-module">
    <div className="fuel-limit-subnav">
      <button type="button" className={`fuel-limit-tab ${!isReferencePage ? 'active' : ''}`} onClick={() => onNavigate('limits')}><Wallet size={16}/>Лимит ГСМ</button>
      <button type="button" className={`fuel-limit-tab ${isReferencePage ? 'active' : ''}`} onClick={() => onNavigate('references')}><BookOpen size={16}/>Справочник</button>
    </div>

    <section className="fuel-limit-periodbar">
      <div className="fuel-limit-period-title"><span className="fuel-limit-eyebrow">БЮДЖЕТНЫЙ ПЕРИОД</span><strong>{monthLabel(period)}</strong><small>{periodIsActive ? 'Текущий период ввода' : 'Исторический период · только просмотр'}</small></div>
      <div className="fuel-limit-period-controls">
        <button type="button" className="icon-button" title="Предыдущий месяц" onClick={() => setPeriod(previousPeriod)}><ArrowLeft size={16}/></button>
        <input aria-label="Выбрать месяц" type="month" value={periodInputValue} max={activePeriod.slice(0, 7)} onChange={(event) => setPeriodInputValue(event.target.value)}/>
        <button type="button" className="icon-button" title="Следующий месяц" disabled={nextPeriod > activePeriod} onClick={() => setPeriod(nextPeriod)}><ArrowRight size={16}/></button>
        <button type="button" className="button button-secondary button-compact" onClick={() => setPeriod(activePeriod)}>Текущий период</button>
      </div>
    </section>

    <div className="fuel-limit-period-note">
      {readOnlyPeriod ? <><LockKeyhole size={15}/>Исторические значения доступны для просмотра. Редактирование закрыто.</> : <><CalendarDays size={15}/>До 24-го числа работает период текущего месяца; с 25-го открывается следующий бюджетный период. Будущие периоды недоступны.</>}
    </div>

    {isReferencePage ? <>
      <section className="surface-card fuel-reference-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon"><CreditCard size={19}/></div><div><h2>Топливная карта</h2><p>Реквизиты карты и личный кабинет топливной компании для выбранной БЕ.</p></div></div>
        {isAdmin && <label className="fuel-limit-be-select"><span>Бизнес-единица</span><select value={selectedBeId} onChange={(event) => setSelectedBeId(event.target.value)}>{visibleBeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} — {unit.name}</option>)}</select></label>}
        {selectedUnit && <div className="fuel-reference-fields">
          <label><span>Наименование топливной компании</span><input value={referenceDraft.fuel_company} onChange={(event) => setReferenceDraft((current) => ({ ...current, fuel_company: event.target.value }))} placeholder="Например, Газпромнефть" disabled={!canEdit}/></label>
          <label><span>Номер топливной карты</span><input value={referenceDraft.fuel_card_number} onChange={(event) => setReferenceDraft((current) => ({ ...current, fuel_card_number: event.target.value }))} placeholder="Номер карты" disabled={!canEdit}/></label>
          <label className="fuel-reference-url"><span>Ссылка на личный кабинет</span><input type="url" value={referenceDraft.cabinet_url} onChange={(event) => setReferenceDraft((current) => ({ ...current, cabinet_url: event.target.value }))} placeholder="https://..." disabled={!canEdit}/></label>
          {referenceDraft.cabinet_url && /^https?:\/\//i.test(referenceDraft.cabinet_url) && <a className="fuel-reference-link" href={referenceDraft.cabinet_url} target="_blank" rel="noreferrer"><ExternalLink size={14}/>Открыть личный кабинет</a>}
        </div>}
        <div className="fuel-reference-actions"><span className="fuel-limit-muted">Реквизиты видны только своей БЕ и администраторам.</span><button type="button" className="button button-primary" onClick={() => void saveCardReference()} disabled={!canEdit || savingReference || !selectedUnit}><Save size={15}/>{savingReference ? 'Сохраняем…' : 'Сохранить реквизиты'}</button></div>
      </section>
      <section className="surface-card fuel-reference-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon forecast"><CalendarDays size={19}/></div><div><h2>Бюджет по ФП</h2><p>Ежемесячное плановое значение. Оно автоматически подставляется в расчёт лимита ГСМ.</p></div></div>
        {isAdmin && <label className="fuel-limit-be-select"><span>Бизнес-единица</span><select value={selectedBeId} onChange={(event) => setSelectedBeId(event.target.value)}>{visibleBeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} — {unit.name}</option>)}</select></label>}
        {selectedUnit && <div className="fuel-fp-editor"><div><span className="fuel-limit-label">ФП на {monthLabel(period)}</span><strong>{selectedForecast ? money(selectedForecast.fp_amount) : 'Не заполнено'}</strong></div><label><span>Бюджет по ФП, ₽</span><input type="number" min="0" step="1000" value={fpDraft} onChange={(event) => setFpDraft(event.target.value)} placeholder="Введите сумму ФП" disabled={!canEdit}/></label><button type="button" className="button button-primary" onClick={() => void saveForecast()} disabled={!canEdit || savingForecast || !selectedUnit}><Save size={15}/>{savingForecast ? 'Сохраняем…' : 'Сохранить ФП'}</button></div>}
      </section>
    </> : <>
      <div className="fuel-limit-kpis">
        <div className="fuel-limit-kpi"><span>Бизнес-единиц</span><strong>{visibleBeUnits.length}</strong><small>В рамках вашего доступа</small></div>
        <div className="fuel-limit-kpi"><span>Внесли остаток</span><strong>{entriesSaved} / {visibleBeUnits.length}</strong><small>Сохранённые значения за период</small></div>
        <div className="fuel-limit-kpi"><span>Согласованный лимит</span><strong>{money(totalLimit)}</strong><small>По сохранённым расчётам</small></div>
      </div>
      <section className="surface-card fuel-limit-table-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon"><Fuel size={19}/></div><div><h2>Расчёт лимита ГСМ</h2><p>Остаток на 25-е число, план ФП и автоматически рассчитанный лимит на бюджетный месяц.</p></div><button type="button" className="icon-button" title="Обновить" onClick={() => void loadData()} disabled={loading}><RefreshCw size={16}/></button></div>
        {loading ? <div className="fuel-limit-empty">Загружаем данные…</div> : !visibleBeUnits.length ? <div className="fuel-limit-empty">Нет доступных бизнес-единиц.</div> : <div className="fuel-limit-rows">
          {visibleBeUnits.map((unit) => {
            const directory = directoryByBe.get(unit.id)
            const forecast = forecastByBe.get(unit.id)
            const entry = entryByBe.get(unit.id)
            const displayDirectory = readOnlyPeriod && entry ? { fuel_company: entry.fuel_company_snapshot, fuel_card_number: entry.fuel_card_number_snapshot, cabinet_url: entry.cabinet_url_snapshot } : directory
            const balanceText = balanceDrafts[unit.id] ?? ''
            const balance = Number(balanceText.replace(',', '.'))
            const unitKey = unit.name.trim().toLocaleLowerCase('ru-RU')
            const isSharedCalculationUnit = unitKey.startsWith('иваново') || unitKey.startsWith('вологда')
            const isSharedBalanceSource = unitKey.startsWith('иваново')
            const usesSharedBalance = isSharedCalculationUnit && !isSharedBalanceSource
            const estimatedLimit = !isSharedCalculationUnit && Number.isFinite(balance) && balanceText.trim() && forecast !== undefined ? roundUpThousand(forecast - balance) : null
            return <article className="fuel-limit-row" key={unit.id}>
              <div className="fuel-limit-row-head"><div><span className="fuel-limit-eyebrow">{unit.code}</span><h3>{unit.name}</h3></div>{entry ? <span className="fuel-limit-status saved"><CheckCircle2 size={13}/>Сохранено</span> : <span className="fuel-limit-status pending">Ожидает ввода</span>}</div>
              <div className="fuel-limit-meta"><span>{displayDirectory?.fuel_company || 'Топливная компания не указана'}</span><span>Карта: {displayDirectory?.fuel_card_number || 'не указана'}</span>{displayDirectory?.cabinet_url && <a href={displayDirectory.cabinet_url} target="_blank" rel="noreferrer"><ExternalLink size={12}/>Личный кабинет</a>}</div>
              <div className="fuel-limit-values">
                <label><span>Остаток на {balanceDateLabel(period)}, ₽</span><input type="number" min="0" step="0.01" value={balanceText} onChange={(event) => setBalanceDrafts((current) => ({ ...current, [unit.id]: event.target.value }))} placeholder={usesSharedBalance ? 'Учитывается общий остаток Иваново' : 'Введите остаток'} disabled={!canEdit || usesSharedBalance}/></label>
                <label><span>Бюджет по ФП, ₽</span><input value={forecast === undefined ? 'Не заполнено' : money(forecast)} readOnly className="is-readonly" /></label>
                <div className="fuel-limit-result"><span>Согласованный лимит</span><strong>{entry ? money(entry.agreed_limit_amount) : estimatedLimit === null ? 'По формуле' : money(estimatedLimit)}</strong><small>{entry ? 'Зафиксированный расчёт' : isSharedCalculationUnit ? 'Общий ФП группы · расчёт при сохранении' : 'Предварительный расчёт'}</small></div>
              </div>
              {forecast === undefined && <div className="fuel-limit-inline-warning"><AlertCircle size={14}/>ФП не заполнен. Перейдите в «Справочник», чтобы внести план.</div>}
              {isSharedCalculationUnit && <div className="fuel-limit-inline-info">Для Иваново и Вологды действует общий расчёт 50/50. Остаток вводится только по Иваново; после его сохранения лимиты обеих БЕ рассчитываются автоматически. {usesSharedBalance ? 'Отдельный остаток Вологды не требуется.' : 'Сохраните общий остаток, чтобы сформировать оба лимита.'}</div>}
              <div className="fuel-limit-row-footer"><span>{usesSharedBalance ? (entry ? 'Лимит рассчитан по общему остатку Иваново.' : 'Ожидается общий остаток Иваново.') : entry?.saved_at ? `Сохранено: ${new Date(entry.saved_at).toLocaleString('ru-RU')}` : 'После сохранения расчёт будет зафиксирован в периоде.'}</span>{!usesSharedBalance && <button type="button" className="button button-primary" onClick={() => void saveLimit(unit)} disabled={!canEdit || savingEntryId === unit.id || forecast === undefined}><Save size={15}/>{savingEntryId === unit.id ? 'Сохраняем…' : entry ? 'Обновить расчёт' : 'Сохранить и рассчитать'}</button>}</div>
            </article>
          })}
        </div>}
      </section>
    </>}
  </div>
}
