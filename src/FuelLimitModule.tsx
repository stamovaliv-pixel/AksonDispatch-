import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, BookOpen, CalendarDays, CheckCircle2, CreditCard, ExternalLink, Fuel, LockKeyhole, RefreshCw, Save, Wallet, Clock3 } from 'lucide-react'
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
const moneySigned = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${money(Math.abs(value))}`
const monthDate = (value: string) => new Date(`${value.slice(0, 7)}-01T00:00:00`)
const monthLabel = (value: string) => monthDate(value).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })
const monthShort = (year: number, month: number) => new Date(year, month - 1, 1).toLocaleDateString('ru-RU', { month: 'long' })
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
// Бюджетный период: с 20-го числа открывается следующий месяц, иначе текущий.
const activeBudgetPeriod = () => {
  const { year, month, day } = moscowDate()
  const date = new Date(year, month - 1 + (day >= 20 ? 1 : 0), 1)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}
const submissionWindowOpen = () => {
  const { day } = moscowDate()
  return day >= 20 && day <= 25
}
const roundUpThousand = (amount: number) => Math.max(0, Math.ceil((amount - 1e-8) / 1000) * 1000)
const rowKey = (businessUnitId: string, period: string) => `${businessUnitId}:${period}`

export default function FuelLimitModule({ page, profile, units, onNavigate, onNotice, onError }: FuelLimitModuleProps) {
  const role = portalRole(profile)
  const isAdmin = isAdminRole(profile)
  const assignedBeId = profile.business_unit_id
  const allBeUnits = useMemo(() => units.filter((unit) => unit.kind === 'BE'), [units])
  const visibleBeUnits = useMemo(() => isAdmin ? allBeUnits : allBeUnits.filter((unit) => unit.id === assignedBeId), [allBeUnits, assignedBeId, isAdmin])
  const [period, setPeriod] = useState(activeBudgetPeriod)
  const [selectedYear, setSelectedYear] = useState(() => Number(activeBudgetPeriod().slice(0, 4)))
  const [selectedBeId, setSelectedBeId] = useState(assignedBeId || '')
  const [directoryRows, setDirectoryRows] = useState<FuelCardDirectory[]>([])
  const [forecastRows, setForecastRows] = useState<FuelFpForecast[]>([])
  const [entryRows, setEntryRows] = useState<FuelLimitEntry[]>([])
  const [balanceDrafts, setBalanceDrafts] = useState<Record<string, string>>({})
  const [referenceDraft, setReferenceDraft] = useState({ fuel_company: '', fuel_card_number: '', cabinet_url: '' })
  const [fpDraft, setFpDraft] = useState('')
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [savingEntryId, setSavingEntryId] = useState<string | null>(null)
  const [savingReference, setSavingReference] = useState(false)
  const [savingForecast, setSavingForecast] = useState(false)
  const hasLoadedRef = useRef(false)
  const requestIdRef = useRef(0)

  const activePeriod = activeBudgetPeriod()
  const currentDate = moscowDate()
  const isSubmissionWindow = submissionWindowOpen()
  const readOnlyPeriod = period < activePeriod
  const periodIsActive = period === activePeriod
  const selectedUnit = visibleBeUnits.find((unit) => unit.id === selectedBeId) || visibleBeUnits[0] || null
  const selectedEntry = selectedUnit ? entryRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === period) || null : null
  const selectedForecast = selectedUnit ? forecastRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === period) || null : null
  const selectedEntrySaved = Boolean(selectedEntry)
  const periodWindowOpen = isSubmissionWindow && periodIsActive
  const canEditSelected = periodWindowOpen && !selectedEntrySaved

  const loadData = useCallback(async () => {
    const db = supabase
    if (!db) {
      onError('Не настроено подключение к базе данных.')
      setInitialLoading(false)
      hasLoadedRef.current = true
      return
    }
    if (!visibleBeUnits.length) {
      setDirectoryRows([])
      setForecastRows([])
      setEntryRows([])
      setInitialLoading(false)
      hasLoadedRef.current = true
      return
    }

    const requestId = ++requestIdRef.current
    const firstLoad = !hasLoadedRef.current
    if (firstLoad) setInitialLoading(true)
    else setRefreshing(true)

    try {
      const ids = visibleBeUnits.map((unit) => unit.id)
      const [directoryResult, forecastResult, entryResult] = await Promise.all([
        db.from('fuel_card_directory')
          .select('business_unit_id,fuel_company,fuel_card_number,cabinet_url,updated_at')
          .in('business_unit_id', ids),
        db.from('fuel_fp_forecasts')
          .select('business_unit_id,period_month,fp_amount,updated_at')
          .in('business_unit_id', ids)
          .lte('period_month', activePeriod),
        db.from('fuel_limit_entries')
          .select('id,business_unit_id,period_month,balance_amount,fp_amount_snapshot,agreed_limit_amount,fuel_company_snapshot,fuel_card_number_snapshot,cabinet_url_snapshot,calculation_method,saved_at')
          .in('business_unit_id', ids)
          .lte('period_month', activePeriod)
      ])
      if (directoryResult.error) throw directoryResult.error
      if (forecastResult.error) throw forecastResult.error
      if (entryResult.error) throw entryResult.error
      if (requestId !== requestIdRef.current) return
      setDirectoryRows((directoryResult.data || []) as FuelCardDirectory[])
      setForecastRows((forecastResult.data || []) as FuelFpForecast[])
      setEntryRows((entryResult.data || []) as FuelLimitEntry[])
    } catch (error) {
      if (requestId === requestIdRef.current) onError(error instanceof Error ? error.message : 'Не удалось загрузить данные лимита ГСМ.')
    } finally {
      if (requestId === requestIdRef.current) {
        hasLoadedRef.current = true
        setInitialLoading(false)
        setRefreshing(false)
      }
    }
  }, [visibleBeUnits, activePeriod, onError])

  useEffect(() => { void loadData() }, [loadData])
  useEffect(() => {
    if (!isAdmin && assignedBeId) setSelectedBeId(assignedBeId)
    else if (isAdmin && !visibleBeUnits.some((unit) => unit.id === selectedBeId)) setSelectedBeId(visibleBeUnits[0]?.id || '')
  }, [assignedBeId, isAdmin, selectedBeId, visibleBeUnits])
  useEffect(() => {
    if (period > activePeriod) setPeriod(activePeriod)
    setSelectedYear(Number(period.slice(0, 4)))
  }, [period, activePeriod])
  useEffect(() => {
    const ref = directoryRows.find((row) => row.business_unit_id === selectedBeId)
    const historicalEntry = entryRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === period)
    const shownRef = historicalEntry
      ? { fuel_company: historicalEntry.fuel_company_snapshot, fuel_card_number: historicalEntry.fuel_card_number_snapshot, cabinet_url: historicalEntry.cabinet_url_snapshot }
      : ref
    setReferenceDraft({ fuel_company: shownRef?.fuel_company || '', fuel_card_number: shownRef?.fuel_card_number || '', cabinet_url: shownRef?.cabinet_url || '' })
    const forecast = forecastRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === period)
    setFpDraft(historicalEntry ? String(historicalEntry.fp_amount_snapshot) : forecast ? String(forecast.fp_amount) : '')
  }, [selectedBeId, directoryRows, forecastRows, entryRows, period])

  const selectPeriod = (value: string) => {
    if (value > activePeriod) return
    setPeriod(value)
    setSelectedYear(Number(value.slice(0, 4)))
  }
  const canGoToNextYear = selectedYear < Number(activePeriod.slice(0, 4))
  const changeYear = (delta: number) => {
    const nextYear = selectedYear + delta
    if (nextYear > Number(activePeriod.slice(0, 4))) return
    setSelectedYear(nextYear)
    const maxMonth = nextYear < Number(activePeriod.slice(0, 4)) ? 12 : Number(activePeriod.slice(5, 7))
    selectPeriod(`${nextYear}-${String(maxMonth).padStart(2, '0')}-01`)
  }

  const forecastByBePeriod = useMemo(() => new Map(forecastRows.map((row) => [rowKey(row.business_unit_id, row.period_month), Number(row.fp_amount)])), [forecastRows])
  const entryByBePeriod = useMemo(() => new Map(entryRows.map((row) => [rowKey(row.business_unit_id, row.period_month), row])), [entryRows])
  const directoryByBe = useMemo(() => new Map(directoryRows.map((row) => [row.business_unit_id, row])), [directoryRows])
  const selectedPeriodEntries = useMemo(() => entryRows.filter((row) => row.period_month === period), [entryRows, period])
  const entriesSaved = selectedPeriodEntries.length
  const totalLimit = selectedPeriodEntries.reduce((sum, row) => sum + Number(row.agreed_limit_amount || 0), 0)
  const yearStart = `${currentDate.year}-01-01`
  const yearEnd = `${currentDate.year}-${String(currentDate.month).padStart(2, '0')}-01`
  const yearEntries = useMemo(() => entryRows.filter((row) => row.period_month >= yearStart && row.period_month <= yearEnd), [entryRows, yearStart, yearEnd])
  const yearFpTotal = yearEntries.reduce((sum, row) => sum + Number(row.fp_amount_snapshot || 0), 0)
  const yearLimitTotal = yearEntries.reduce((sum, row) => sum + Number(row.agreed_limit_amount || 0), 0)
  const yearVariance = yearFpTotal - yearLimitTotal
  const yearVariancePercent = yearFpTotal > 0 ? Math.abs(yearVariance) / yearFpTotal * 100 : 0
  const yearUsagePercent = yearFpTotal > 0 ? yearLimitTotal / yearFpTotal * 100 : 0

  async function saveLimit(unit: BusinessUnit) {
    const entry = entryByBePeriod.get(rowKey(unit.id, period))
    if (!periodWindowOpen) { onError('Ввод данных открыт только с 20-го по 25-е число текущего месяца.'); return }
    if (entry) { onError('Лимит уже согласован. После сохранения редактирование закрыто.'); return }
    const balanceText = balanceDrafts[rowKey(unit.id, period)] ?? ''
    const forecast = forecastByBePeriod.get(rowKey(unit.id, period))
    const unitKey = unit.name.trim().toLocaleLowerCase('ru-RU')
    const isSharedCalculationUnit = unitKey.startsWith('иваново') || unitKey.startsWith('вологда')
    const isSharedBalanceSource = unitKey.startsWith('иваново')
    const balance = balanceText.trim() ? Number(balanceText.replace(',', '.')) : null
    if (isSharedCalculationUnit && !isSharedBalanceSource) { onError('Для Вологды отдельный остаток не вводится. Лимит рассчитывается автоматически по общему остатку Иваново.'); return }
    if (balance === null || !Number.isFinite(balance) || balance < 0) { onError('Укажите корректный остаток на топливной карте.'); return }
    if (forecast === undefined || !Number.isFinite(forecast) || forecast < 0) { onError(`Для БЕ «${unit.name}» сначала заполните ФП за ${monthLabel(period)} в разделе «Справочник».`); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingEntryId(unit.id)
    onError('')
    try {
      const { error } = await db.rpc('fuel_limit_save_entry', { p_business_unit_id: unit.id, p_period_month: period, p_balance_amount: balance })
      if (error) throw error
      onNotice(`Лимит согласован для БЕ «${unit.name}» на ${monthLabel(period)}. Данные зафиксированы, редактирование закрыто.`)
      await loadData()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось сохранить остаток и рассчитать лимит ГСМ.')
    } finally { setSavingEntryId(null) }
  }

  async function saveCardReference() {
    if (!selectedUnit) { onError('Не выбрана бизнес-единица.'); return }
    if (!canEditSelected) { onError(selectedEntrySaved ? 'Лимит уже согласован. Изменение данных этого периода закрыто.' : 'Справочник можно обновлять только с 20-го по 25-е число.'); return }
    if (!referenceDraft.fuel_company.trim()) { onError('Укажите наименование топливной компании.'); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingReference(true)
    onError('')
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
    if (!canEditSelected) { onError(selectedEntrySaved ? 'Лимит уже согласован. ФП этого периода заблокирован.' : 'ФП можно вносить только с 20-го по 25-е число.'); return }
    const fp = Number(fpDraft.replace(',', '.'))
    if (!fpDraft.trim() || !Number.isFinite(fp) || fp < 0) { onError('Укажите корректное значение ФП за выбранный месяц.'); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingForecast(true)
    onError('')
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

  const periodWindowNote = periodIsActive && isSubmissionWindow && selectedPeriodEntries.length > 0 && selectedPeriodEntries.length >= visibleBeUnits.length
    ? 'Лимит согласован. Данные карточки за этот период зафиксированы и больше не редактируются.'
    : periodIsActive && isSubmissionWindow
      ? 'Окно ввода открыто с 20-го по 25-е число. После сохранения лимит получает статус «Лимит согласован», а данные карточки блокируются.'
      : readOnlyPeriod
      ? 'Предыдущие месяцы доступны только для просмотра. Изменение исторических данных закрыто.'
      : periodIsActive && currentDate.day < 20
        ? 'Данные текущего бюджетного месяца доступны для просмотра. Ввод лимита на следующий месяц откроется 20-го числа.'
        : 'Окно ввода на следующий месяц завершено 25-го числа. Согласованные данные доступны для просмотра; редактирование закрыто.'

  const monthCells = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1
    const monthPeriod = `${selectedYear}-${String(month).padStart(2, '0')}-01`
    const accessible = monthPeriod <= activePeriod
    const savedCount = entryRows.filter((entry) => entry.period_month === monthPeriod).length
    const allSaved = visibleBeUnits.length > 0 && savedCount >= visibleBeUnits.length
    const isOpen = periodWindowOpen && monthPeriod === period && !allSaved
    const isSelected = period === monthPeriod
    let status = 'Не открыт'
    let statusClass = 'future'
    if (accessible && allSaved) { status = 'Лимит согласован'; statusClass = 'saved' }
    else if (accessible && savedCount > 0) { status = `Согласовано ${savedCount}/${visibleBeUnits.length}`; statusClass = 'partial' }
    else if (isOpen) { status = 'Окно ввода'; statusClass = 'open' }
    else if (accessible && monthPeriod === activePeriod && !isSubmissionWindow) { status = 'Редактирование закрыто'; statusClass = 'closed' }
    else if (accessible) { status = 'Только просмотр'; statusClass = 'readonly' }
    return { month, monthPeriod, accessible, savedCount, allSaved, isOpen, isSelected, status, statusClass }
  })

  return <div className="fuel-limit-module">
    <div className="fuel-limit-subnav">
      <button type="button" className={`fuel-limit-tab ${!isReferencePage ? 'active' : ''}`} onClick={() => onNavigate('limits')}><Wallet size={16}/>Лимит ГСМ</button>
      <button type="button" className={`fuel-limit-tab ${isReferencePage ? 'active' : ''}`} onClick={() => onNavigate('references')}><BookOpen size={16}/>Справочник</button>
    </div>

    <section className="fuel-limit-important-note">
      <AlertCircle size={18}/>
      <div><strong>Важно!</strong><span>Пополнение топливной карты должно производиться в период с 01 по 20 числа текущего месяца.</span></div>
    </section>

    {!isReferencePage && <section className="fuel-limit-year-kpis">
      <div className="fuel-limit-kpi"><span>ФП с начала {currentDate.year} года</span><strong>{money(yearFpTotal)}</strong><small>{yearEntries.length} согласованных записей</small></div>
      <div className="fuel-limit-kpi"><span>Согласованный лимит</span><strong>{money(yearLimitTotal)}</strong><small>По зафиксированным расчётам</small></div>
      <div className={`fuel-limit-kpi ${yearVariance >= 0 ? 'positive' : 'negative'}`}><span>{yearVariance >= 0 ? 'Экономия к ФП' : 'Перерасход к ФП'}</span><strong>{moneySigned(yearVariance)}</strong><small>{yearVariancePercent.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}% от ФП</small></div>
      <div className="fuel-limit-kpi"><span>Использование ФП</span><strong>{yearUsagePercent.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%</strong><small>Лимит относительно планового ФП</small></div>
    </section>}
    {!isReferencePage && <p className="fuel-limit-kpi-caption">Экономия / перерасход рассчитаны как разница между ФП и суммой согласованных лимитов с начала календарного года.</p>}

    <section className="fuel-limit-month-picker">
      <div className="fuel-limit-month-picker-head">
        <div><span className="fuel-limit-eyebrow">КАЛЕНДАРЬ БЮДЖЕТНЫХ ПЕРИОДОВ</span><h2>{selectedYear} год</h2><p>Прошлые месяцы доступны для просмотра. Ввод на следующий месяц открыт с 20-го по 25-е число.</p></div>
        <div className="fuel-limit-year-controls">
          <button type="button" className="icon-button" title="Предыдущий год" onClick={() => changeYear(-1)}><ArrowLeft size={16}/></button>
          <button type="button" className="icon-button" title="Следующий год" disabled={!canGoToNextYear} onClick={() => changeYear(1)}><ArrowRight size={16}/></button>
        </div>
      </div>
      <div className="fuel-limit-month-grid">
        {monthCells.map((cell) => <button
          type="button"
          key={cell.monthPeriod}
          className={`fuel-limit-month-cell ${cell.isSelected ? 'selected' : ''} ${cell.statusClass}`}
          disabled={!cell.accessible}
          onClick={() => selectPeriod(cell.monthPeriod)}
        >
          <strong>{monthShort(selectedYear, cell.month)}</strong>
          <span>{cell.status}</span>
          {cell.allSaved && <CheckCircle2 size={15} className="fuel-limit-month-check"/>}
        </button>)}
      </div>
      {refreshing && <div className="fuel-limit-refreshing"><RefreshCw size={13}/>Обновляем данные</div>}
    </section>

    <section className="fuel-limit-periodbar">
      <div className="fuel-limit-period-title"><span className="fuel-limit-eyebrow">ВЫБРАННЫЙ БЮДЖЕТНЫЙ ПЕРИОД</span><strong>{monthLabel(period)}</strong><small>{periodIsActive && isSubmissionWindow && selectedPeriodEntries.length >= visibleBeUnits.length && visibleBeUnits.length > 0 ? 'Лимит согласован · редактирование закрыто' : periodIsActive && isSubmissionWindow ? 'Окно ввода: 20–25 число' : selectedPeriodEntries.length ? 'Лимит согласован или доступен для просмотра' : 'Просмотр без возможности редактирования'}</small></div>
      <span className={`fuel-limit-period-status ${periodWindowOpen && selectedPeriodEntries.length < visibleBeUnits.length ? 'open' : selectedPeriodEntries.length ? 'saved' : 'locked'}`}>{periodWindowOpen && selectedPeriodEntries.length < visibleBeUnits.length ? <><Clock3 size={14}/>{selectedPeriodEntries.length ? `Открыто · согласовано ${selectedPeriodEntries.length}/${visibleBeUnits.length}` : 'Окно ввода открыто'}</> : selectedPeriodEntries.length ? <><CheckCircle2 size={14}/>{selectedPeriodEntries.length >= visibleBeUnits.length ? 'Лимит согласован' : `Согласовано ${selectedPeriodEntries.length}/${visibleBeUnits.length}`}</> : <><LockKeyhole size={14}/>Редактирование закрыто</>}</span>
    </section>
    <div className="fuel-limit-period-note"><CalendarDays size={15}/>{periodWindowNote}</div>

    {isReferencePage ? <>
      <section className="surface-card fuel-reference-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon"><CreditCard size={19}/></div><div><h2>Топливная карта</h2><p>Реквизиты карты и личный кабинет топливной компании для выбранной БЕ.</p></div></div>
        {isAdmin && <label className="fuel-limit-be-select"><span>Бизнес-единица</span><select value={selectedBeId} onChange={(event) => setSelectedBeId(event.target.value)}>{visibleBeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} — {unit.name}</option>)}</select></label>}
        {selectedUnit && <div className="fuel-reference-fields">
          <label><span>Наименование топливной компании</span><input value={referenceDraft.fuel_company} onChange={(event) => setReferenceDraft((current) => ({ ...current, fuel_company: event.target.value }))} placeholder="Например, Газпромнефть" disabled={!canEditSelected}/></label>
          <label><span>Номер топливной карты</span><input value={referenceDraft.fuel_card_number} onChange={(event) => setReferenceDraft((current) => ({ ...current, fuel_card_number: event.target.value }))} placeholder="Номер карты" disabled={!canEditSelected}/></label>
          <label className="fuel-reference-url"><span>Ссылка на личный кабинет</span><input type="url" value={referenceDraft.cabinet_url} onChange={(event) => setReferenceDraft((current) => ({ ...current, cabinet_url: event.target.value }))} placeholder="https://..." disabled={!canEditSelected}/></label>
          {referenceDraft.cabinet_url && /^https?:\/\//i.test(referenceDraft.cabinet_url) && <a className="fuel-reference-link" href={referenceDraft.cabinet_url} target="_blank" rel="noreferrer"><ExternalLink size={14}/>Открыть личный кабинет</a>}
        </div>}
        <div className="fuel-reference-actions"><span className="fuel-limit-muted">Реквизиты видны только своей БЕ и администраторам.</span><button type="button" className="button button-primary" onClick={() => void saveCardReference()} disabled={!canEditSelected || savingReference || !selectedUnit}><Save size={15}/>{savingReference ? 'Сохраняем…' : 'Сохранить реквизиты'}</button></div>
      </section>
      <section className="surface-card fuel-reference-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon forecast"><CalendarDays size={19}/></div><div><h2>Бюджет по ФП</h2><p>Ежемесячное плановое значение. Оно автоматически подставляется в расчёт лимита ГСМ.</p></div></div>
        {isAdmin && <label className="fuel-limit-be-select"><span>Бизнес-единица</span><select value={selectedBeId} onChange={(event) => setSelectedBeId(event.target.value)}>{visibleBeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} — {unit.name}</option>)}</select></label>}
        {selectedUnit && <div className="fuel-fp-editor"><div><span className="fuel-limit-label">ФП на {monthLabel(period)}</span><strong>{selectedEntry ? money(selectedEntry.fp_amount_snapshot) : selectedForecast ? money(selectedForecast.fp_amount) : 'Не заполнено'}</strong></div><label><span>Бюджет по ФП, ₽</span><input type="number" min="0" step="1000" value={fpDraft} onChange={(event) => setFpDraft(event.target.value)} placeholder="Введите сумму ФП" disabled={!canEditSelected || Boolean(selectedEntry)}/></label><button type="button" className="button button-primary" onClick={() => void saveForecast()} disabled={!canEditSelected || savingForecast || !selectedUnit || Boolean(selectedEntry)}><Save size={15}/>{savingForecast ? 'Сохраняем…' : 'Сохранить ФП'}</button></div>}
        {selectedEntry && <div className="fuel-limit-confirmed-note"><CheckCircle2 size={15}/>Лимит согласован. ФП и данные расчёта за этот период зафиксированы.</div>}
      </section>
    </> : <>
      <div className="fuel-limit-kpis">
        <div className="fuel-limit-kpi"><span>Бизнес-единиц</span><strong>{visibleBeUnits.length}</strong><small>В рамках вашего доступа</small></div>
        <div className="fuel-limit-kpi"><span>Лимит согласован</span><strong>{entriesSaved} / {visibleBeUnits.length}</strong><small>По выбранному месяцу</small></div>
        <div className="fuel-limit-kpi"><span>Согласованный лимит</span><strong>{money(totalLimit)}</strong><small>По зафиксированным расчётам</small></div>
      </div>
      <section className="surface-card fuel-limit-table-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon"><Fuel size={19}/></div><div><h2>Лимит ГСМ — {monthLabel(period)}</h2><p>Остаток, ФП и автоматически рассчитанный лимит на выбранный бюджетный месяц.</p></div><button type="button" className="icon-button" title="Обновить" onClick={() => void loadData()} disabled={refreshing}><RefreshCw size={16}/></button></div>
        {initialLoading ? <div className="fuel-limit-empty fuel-limit-initial-loading">Загружаем данные…</div> : !visibleBeUnits.length ? <div className="fuel-limit-empty">Нет доступных бизнес-единиц.</div> : <div className="fuel-limit-rows">
          {visibleBeUnits.map((unit) => {
            const key = rowKey(unit.id, period)
            const directory = directoryByBe.get(unit.id)
            const forecast = forecastByBePeriod.get(key)
            const entry = entryByBePeriod.get(key)
            const displayDirectory = entry ? { fuel_company: entry.fuel_company_snapshot, fuel_card_number: entry.fuel_card_number_snapshot, cabinet_url: entry.cabinet_url_snapshot } : directory
            const balanceText = entry ? entry.balance_amount == null ? '' : String(entry.balance_amount) : balanceDrafts[key] ?? ''
            const balance = Number(balanceText.replace(',', '.'))
            const unitKey = unit.name.trim().toLocaleLowerCase('ru-RU')
            const isSharedCalculationUnit = unitKey.startsWith('иваново') || unitKey.startsWith('вологда')
            const isSharedBalanceSource = unitKey.startsWith('иваново')
            const usesSharedBalance = isSharedCalculationUnit && !isSharedBalanceSource
            const rowCanEdit = periodWindowOpen && !entry
            const estimatedLimit = !isSharedCalculationUnit && Number.isFinite(balance) && balanceText.trim() && forecast !== undefined ? roundUpThousand(forecast - balance) : null
            return <article className="fuel-limit-row" key={unit.id}>
              <div className="fuel-limit-row-head"><div><span className="fuel-limit-eyebrow">{unit.code}</span><h3>{unit.name}</h3></div>{entry ? <span className="fuel-limit-status saved"><CheckCircle2 size={13}/>Лимит согласован</span> : rowCanEdit ? <span className="fuel-limit-status pending"><Clock3 size={13}/>Ожидает сохранения</span> : <span className="fuel-limit-status pending"><LockKeyhole size={13}/>Редактирование закрыто</span>}</div>
              <div className="fuel-limit-meta"><span>{displayDirectory?.fuel_company || 'Топливная компания не указана'}</span><span>Карта: {displayDirectory?.fuel_card_number || 'не указана'}</span>{displayDirectory?.cabinet_url && <a href={displayDirectory.cabinet_url} target="_blank" rel="noreferrer"><ExternalLink size={12}/>Личный кабинет</a>}</div>
              <div className="fuel-limit-values">
                <label><span>Остаток на {balanceDateLabel(period)}, ₽</span><input type="number" min="0" step="0.01" value={balanceText} onChange={(event) => setBalanceDrafts((current) => ({ ...current, [key]: event.target.value }))} placeholder={usesSharedBalance ? 'Учитывается общий остаток Иваново' : 'Введите остаток'} disabled={!rowCanEdit || usesSharedBalance}/></label>
                <label><span>Бюджет по ФП, ₽</span><input value={entry ? money(entry.fp_amount_snapshot) : forecast === undefined ? 'Не заполнено' : money(forecast)} readOnly className="is-readonly" /></label>
                <div className="fuel-limit-result"><span>Согласованный лимит</span><strong>{entry ? money(entry.agreed_limit_amount) : estimatedLimit === null ? 'Будет рассчитан при сохранении' : money(estimatedLimit)}</strong><small>{entry ? 'Зафиксированный расчёт' : isSharedCalculationUnit ? 'Общий ФП группы · расчёт при сохранении' : 'Предварительный расчёт'}</small></div>
              </div>
              {!entry && forecast === undefined && <div className="fuel-limit-inline-warning"><AlertCircle size={14}/>ФП не заполнен. Внесите его в разделе «Справочник» в период с 20-го по 25-е число.</div>}
              {isSharedCalculationUnit && <div className="fuel-limit-inline-info">Для Иваново и Вологды действует общий расчёт 50/50. Остаток вводится только по Иваново; после его сохранения лимиты обеих БЕ рассчитываются автоматически. {usesSharedBalance ? 'Отдельный остаток Вологды не требуется.' : 'Сохраните общий остаток, чтобы сформировать оба лимита.'}</div>}
              {entry && <div className="fuel-limit-confirmed-note"><CheckCircle2 size={15}/>Лимит согласован {entry.saved_at ? `${new Date(entry.saved_at).toLocaleString('ru-RU')}.` : 'и зафиксирован.'} Повторное редактирование невозможно.</div>}
              <div className="fuel-limit-row-footer"><span>{usesSharedBalance ? (entry ? 'Лимит рассчитан по общему остатку Иваново.' : 'Ожидается общий остаток Иваново.') : entry?.saved_at ? `Сохранено: ${new Date(entry.saved_at).toLocaleString('ru-RU')}` : rowCanEdit ? 'После сохранения лимит будет зафиксирован без возможности повторного редактирования.' : 'Ожидайте следующего окна ввода с 20-го по 25-е число.'}</span>{!usesSharedBalance && !entry && <button type="button" className="button button-primary" onClick={() => void saveLimit(unit)} disabled={!rowCanEdit || savingEntryId === unit.id || forecast === undefined}><Save size={15}/>{savingEntryId === unit.id ? 'Сохраняем…' : 'Сохранить и согласовать'}</button>}</div>
            </article>
          })}
        </div>}
      </section>
    </>}
  </div>
}
