import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, CalendarDays, CheckCircle2, CreditCard, ExternalLink, Fuel, LockKeyhole, UnlockKeyhole, RefreshCw, Save, Clock3 } from 'lucide-react'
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
type FuelLimitEditGrant = {
  id: string
  business_unit_id: string
  period_month: string
  granted_by: string
  granted_at: string
  expires_at: string
  reason: string
  used_by: string | null
  used_at: string | null
  revoked_at: string | null
}
type FuelLimitModuleProps = {
  page: FuelLimitPage
  profile: Profile
  units: BusinessUnit[]
  onNotice: (message: string) => void
  onError: (message: string) => void
}

const portalRole = (profile: Profile) => profile.portal_role || profile.role
const isAdminRole = (profile: Profile) => ['admin', 'super_admin'].includes(portalRole(profile))
const money = (value: number | null | undefined) => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 }).format(Number(value || 0))
const moneySigned = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${money(Math.abs(value))}`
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
// Бюджетный период: с 20-го числа открывается следующий месяц, иначе текущий.
const initialFpPlanYear = () => {
  const { year, month } = moscowDate()
  return month >= 10 ? year + 1 : year
}
const activeBudgetPeriod = () => {
  const { year, month, day } = moscowDate()
  const date = new Date(year, month - 1 + (day >= 20 ? 1 : 0), 1)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}
// Окно принадлежит целевому месяцу бюджета: например, Декабрь открывается 20–25 ноября.
const periodSubmissionWindowOpen = (targetPeriod: string) => {
  const sourceMonth = monthDate(shiftMonth(targetPeriod, -1))
  const today = moscowDate()
  return sourceMonth.getFullYear() === today.year && sourceMonth.getMonth() + 1 === today.month && today.day >= 20 && today.day <= 25
}
const submissionWindowLabel = (targetPeriod: string) => {
  const sourcePeriod = shiftMonth(targetPeriod, -1)
  return `20–25 ${monthDate(sourcePeriod).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}`
}
const grantIsActive = (grant?: FuelLimitEditGrant | null) => Boolean(grant && !grant.used_at && !grant.revoked_at && new Date(grant.expires_at).getTime() > Date.now())
const roundUpThousand = (amount: number) => Math.max(0, Math.ceil((amount - 1e-8) / 1000) * 1000)
const rowKey = (businessUnitId: string, period: string) => `${businessUnitId}:${period}`

export default function FuelLimitModule({ page, profile, units, onNotice, onError }: FuelLimitModuleProps) {
  const role = portalRole(profile)
  const isAdmin = isAdminRole(profile)
  const assignedBeId = profile.business_unit_id
  const allBeUnits = useMemo(() => units.filter((unit) => unit.kind === 'BE'), [units])
  const visibleBeUnits = useMemo(() => isAdmin ? allBeUnits : allBeUnits.filter((unit) => unit.id === assignedBeId), [allBeUnits, assignedBeId, isAdmin])
  const [period, setPeriod] = useState(activeBudgetPeriod)
  const [activePeriod, setActivePeriod] = useState(activeBudgetPeriod)
  const [currentDate, setCurrentDate] = useState(moscowDate)
  const [selectedBeId, setSelectedBeId] = useState(assignedBeId || '')
  const [directoryRows, setDirectoryRows] = useState<FuelCardDirectory[]>([])
  const [forecastRows, setForecastRows] = useState<FuelFpForecast[]>([])
  const [entryRows, setEntryRows] = useState<FuelLimitEntry[]>([])
  const [editGrantRows, setEditGrantRows] = useState<FuelLimitEditGrant[]>([])
  const [balanceDrafts, setBalanceDrafts] = useState<Record<string, string>>({})
  const [fpDrafts, setFpDrafts] = useState<Record<string, string>>({})
  const [fpPlanYear, setFpPlanYear] = useState<number>(initialFpPlanYear)
  const [fpYearDrafts, setFpYearDrafts] = useState<Record<string, string>>({})
  const [referenceDraft, setReferenceDraft] = useState({ fuel_company: '', fuel_card_number: '', cabinet_url: '' })
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [savingEntryId, setSavingEntryId] = useState<string | null>(null)
  const [savingReference, setSavingReference] = useState(false)
  const [savingFpYear, setSavingFpYear] = useState(false)
  const [grantingBeId, setGrantingBeId] = useState<string | null>(null)
  const hasLoadedRef = useRef(false)
  const requestIdRef = useRef(0)
  const previousActivePeriodRef = useRef(activeBudgetPeriod())

  const readOnlyPeriod = period < activePeriod
  const selectedUnit = visibleBeUnits.find((unit) => unit.id === selectedBeId) || visibleBeUnits[0] || null
  const selectedEntry = selectedUnit ? entryRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === period) || null : null
  const selectedEntrySaved = Boolean(selectedEntry)
  const regularPeriodWindowOpen = periodSubmissionWindowOpen(period)
  const selectedGrant = editGrantRows.find((grant) => grant.business_unit_id === selectedBeId && grant.period_month === period && grantIsActive(grant)) || null
  const canEditSelected = regularPeriodWindowOpen && !selectedEntrySaved
  const canEditReference = regularPeriodWindowOpen && !selectedEntrySaved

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
      setEditGrantRows([])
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
      const [directoryResult, forecastResult, entryResult, grantResult] = await Promise.all([
        db.from('fuel_card_directory')
          .select('business_unit_id,fuel_company,fuel_card_number,cabinet_url,updated_at')
          .in('business_unit_id', ids),
        db.from('fuel_fp_forecasts')
          .select('business_unit_id,period_month,fp_amount,updated_at')
          .in('business_unit_id', ids)
          .lt('period_month', `${currentDate.year + 2}-01-01`),
        db.from('fuel_limit_entries')
          .select('id,business_unit_id,period_month,balance_amount,fp_amount_snapshot,agreed_limit_amount,fuel_company_snapshot,fuel_card_number_snapshot,cabinet_url_snapshot,calculation_method,saved_at')
          .in('business_unit_id', ids)
          .lte('period_month', activePeriod),
        db.from('fuel_limit_edit_grants')
          .select('id,business_unit_id,period_month,granted_by,granted_at,expires_at,reason,used_by,used_at,revoked_at')
          .in('business_unit_id', ids)
          .lte('period_month', activePeriod)
          .order('granted_at', { ascending: false })
      ])
      if (directoryResult.error) throw directoryResult.error
      if (forecastResult.error) throw forecastResult.error
      if (entryResult.error) throw entryResult.error
      if (grantResult.error) throw grantResult.error
      if (requestId !== requestIdRef.current) return
      setDirectoryRows((directoryResult.data || []) as FuelCardDirectory[])
      setForecastRows((forecastResult.data || []) as FuelFpForecast[])
      setEntryRows((entryResult.data || []) as FuelLimitEntry[])
      setEditGrantRows((grantResult.data || []) as FuelLimitEditGrant[])
    } catch (error) {
      if (requestId === requestIdRef.current) onError(error instanceof Error ? error.message : 'Не удалось загрузить данные лимита ГСМ.')
    } finally {
      if (requestId === requestIdRef.current) {
        hasLoadedRef.current = true
        setInitialLoading(false)
        setRefreshing(false)
      }
    }
  }, [visibleBeUnits, activePeriod, currentDate.year, onError])

  // Поддерживаем активный бюджетный период актуальным, даже если вкладка была открыта до 20-го числа.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const nextDate = moscowDate()
      setCurrentDate((previous) => previous.year === nextDate.year && previous.month === nextDate.month && previous.day === nextDate.day ? previous : nextDate)
      setActivePeriod(activeBudgetPeriod())
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])

  // В момент открытия нового бюджетного периода автоматически переключаемся на него,
  // если пользователь находился на предыдущем активном месяце. Историю не перебиваем.
  useEffect(() => {
    const previous = previousActivePeriodRef.current
    if (activePeriod > previous && period === previous) {
      setPeriod(activePeriod)
    }
    previousActivePeriodRef.current = activePeriod
  }, [activePeriod, period])

  useEffect(() => { void loadData() }, [loadData])
  useEffect(() => {
    if (!isAdmin && assignedBeId) setSelectedBeId(assignedBeId)
    else if (isAdmin && !visibleBeUnits.some((unit) => unit.id === selectedBeId)) setSelectedBeId(visibleBeUnits[0]?.id || '')
  }, [assignedBeId, isAdmin, selectedBeId, visibleBeUnits])
  useEffect(() => {
    if (period > activePeriod) setPeriod(activePeriod)
  }, [period, activePeriod])
  useEffect(() => {
    const ref = directoryRows.find((row) => row.business_unit_id === selectedBeId)
    const historicalEntry = entryRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === period)
    const shownRef = historicalEntry
      ? { fuel_company: historicalEntry.fuel_company_snapshot, fuel_card_number: historicalEntry.fuel_card_number_snapshot, cabinet_url: historicalEntry.cabinet_url_snapshot }
      : ref
    setReferenceDraft({ fuel_company: shownRef?.fuel_company || '', fuel_card_number: shownRef?.fuel_card_number || '', cabinet_url: shownRef?.cabinet_url || '' })
    const forecast = forecastRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === period)
    const key = rowKey(selectedBeId, period)
    setFpDrafts((current) => ({ ...current, [key]: historicalEntry ? String(historicalEntry.fp_amount_snapshot) : forecast ? String(forecast.fp_amount) : current[key] || '' }))
  }, [selectedBeId, directoryRows, forecastRows, entryRows, period])

  // Инициализируем годовой план из месячных прогнозов; согласованные месяцы показываем по зафиксированному снимку.
  useEffect(() => {
    if (!hasLoadedRef.current || !selectedBeId) return
    setFpYearDrafts((current) => {
      const next = { ...current }
      for (let month = 1; month <= 12; month += 1) {
        const targetPeriod = `${fpPlanYear}-${String(month).padStart(2, '0')}-01`
        const key = rowKey(selectedBeId, targetPeriod)
        const entry = entryRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === targetPeriod)
        const forecast = forecastRows.find((row) => row.business_unit_id === selectedBeId && row.period_month === targetPeriod)
        const storedValue = entry ? String(entry.fp_amount_snapshot) : forecast ? String(forecast.fp_amount) : ''
        if (!Object.prototype.hasOwnProperty.call(current, key) || (!current[key].trim() && storedValue)) {
          next[key] = storedValue
        }
      }
      return next
    })
  }, [selectedBeId, fpPlanYear, forecastRows, entryRows])

  const selectPeriod = (value: string) => {
    if (value > activePeriod) return
    setPeriod(value)
  }
  const previousPeriod = shiftMonth(period, -1)
  const nextPeriod = shiftMonth(period, 1)
  const canSelectNextPeriod = nextPeriod <= activePeriod

  const forecastByBePeriod = useMemo(() => new Map(forecastRows.map((row) => [rowKey(row.business_unit_id, row.period_month), Number(row.fp_amount)])), [forecastRows])
  const entryByBePeriod = useMemo(() => new Map(entryRows.map((row) => [rowKey(row.business_unit_id, row.period_month), row])), [entryRows])
  const activeGrantByBePeriod = useMemo(() => {
    const result = new Map<string, FuelLimitEditGrant>()
    for (const grant of editGrantRows) {
      const key = rowKey(grant.business_unit_id, grant.period_month)
      if (!result.has(key) && grantIsActive(grant)) result.set(key, grant)
    }
    return result
  }, [editGrantRows])
  const directoryByBe = useMemo(() => new Map(directoryRows.map((row) => [row.business_unit_id, row])), [directoryRows])
  const annualFpHasValues = useMemo(() => {
    if (!selectedUnit) return false
    return Array.from({ length: 12 }, (_, index) => {
      const targetPeriod = `${fpPlanYear}-${String(index + 1).padStart(2, '0')}-01`
      const key = rowKey(selectedUnit.id, targetPeriod)
      const hasAgreedEntry = entryRows.some((row) => row.business_unit_id === selectedUnit.id && row.period_month === targetPeriod)
      const forecast = forecastRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === targetPeriod)
      const value = fpYearDrafts[key] ?? (forecast ? String(forecast.fp_amount) : '')
      return !hasAgreedEntry && value.trim().length > 0
    }).some(Boolean)
  }, [selectedUnit, fpPlanYear, entryRows, forecastRows, fpYearDrafts])
  const currentCalendarPeriod = `${currentDate.year}-${String(currentDate.month).padStart(2, '0')}-01`
  const nextBudgetPeriod = shiftMonth(currentCalendarPeriod, 1)
  const nextBudgetIsAccessible = nextBudgetPeriod <= activePeriod
  const nextBudgetWindowOpen = periodSubmissionWindowOpen(nextBudgetPeriod)
  const nextBudgetEntry = selectedUnit ? entryByBePeriod.get(rowKey(selectedUnit.id, nextBudgetPeriod)) || null : null
  const nextBudgetGrant = selectedUnit ? activeGrantByBePeriod.get(rowKey(selectedUnit.id, nextBudgetPeriod)) || null : null
  const nextBudgetMonthName = monthLabel(nextBudgetPeriod)
  const nextBudgetSourceMonth = monthDate(shiftMonth(nextBudgetPeriod, -1))
  const nextBudgetOpenDate = `20 ${nextBudgetSourceMonth.toLocaleDateString('ru-RU', { month: 'long' })}`
  const nextBudgetDescription = nextBudgetEntry
    ? 'Лимит зафиксирован. Повторное редактирование возможно только по разовому разрешению администратора.'
    : nextBudgetGrant
      ? 'Администратор выдал разовый доступ. Перейдите к карточке месяца, чтобы завершить сохранение.'
      : nextBudgetWindowOpen && nextBudgetIsAccessible
        ? 'Можно внести остаток на 25-е число и проверить ФП из справочника. После сохранения лимит будет зафиксирован.'
        : nextBudgetIsAccessible && currentDate.day > 25
          ? 'Окно уже закрыто. При пропуске срока обратитесь к администратору для разового открытия карточки.'
          : `Окно заполнения: ${submissionWindowLabel(nextBudgetPeriod)}. До открытия будущие данные и карточка месяца недоступны.`
  const selectedPeriodEntries = useMemo(() => entryRows.filter((row) => row.period_month === period), [entryRows, period])
  const yearStart = `${currentDate.year}-01-01`
  const yearEnd = `${currentDate.year}-${String(currentDate.month).padStart(2, '0')}-01`
  const yearEntries = useMemo(() => entryRows.filter((row) => row.period_month >= yearStart && row.period_month <= yearEnd), [entryRows, yearStart, yearEnd])
  const yearFpTotal = yearEntries.reduce((sum, row) => sum + Number(row.fp_amount_snapshot || 0), 0)
  const yearLimitTotal = yearEntries.reduce((sum, row) => sum + Number(row.agreed_limit_amount || 0), 0)
  const yearVariance = yearFpTotal - yearLimitTotal
  const yearVariancePercent = yearFpTotal > 0 ? Math.abs(yearVariance) / yearFpTotal * 100 : 0
  const yearUsagePercent = yearFpTotal > 0 ? yearLimitTotal / yearFpTotal * 100 : 0

  async function saveLimit(unit: BusinessUnit) {
    const key = rowKey(unit.id, period)
    const entry = entryByBePeriod.get(key)
    const grant = activeGrantByBePeriod.get(key)
    const regularOpen = periodSubmissionWindowOpen(period) && !entry
    if (!regularOpen && !grant) { onError('Окно заполнения этого бюджетного месяца закрыто. Для разового редактирования обратитесь к администратору.'); return }
    const balanceText = balanceDrafts[key] ?? (entry?.balance_amount == null ? '' : String(entry.balance_amount))
    const forecast = forecastByBePeriod.get(rowKey(unit.id, period))
    const fpText = fpDrafts[key] ?? (entry ? String(entry.fp_amount_snapshot) : forecast !== undefined ? String(forecast) : '')
    const fpAmount = fpText.trim() ? Number(fpText.replace(',', '.')) : null
    const unitKey = unit.name.trim().toLocaleLowerCase('ru-RU')
    const isSharedCalculationUnit = unitKey.startsWith('иваново') || unitKey.startsWith('вологда')
    const isSharedBalanceSource = unitKey.startsWith('иваново')
    const balance = balanceText.trim() ? Number(balanceText.replace(',', '.')) : null
    if (isSharedCalculationUnit && !isSharedBalanceSource) { onError('Для Вологды отдельный остаток не вводится. Лимит рассчитывается автоматически по общему остатку Иваново.'); return }
    if (balance === null || !Number.isFinite(balance) || balance < 0) { onError('Укажите корректный остаток на топливной карте.'); return }
    if (fpAmount === null || !Number.isFinite(fpAmount) || fpAmount < 0) { onError(`Укажите ФП для ${monthLabel(period)} в карточке рейса или заполните соответствующий месяц годового плана в «Справочнике».`); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingEntryId(unit.id)
    onError('')
    try {
      const { error } = await db.rpc('fuel_limit_save_entry', { p_business_unit_id: unit.id, p_period_month: period, p_balance_amount: balance, p_fp_amount: fpAmount })
      if (error) throw error
      setBalanceDrafts((current) => { const next = { ...current }; delete next[key]; return next })
      setFpDrafts((current) => { const next = { ...current }; delete next[key]; return next })
      onNotice(grant
        ? `Разовое редактирование БЕ «${unit.name}» за ${monthLabel(period)} выполнено. Разрешение использовано, карточка снова заблокирована.`
        : `Лимит согласован для БЕ «${unit.name}» на ${monthLabel(period)}. Данные зафиксированы, редактирование закрыто.`)
      await loadData()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось сохранить остаток и рассчитать лимит ГСМ.')
    } finally { setSavingEntryId(null) }
  }

  async function grantOneTimeEdit(unit: BusinessUnit) {
    if (!isAdmin) { onError('Открыть разовое редактирование может только администратор.'); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    if (period > activePeriod) { onError('Нельзя открывать будущий бюджетный месяц.'); return }
    const confirmed = window.confirm(`Открыть БЕ «${unit.name}» разовое редактирование лимита за ${monthLabel(period)}? Разрешение можно использовать один раз в течение 7 дней.`)
    if (!confirmed) return
    setGrantingBeId(unit.id)
    onError('')
    try {
      const { error } = await db.rpc('fuel_limit_admin_grant_one_time_edit', {
        p_business_unit_id: unit.id,
        p_period_month: period,
        p_reason: 'Разовое открытие администратором после пропуска окна заполнения'
      })
      if (error) throw error
      onNotice(`БЕ «${unit.name}»: разовое редактирование за ${monthLabel(period)} открыто на 7 дней. После одного успешного сохранения карточка снова заблокируется.`)
      await loadData()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось открыть разовое редактирование.')
    } finally { setGrantingBeId(null) }
  }

  async function saveCardReference() {
    if (!selectedUnit) { onError('Не выбрана бизнес-единица.'); return }
    if (!canEditReference) { onError(selectedEntrySaved ? 'Лимит уже согласован. Изменение данных этого периода закрыто.' : 'Реквизиты карты можно менять только в обычное окно с 20-го по 25-е число. Разовый доступ не меняет общий справочник карты.'); return }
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

  async function saveAnnualForecast() {
    if (!selectedUnit) { onError('Не выбрана бизнес-единица.'); return }
    const monthValues: Array<{ month: number; amount: number }> = []
    for (let month = 1; month <= 12; month += 1) {
      const targetPeriod = `${fpPlanYear}-${String(month).padStart(2, '0')}-01`
      const key = rowKey(selectedUnit.id, targetPeriod)
      const existingEntry = entryRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === targetPeriod)
      if (existingEntry) continue // Значение за согласованный месяц уже зафиксировано в снимке лимита.
      const text = (fpYearDrafts[key] ?? '').trim()
      if (!text) continue // Пустые месяцы не изменяем.
      const amount = Number(text.replace(',', '.'))
      if (!Number.isFinite(amount) || amount < 0) {
        onError(`Проверьте ФП за ${new Date(fpPlanYear, month - 1, 1).toLocaleDateString('ru-RU', { month: 'long' })}: сумма должна быть неотрицательным числом.`)
        return
      }
      monthValues.push({ month, amount })
    }
    if (!monthValues.length) { onError('Заполните хотя бы один месяц годового плана ФП.'); return }
    const db = supabase
    if (!db) { onError('Не настроено подключение к базе данных.'); return }
    setSavingFpYear(true)
    onError('')
    try {
      const { data, error } = await db.rpc('fuel_limit_save_fp_year', {
        p_business_unit_id: selectedUnit.id,
        p_year: fpPlanYear,
        p_month_values: monthValues
      })
      if (error) throw error
      const savedCount = Number((data as { saved_count?: number } | null)?.saved_count ?? monthValues.length)
      onNotice(`Годовой план ФП для БЕ «${selectedUnit.name}» на ${fpPlanYear} год сохранён. Обновлено месяцев: ${savedCount}.`)
      await loadData()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось сохранить годовой план ФП.')
    } finally { setSavingFpYear(false) }
  }

  const isReferencePage = page === 'references'
  if (!['be', 'admin', 'super_admin'].includes(role)) {
    return <section className="surface-card fuel-limit-denied"><LockKeyhole size={24}/><h2>Нет доступа к разделу</h2><p>«Лимит ГСМ» и справочник доступны бизнес-единицам и администраторам портала.</p></section>
  }
  if (role === 'be' && !assignedBeId) {
    return <section className="surface-card fuel-limit-denied"><AlertCircle size={24}/><h2>Не назначена бизнес-единица</h2><p>Обратитесь к администратору, чтобы назначить вашу БЕ в профиле пользователя.</p></section>
  }

  const selectedGrantActive = Boolean(selectedGrant)
  const periodWindowNote = isReferencePage
    ? 'Годовой план ФП можно заполнять заранее за текущий и следующий год. Реквизиты топливной карты редактируются в окно 20–25 числа для выбранного бюджетного периода.'
    : selectedGrantActive
      ? `Администратор открыл разовое редактирование для БЕ «${selectedUnit?.name || ''}». Разрешение действительно до ${new Date(selectedGrant!.expires_at).toLocaleString('ru-RU')}; после одного успешного сохранения карточка снова закроется.`
      : regularPeriodWindowOpen && selectedEntrySaved
        ? 'Лимит уже согласован. Карточка зафиксирована; повторное редактирование возможно только после разового открытия администратором.'
        : regularPeriodWindowOpen
          ? `Окно заполнения бюджета на ${monthLabel(period)} открыто ${submissionWindowLabel(period)}. После сохранения лимит фиксируется.`
          : readOnlyPeriod
            ? 'Бюджетный месяц уже завершён. Данные доступны только для просмотра; администратор может выдать разовое открытие.'
            : `Окно заполнения бюджета на ${monthLabel(period)}: ${submissionWindowLabel(period)}. Вне этого периода карточка доступна только для просмотра.`

  return <div className="fuel-limit-module">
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

    {!isReferencePage && <section className={`fuel-next-budget-banner ${nextBudgetEntry ? 'is-saved' : nextBudgetWindowOpen && nextBudgetIsAccessible ? 'is-open' : nextBudgetIsAccessible && currentDate.day > 25 ? 'is-closed' : ''}`}>
      <div className="fuel-next-budget-icon"><CalendarDays size={20}/></div>
      <div className="fuel-next-budget-copy">
        <span className="fuel-limit-eyebrow">СЛЕДУЮЩИЙ БЮДЖЕТНЫЙ ПЕРИОД</span>
        <strong>{nextBudgetMonthName}</strong>
        <p>{nextBudgetDescription}</p>
      </div>
      <div className="fuel-next-budget-action">
        <span className={`fuel-next-budget-status ${nextBudgetEntry ? 'saved' : nextBudgetWindowOpen && nextBudgetIsAccessible ? 'open' : nextBudgetIsAccessible && currentDate.day > 25 ? 'closed' : 'upcoming'}`}>{nextBudgetEntry ? <><CheckCircle2 size={13}/>Лимит согласован</> : nextBudgetGrant ? <><UnlockKeyhole size={13}/>Разовый доступ</> : nextBudgetWindowOpen && nextBudgetIsAccessible ? <><Clock3 size={13}/>Открыто до 25 числа</> : nextBudgetIsAccessible && currentDate.day > 25 ? <><LockKeyhole size={13}/>Окно завершено</> : <><CalendarDays size={13}/>{nextBudgetOpenDate}</>}</span>
        <button type="button" className="fuel-next-budget-button" disabled={!nextBudgetIsAccessible || period === nextBudgetPeriod} onClick={() => selectPeriod(nextBudgetPeriod)}>{period === nextBudgetPeriod ? 'Период выбран' : nextBudgetIsAccessible ? 'Перейти к месяцу' : 'Пока недоступен'}<ArrowRight size={14}/></button>
      </div>
    </section>}

    <section className="fuel-limit-periodbar">
      <div className="fuel-limit-period-title"><span className="fuel-limit-eyebrow">ВЫБРАННЫЙ БЮДЖЕТНЫЙ ПЕРИОД</span><strong>{monthLabel(period)}</strong><small>{isReferencePage ? 'Годовой план ФП заполняется отдельно по каждому из 12 месяцев.' : selectedGrantActive ? 'Разовое редактирование открыто администратором' : selectedEntrySaved ? 'Лимит согласован · редактирование закрыто' : regularPeriodWindowOpen ? `Ввод данных на ${monthLabel(period)}: ${submissionWindowLabel(period)}` : selectedPeriodEntries.length ? 'Согласованные значения доступны для просмотра' : `Ввод данных на ${monthLabel(period)}: ${submissionWindowLabel(period)}`}</small></div>
      <div className="fuel-limit-period-actions">
        <div className="fuel-limit-period-controls" aria-label="Навигация по бюджетным месяцам">
          <button type="button" className="icon-button" title={`Предыдущий месяц: ${monthLabel(previousPeriod)}`} aria-label={`Предыдущий месяц: ${monthLabel(previousPeriod)}`} onClick={() => selectPeriod(previousPeriod)}><ArrowLeft size={16}/></button>
          <button type="button" className="icon-button" title={canSelectNextPeriod ? `Следующий месяц: ${monthLabel(nextPeriod)}` : 'Следующий бюджетный месяц ещё не открыт'} aria-label={canSelectNextPeriod ? `Следующий месяц: ${monthLabel(nextPeriod)}` : 'Следующий бюджетный месяц ещё не открыт'} disabled={!canSelectNextPeriod} onClick={() => selectPeriod(nextPeriod)}><ArrowRight size={16}/></button>
        </div>
        <span className={`fuel-limit-period-status ${canEditSelected ? 'open' : selectedEntrySaved ? 'saved' : 'locked'}`}>{selectedGrantActive ? <><UnlockKeyhole size={14}/>Разовое открытие</> : canEditSelected ? <><Clock3 size={14}/>Окно заполнения открыто</> : selectedEntrySaved ? <><CheckCircle2 size={14}/>Лимит согласован</> : <><LockKeyhole size={14}/>Редактирование закрыто</>}</span>
      </div>
    </section>
    <div className="fuel-limit-period-note"><CalendarDays size={15}/>{periodWindowNote}</div>

    {isReferencePage ? <>
      <section className="surface-card fuel-reference-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon"><CreditCard size={19}/></div><div><h2>Топливная карта</h2><p>Реквизиты карты и личный кабинет топливной компании для выбранной БЕ.</p></div></div>
        {isAdmin && <label className="fuel-limit-be-select"><span>Бизнес-единица</span><select value={selectedBeId} onChange={(event) => setSelectedBeId(event.target.value)}>{visibleBeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} — {unit.name}</option>)}</select></label>}
        {selectedUnit && <div className="fuel-reference-fields">
          <label><span>Наименование топливной компании</span><input value={referenceDraft.fuel_company} onChange={(event) => setReferenceDraft((current) => ({ ...current, fuel_company: event.target.value }))} placeholder="Например, Газпромнефть" disabled={!canEditReference}/></label>
          <label><span>Номер топливной карты</span><input value={referenceDraft.fuel_card_number} onChange={(event) => setReferenceDraft((current) => ({ ...current, fuel_card_number: event.target.value }))} placeholder="Номер карты" disabled={!canEditReference}/></label>
          <label className="fuel-reference-url"><span>Ссылка на личный кабинет</span><input type="url" value={referenceDraft.cabinet_url} onChange={(event) => setReferenceDraft((current) => ({ ...current, cabinet_url: event.target.value }))} placeholder="https://..." disabled={!canEditReference}/></label>
          {referenceDraft.cabinet_url && /^https?:\/\//i.test(referenceDraft.cabinet_url) && <a className="fuel-reference-link" href={referenceDraft.cabinet_url} target="_blank" rel="noreferrer"><ExternalLink size={14}/>Открыть личный кабинет</a>}
        </div>}
        <div className="fuel-reference-actions"><span className="fuel-limit-muted">Реквизиты видны только своей БЕ и администраторам.</span><button type="button" className="button button-primary" onClick={() => void saveCardReference()} disabled={!canEditReference || savingReference || !selectedUnit}><Save size={15}/>{savingReference ? 'Сохраняем…' : 'Сохранить реквизиты'}</button></div>
      </section>
      <section className="surface-card fuel-reference-card fuel-fp-year-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon forecast"><CalendarDays size={19}/></div><div><h2>Годовой бюджет по ФП</h2><p>Заполните плановые значения по всем месяцам года. При согласовании лимита ПУЛЬС автоматически подставит ФП выбранного месяца.</p></div></div>
        {selectedUnit && <>
          <div className="fuel-fp-year-toolbar">
            <label className="fuel-fp-year-select"><span>Год планирования</span><select value={fpPlanYear} onChange={(event) => setFpPlanYear(Number(event.target.value))}><option value={currentDate.year}>{currentDate.year} год</option><option value={currentDate.year + 1}>{currentDate.year + 1} год</option></select></label>
            <div className="fuel-fp-year-progress"><strong>{Array.from({ length: 12 }, (_, index) => {
              const month = index + 1
              const targetPeriod = `${fpPlanYear}-${String(month).padStart(2, '0')}-01`
              const key = rowKey(selectedUnit.id, targetPeriod)
              const entry = entryRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === targetPeriod)
              const value = entry ? String(entry.fp_amount_snapshot) : (fpYearDrafts[key] ?? '')
              return value.trim() ? 1 : 0
            }).reduce<number>((sum, value) => sum + value, 0)} / 12</strong><span>месяцев заполнено</span></div>
          </div>
          <div className="fuel-fp-year-grid">{Array.from({ length: 12 }, (_, index) => {
            const month = index + 1
            const targetPeriod = `${fpPlanYear}-${String(month).padStart(2, '0')}-01`
            const key = rowKey(selectedUnit.id, targetPeriod)
            const entry = entryRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === targetPeriod)
            const forecast = forecastRows.find((row) => row.business_unit_id === selectedUnit.id && row.period_month === targetPeriod)
            const value = fpYearDrafts[key] ?? (entry ? String(entry.fp_amount_snapshot) : forecast ? String(forecast.fp_amount) : '')
            const locked = Boolean(entry)
            const monthName = new Date(fpPlanYear, month - 1, 1).toLocaleDateString('ru-RU', { month: 'long' })
            return <label className={`fuel-fp-month-cell ${locked ? 'is-locked' : value.trim() ? 'is-filled' : ''}`} key={targetPeriod}>
              <span className="fuel-fp-month-head"><strong>{monthName}</strong>{locked ? <span className="fuel-fp-month-status locked"><LockKeyhole size={11}/>Зафиксирован</span> : value.trim() ? <span className="fuel-fp-month-status filled"><CheckCircle2 size={11}/>Заполнен</span> : <span className="fuel-fp-month-status">Пусто</span>}</span>
              <span className="fuel-fp-month-input"><input type="number" min="0" step="1000" inputMode="decimal" value={value} onChange={(event) => setFpYearDrafts((current) => ({ ...current, [key]: event.target.value }))} placeholder="Сумма ФП, ₽" disabled={locked} aria-label={`ФП на ${monthName} ${fpPlanYear}, рублей`}/></span>
              {locked && <small>Лимит согласован: {money(entry!.fp_amount_snapshot)}</small>}
            </label>
          })}</div>
          <div className="fuel-fp-year-footer"><span>Пустые месяцы не изменяются. ФП за уже согласованные месяцы зафиксирован и доступен только для просмотра.</span><button type="button" className="button button-primary" onClick={() => void saveAnnualForecast()} disabled={savingFpYear || !annualFpHasValues}><Save size={15}/>{savingFpYear ? 'Сохраняем план…' : `Сохранить план на ${fpPlanYear} год`}</button></div>
        </>}
      </section>
    </> : <>
      <section className="surface-card fuel-limit-table-card">
        <div className="fuel-limit-card-heading"><div className="fuel-limit-icon"><Fuel size={19}/></div><div><h2>Лимит ГСМ — {monthLabel(period)}</h2><p>Остаток, ФП и автоматически рассчитанный лимит на выбранный бюджетный месяц.</p></div><button type="button" className="icon-button" title="Обновить" onClick={() => void loadData()} disabled={refreshing}><RefreshCw size={16}/></button></div>
        {initialLoading ? <div className="fuel-limit-empty fuel-limit-initial-loading">Загружаем данные…</div> : !visibleBeUnits.length ? <div className="fuel-limit-empty">Нет доступных бизнес-единиц.</div> : <div className="fuel-limit-rows">
          {visibleBeUnits.map((unit) => {
            const key = rowKey(unit.id, period)
            const directory = directoryByBe.get(unit.id)
            const forecast = forecastByBePeriod.get(key)
            const entry = entryByBePeriod.get(key)
            const grant = activeGrantByBePeriod.get(key)
            const rowGrantActive = grantIsActive(grant)
            const displayDirectory = entry ? { fuel_company: entry.fuel_company_snapshot, fuel_card_number: entry.fuel_card_number_snapshot, cabinet_url: entry.cabinet_url_snapshot } : directory
            const balanceText = balanceDrafts[key] ?? (entry?.balance_amount == null ? '' : String(entry.balance_amount))
            const fpText = fpDrafts[key] ?? (entry ? String(entry.fp_amount_snapshot) : forecast !== undefined ? String(forecast) : '')
            const fpValue = fpText.trim() ? Number(fpText.replace(',', '.')) : null
            const balance = Number(balanceText.replace(',', '.'))
            const unitKey = unit.name.trim().toLocaleLowerCase('ru-RU')
            const isSharedCalculationUnit = unitKey.startsWith('иваново') || unitKey.startsWith('вологда')
            const isSharedBalanceSource = unitKey.startsWith('иваново')
            const usesSharedBalance = isSharedCalculationUnit && !isSharedBalanceSource
            const rowRegularWindow = periodSubmissionWindowOpen(period) && !entry
            const rowCanEdit = rowRegularWindow || rowGrantActive
            const canAdminGrant = isAdmin && !usesSharedBalance && !rowCanEdit && (!rowRegularWindow || Boolean(entry))
            const estimatedLimit = !isSharedCalculationUnit && Number.isFinite(balance) && balanceText.trim() && fpValue !== null && Number.isFinite(fpValue) ? roundUpThousand(fpValue - balance) : null
            const showDraftLimit = rowGrantActive && estimatedLimit !== null
            return <article className="fuel-limit-row" key={unit.id}>
              <div className="fuel-limit-row-head"><div><span className="fuel-limit-eyebrow">{unit.code}</span><h3>{unit.name}</h3></div><div className="fuel-limit-row-status-group">{rowGrantActive ? <span className="fuel-limit-status reopened"><UnlockKeyhole size={13}/>Разовое открытие</span> : entry ? <span className="fuel-limit-status saved"><CheckCircle2 size={13}/>Лимит согласован</span> : rowCanEdit ? <span className="fuel-limit-status pending"><Clock3 size={13}/>Ожидает сохранения</span> : <span className="fuel-limit-status pending"><LockKeyhole size={13}/>Редактирование закрыто</span>}{canAdminGrant && <button type="button" className="fuel-limit-admin-unlock" onClick={() => void grantOneTimeEdit(unit)} disabled={grantingBeId === unit.id} title={`Разово открыть редактирование лимита БЕ «${unit.name}» за ${monthLabel(period)}. Разрешение действует 7 дней и закрывается после одного сохранения.`}><UnlockKeyhole size={12}/>{grantingBeId === unit.id ? 'Открываем…' : 'Разово открыть'}</button>}</div></div>
              <div className="fuel-limit-meta"><span>{displayDirectory?.fuel_company || 'Топливная компания не указана'}</span><span>Карта: {displayDirectory?.fuel_card_number || 'не указана'}</span>{displayDirectory?.cabinet_url && <a href={displayDirectory.cabinet_url} target="_blank" rel="noreferrer"><ExternalLink size={12}/>Личный кабинет</a>}</div>
              <div className="fuel-limit-values">
                <label><span>Остаток на {balanceDateLabel(period)}, ₽</span><input type="number" min="0" step="0.01" value={balanceText} onChange={(event) => setBalanceDrafts((current) => ({ ...current, [key]: event.target.value }))} placeholder={usesSharedBalance ? 'Учитывается общий остаток Иваново' : 'Введите остаток'} disabled={!rowCanEdit || usesSharedBalance}/></label>
                <label><span>Бюджет по ФП, ₽</span><input type="number" min="0" step="1000" value={fpText} onChange={(event) => setFpDrafts((current) => ({ ...current, [key]: event.target.value }))} placeholder="Введите ФП" disabled={!rowCanEdit || (forecast !== undefined && !rowGrantActive)}/></label>
                <div className="fuel-limit-result"><span>{rowGrantActive && entry ? 'Новый расчёт лимита' : 'Согласованный лимит'}</span><strong>{showDraftLimit ? money(estimatedLimit) : entry ? money(entry.agreed_limit_amount) : estimatedLimit === null ? 'Будет рассчитан при сохранении' : money(estimatedLimit)}</strong><small>{rowGrantActive ? 'Предварительный пересчёт · сохранение использует разовый допуск' : entry ? 'Зафиксированный расчёт' : isSharedCalculationUnit ? 'Общий ФП группы · расчёт при сохранении' : 'Предварительный расчёт'}</small></div>
              </div>
              {!entry && !fpText.trim() && <div className="fuel-limit-inline-warning"><AlertCircle size={14}/>ФП не заполнен. Заполните соответствующий месяц в годовом плане раздела «Справочник» или внесите значение прямо в карточке.</div>}
              {isSharedCalculationUnit && <div className="fuel-limit-inline-info">Для Иваново и Вологды действует общий расчёт 50/50. Остаток вводится только по Иваново; после его сохранения лимиты обеих БЕ рассчитываются автоматически. {usesSharedBalance ? 'Отдельный остаток Вологды не требуется.' : 'Сохраните общий остаток, чтобы сформировать оба лимита.'}</div>}
              {entry && !rowGrantActive && <div className="fuel-limit-confirmed-note"><CheckCircle2 size={15}/>Лимит согласован {entry.saved_at ? `${new Date(entry.saved_at).toLocaleString('ru-RU')}.` : 'и зафиксирован.'} Повторное редактирование закрыто.</div>}
              {rowGrantActive && <div className="fuel-limit-grant-note"><UnlockKeyhole size={15}/>Разовый доступ открыт администратором до {new Date(grant!.expires_at).toLocaleString('ru-RU')}. Одно успешное сохранение закроет карточку повторно.</div>}
              <div className="fuel-limit-row-footer"><span>{usesSharedBalance ? (entry ? 'Лимит рассчитан по общему остатку Иваново.' : 'Ожидается общий остаток Иваново.') : rowGrantActive ? 'После одного сохранения разрешение будет использовано и карточка снова заблокируется.' : entry?.saved_at ? `Сохранено: ${new Date(entry.saved_at).toLocaleString('ru-RU')}` : rowCanEdit ? `Окно заполнения бюджета: ${submissionWindowLabel(period)}.` : `Окно заполнения ${submissionWindowLabel(period)} закрыто. Администратор может открыть редактирование один раз.`}</span>{!usesSharedBalance && rowCanEdit && <button type="button" className="button button-primary" onClick={() => void saveLimit(unit)} disabled={savingEntryId === unit.id || !fpText.trim()}><Save size={15}/>{savingEntryId === unit.id ? 'Сохраняем…' : entry ? 'Сохранить изменения' : 'Сохранить и согласовать'}</button>}</div>
            </article>
          })}
        </div>}
      </section>
    </>}
  </div>
}
