import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import type { Profile } from './types'
import {
  Search, Plus, LogIn, LogOut, XCircle, CarFront, Clock3,
  CalendarDays, History, ChevronRight, CheckCircle2, Ticket, IdCard,
  Power, RotateCcw,
} from 'lucide-react'
import './energy-vehicles.css'

type VehicleStatus = 'expected' | 'inside' | 'denied' | 'exited'
type TemporaryPass = {
  id: string
  plate_number: string
  plate_normalized: string
  status: VehicleStatus
  created_at: string
  entered_at: string | null
  exited_at: string | null
}
type PermanentPass = {
  id: string
  plate_number: string
  plate_normalized: string
  is_active: boolean
  created_at: string
}
type PermanentVisit = {
  id: string
  permanent_pass_id: string
  entered_at: string
  exited_at: string | null
}
type DashboardFilter = 'inside' | 'expected' | null
type Selection =
  | { kind: 'temporary'; pass: TemporaryPass }
  | { kind: 'permanent'; pass: PermanentPass; visit: PermanentVisit | null }
type HistoryRow = {
  id: string
  plate_number: string
  pass_kind: 'Временный' | 'Постоянный'
  entered_at: string
  exited_at: string | null
  status: string
}
type SearchMatch = {
  kind: 'temporary'
  pass: TemporaryPass
} | {
  kind: 'permanent'
  pass: PermanentPass
  visit: PermanentVisit | null
}
type TemporaryFormNotice = { kind: 'warning' | 'info' | 'error'; message: string }
type TemporaryPassLookup = {
  plate: string
  status: 'idle' | 'checking' | 'available' | 'active' | 'error'
  pass?: TemporaryPass
  message?: string
}

const MOSCOW_TIME_ZONE = 'Europe/Moscow'
const normalizePlate = (value: string) => value.toUpperCase().replace(/[^0-9A-ZА-ЯЁ]/g, '')
const plateDisplay = (value: string) => value.toUpperCase().replace(/\s+/g, ' ').trim()
const dateTime = (value: string | null, includeDate = false) => value
  ? new Date(value).toLocaleString('ru-RU', {
      timeZone: MOSCOW_TIME_ZONE,
      ...(includeDate ? { day: '2-digit' as const, month: '2-digit' as const, year: 'numeric' as const } : {}),
      hour: '2-digit', minute: '2-digit',
    })
  : '—'
const moscowDateValue = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MOSCOW_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const part = (type: string) => parts.find(item => item.type === type)?.value || ''
  return `${part('year')}-${part('month')}-${part('day')}`
}
const moscowDayBounds = (date: string) => {
  const start = new Date(`${date}T00:00:00+03:00`)
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000)
  return { start: start.toISOString(), end: end.toISOString() }
}

export default function EnergyVehiclesModule({ profile, onNotice, onError }: {
  profile: Profile
  onNotice: (value: string) => void
  onError: (value: string) => void
}) {
  const role = profile.portal_role || profile.role
  const isEnergy = role === 'energy'
  const [energyTab, setEnergyTab] = useState<'temporary' | 'permanent'>('temporary')
  const [temporaryPasses, setTemporaryPasses] = useState<TemporaryPass[]>([])
  const [permanentPasses, setPermanentPasses] = useState<PermanentPass[]>([])
  const [activePermanentVisits, setActivePermanentVisits] = useState<PermanentVisit[]>([])
  const [temporaryPlate, setTemporaryPlate] = useState('')
  const [temporaryPassLookup, setTemporaryPassLookup] = useState<TemporaryPassLookup>({ plate: '', status: 'idle' })
  const [temporaryFormNotice, setTemporaryFormNotice] = useState<TemporaryFormNotice | null>(null)
  const [permanentPlate, setPermanentPlate] = useState('')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<Selection | null>(null)
  const [dashboardFilter, setDashboardFilter] = useState<DashboardFilter>(null)
  const [historyDate, setHistoryDate] = useState(moscowDateValue())
  const [historyRows, setHistoryRows] = useState<HistoryRow[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const loadingRef = useRef(false)
  const temporaryRegisterInFlightRef = useRef(false)
  const permanentRegisterInFlightRef = useRef(false)
  const historyRequestIdRef = useRef(0)
  const historyInFlightDateRef = useRef<string | null>(null)

  const insideTemporary = temporaryPasses.filter(pass => pass.status === 'inside')
  const expectedTemporary = temporaryPasses.filter(pass => pass.status === 'expected')
  const insidePermanentVisits = activePermanentVisits
  const insideCount = insideTemporary.length + insidePermanentVisits.length
  const normalizedSearch = normalizePlate(search)
  const normalizedTemporaryPlate = normalizePlate(temporaryPlate)
  const temporaryPlateIsValid = normalizedTemporaryPlate.length >= 5
  const currentTemporaryPassLookup = temporaryPassLookup.plate === normalizedTemporaryPlate
    ? temporaryPassLookup
    : null
  const temporaryPassLookupPending = temporaryPlateIsValid
    && (!currentTemporaryPassLookup || currentTemporaryPassLookup.status === 'checking')
  const activeTemporaryPassForInput = currentTemporaryPassLookup?.status === 'active'
    ? currentTemporaryPassLookup.pass || null
    : null
  const activePermanentPassForInput = permanentPasses.find(pass =>
    pass.is_active && normalizePlate(pass.plate_normalized || pass.plate_number) === normalizedTemporaryPlate
  ) || null

  useEffect(() => {
    const plate = normalizedTemporaryPlate
    // Capture the nullable client before entering the async timeout callback.
    // TypeScript cannot preserve the outer `supabase` narrowing in that closure.
    const supabaseClient = supabase
    if (!supabaseClient || plate.length < 5) {
      setTemporaryPassLookup({ plate, status: 'idle' })
      return
    }

    let cancelled = false
    setTemporaryPassLookup({ plate, status: 'checking' })
    const timeout = window.setTimeout(async () => {
      try {
        const { data, error } = await supabaseClient
          .from('energy_vehicle_passes')
          .select('id,plate_number,plate_normalized,status,created_at,entered_at,exited_at')
          .eq('plate_normalized', plate)
          .in('status', ['expected', 'inside'])
          .maybeSingle()
        if (cancelled) return
        if (error) {
          setTemporaryPassLookup({ plate, status: 'error', message: 'Не удалось проверить номер по базе пропусков. Можно повторить попытку кнопкой заказа.' })
          return
        }
        setTemporaryPassLookup(data
          ? { plate, status: 'active', pass: data as TemporaryPass }
          : { plate, status: 'available' })
      } catch {
        if (!cancelled) setTemporaryPassLookup({ plate, status: 'error', message: 'Не удалось проверить номер по базе пропусков. Проверьте соединение и повторите попытку.' })
      }
    }, 350)

    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [normalizedTemporaryPlate, temporaryPasses])

  const permanentById = useMemo(() => new Map(permanentPasses.map(pass => [pass.id, pass])), [permanentPasses])
  const matches = useMemo<SearchMatch[]>(() => {
    if (!normalizedSearch) return []
    const temporaryActive = temporaryPasses
      .filter(pass => ['expected', 'inside'].includes(pass.status)
        && normalizePlate(pass.plate_normalized || pass.plate_number).includes(normalizedSearch))
      .map(pass => ({ kind: 'temporary' as const, pass }))
    const temporaryPlatesWithActivePass = new Set(temporaryActive.map(item => normalizePlate(item.pass.plate_normalized || item.pass.plate_number)))
    const permanent = permanentPasses
      .filter(pass => normalizePlate(pass.plate_normalized || pass.plate_number).includes(normalizedSearch)
        && !temporaryPlatesWithActivePass.has(normalizePlate(pass.plate_normalized || pass.plate_number)))
      .map(pass => ({
        kind: 'permanent' as const,
        pass,
        visit: activePermanentVisits.find(item => item.permanent_pass_id === pass.id) || null,
      }))
    // Сначала показываем активные временные пропуска. При наличии такого пропуска
    // постоянный для того же номера не предлагается, чтобы СБ сначала израсходовала временный.
    if (temporaryActive.length) return [...temporaryActive, ...permanent]
    if (permanent.length) return permanent
    // Если действующих пропусков нет, показываем последнюю закрытую временную запись
    // только как справочную информацию — без возможности повторного въезда.
    return temporaryPasses
      .filter(pass => ['exited', 'denied'].includes(pass.status)
        && normalizePlate(pass.plate_normalized || pass.plate_number).includes(normalizedSearch))
      .slice(0, 4)
      .map(pass => ({ kind: 'temporary' as const, pass }))
  }, [normalizedSearch, temporaryPasses, permanentPasses, activePermanentVisits])

  const load = useCallback(async () => {
    if (!supabase || loadingRef.current) return
    loadingRef.current = true
    try {
      const [temporaryResult, permanentResult, visitsResult] = await Promise.all([
        supabase.from('energy_vehicle_passes')
          .select('id,plate_number,plate_normalized,status,created_at,entered_at,exited_at')
          .order('created_at', { ascending: false }).limit(1000),
        supabase.from('energy_vehicle_permanent_passes')
          .select('id,plate_number,plate_normalized,is_active,created_at')
          .order('created_at', { ascending: false }).limit(1000),
        supabase.from('energy_vehicle_permanent_visits')
          .select('id,permanent_pass_id,entered_at,exited_at')
          .is('exited_at', null).order('entered_at', { ascending: false }).limit(1000),
      ])
      if (temporaryResult.error) throw temporaryResult.error
      if (permanentResult.error) throw permanentResult.error
      if (visitsResult.error) throw visitsResult.error
      setTemporaryPasses((temporaryResult.data || []) as TemporaryPass[])
      setPermanentPasses((permanentResult.data || []) as PermanentPass[])
      setActivePermanentVisits((visitsResult.data || []) as PermanentVisit[])
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось загрузить пропуска ТК Энергия.')
    } finally {
      loadingRef.current = false
    }
  }, [onError])

  const loadHistory = useCallback(async (date: string) => {
    if (!supabase || !date || historyInFlightDateRef.current === date) return
    const requestId = ++historyRequestIdRef.current
    historyInFlightDateRef.current = date
    setHistoryLoading(true)
    try {
      const bounds = moscowDayBounds(date)
      const [temporaryResult, permanentResult] = await Promise.all([
        supabase.from('energy_vehicle_passes').select('id, plate_number, entered_at, exited_at, status')
          .not('entered_at', 'is', null).gte('entered_at', bounds.start).lt('entered_at', bounds.end)
          .order('entered_at', { ascending: false }).limit(1000),
        supabase.from('energy_vehicle_permanent_visits').select('id, permanent_pass_id, entered_at, exited_at')
          .gte('entered_at', bounds.start).lt('entered_at', bounds.end)
          .order('entered_at', { ascending: false }).limit(1000),
      ])
      if (temporaryResult.error) throw temporaryResult.error
      if (permanentResult.error) throw permanentResult.error

      // Fetch only permanent-pass labels referenced by visits for this date.
      // Previously the entire permanent-pass directory (up to 1,000 rows) was read on every history refresh.
      const permanentPassIds = [...new Set((permanentResult.data || [])
        .map((item: any) => String(item.permanent_pass_id || ''))
        .filter(Boolean))]
      let permanentPassRows: { id: string; plate_number: string }[] = []
      if (permanentPassIds.length) {
        const { data, error } = await supabase.from('energy_vehicle_permanent_passes')
          .select('id, plate_number').in('id', permanentPassIds)
        if (error) throw error
        permanentPassRows = (data || []) as { id: string; plate_number: string }[]
      }
      if (requestId !== historyRequestIdRef.current) return

      const passesById = new Map<string, { plate_number: string }>(permanentPassRows.map(
        (pass): [string, { plate_number: string }] => [pass.id, { plate_number: pass.plate_number }]
      ))
      const temporaryRows: HistoryRow[] = (temporaryResult.data || []).map((item: any) => ({
        id: `temporary-${item.id}`,
        plate_number: item.plate_number,
        pass_kind: 'Временный',
        entered_at: item.entered_at,
        exited_at: item.exited_at,
        status: item.status === 'inside' ? 'На территории' : 'Выехала',
      }))
      const permanentRows: HistoryRow[] = (permanentResult.data || []).map((item: any) => ({
        id: `permanent-${item.id}`,
        plate_number: passesById.get(item.permanent_pass_id)?.plate_number || 'Госномер недоступен',
        pass_kind: 'Постоянный',
        entered_at: item.entered_at,
        exited_at: item.exited_at,
        status: item.exited_at ? 'Выехала' : 'На территории',
      }))
      setHistoryRows([...temporaryRows, ...permanentRows].sort((a, b) => b.entered_at.localeCompare(a.entered_at)))
    } catch (error) {
      if (requestId === historyRequestIdRef.current) {
        onError(error instanceof Error ? error.message : 'Не удалось загрузить историю въездов.')
      }
    } finally {
      if (requestId === historyRequestIdRef.current) {
        historyInFlightDateRef.current = null
        setHistoryLoading(false)
      }
    }
  }, [onError])

  // Keep live pass status fresh only while this page is visible. Hidden tabs no longer
  // download the same lists every minute; returning to the tab triggers an immediate refresh.
  useEffect(() => {
    void load()
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    const interval = window.setInterval(refreshVisible, 60_000)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [load])

  // History keeps its existing 60-second refresh while the page is visible.
  // Changing the history date no longer forces an unrelated reload of active pass lists.
  useEffect(() => {
    if (isEnergy) return
    void loadHistory(historyDate)
    const refreshVisibleHistory = () => {
      if (document.visibilityState === 'visible') void loadHistory(historyDate)
    }
    const interval = window.setInterval(refreshVisibleHistory, 60_000)
    document.addEventListener('visibilitychange', refreshVisibleHistory)
    return () => {
      historyRequestIdRef.current += 1
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refreshVisibleHistory)
    }
  }, [loadHistory, historyDate, isEnergy])


  const registerTemporary = async () => {
    if (!supabase || temporaryRegisterInFlightRef.current) return
    const value = plateDisplay(temporaryPlate)
    const normalized = normalizePlate(value)
    if (normalized.length < 5) return

    // The inline warning is already visible for a matching active pass.
    if (activeTemporaryPassForInput) return

    // State alone does not stop two rapid clicks before React rerenders.
    // The database unique index remains the final protection against concurrent orders.
    temporaryRegisterInFlightRef.current = true
    setLoading(true)
    setTemporaryFormNotice(null)

    const showExistingPass = (pass: TemporaryPass) => {
      // The derived form warning will be rendered as soon as this row enters local state.
      setTemporaryFormNotice(null)
      setTemporaryPasses(current => [pass, ...current.filter(item => item.id !== pass.id)].slice(0, 1000))
      setTemporaryPassLookup({ plate: normalized, status: 'active', pass })
    }

    try {
      // Check the current database state before insert. The client list may be stale
      // because another user can create or process a pass between background refreshes.
      const { data: existingPass, error: lookupError } = await supabase
        .from('energy_vehicle_passes')
        .select('id,plate_number,plate_normalized,status,created_at,entered_at,exited_at')
        .eq('plate_normalized', normalized)
        .in('status', ['expected', 'inside'])
        .maybeSingle()

      if (lookupError) {
        throw new Error(`Не удалось проверить, не заказан ли уже пропуск на этот номер. ${lookupError.message || ''}`.trim())
      }
      if (existingPass) {
        showExistingPass(existingPass as TemporaryPass)
        return
      }

      const { error } = await supabase.from('energy_vehicle_passes').insert({
        plate_number: value,
        plate_normalized: normalized,
        created_by: profile.id,
        status: 'expected',
      })

      if (error) {
        if (error.code === '23505') {
          // A second order may have appeared after the lookup. Resolve it and show
          // the same clear message instead of exposing a PostgreSQL duplicate-key error.
          const { data: duplicatePass, error: duplicateLookupError } = await supabase
            .from('energy_vehicle_passes')
            .select('id,plate_number,plate_normalized,status,created_at,entered_at,exited_at')
            .eq('plate_normalized', normalized)
            .in('status', ['expected', 'inside'])
            .maybeSingle()
          if (duplicateLookupError) {
            setTemporaryFormNotice({ kind: 'warning', message: `Пропуск с номером ${value} уже зарегистрирован. Обновите страницу и проверьте статус машины в списке заказов.` })
            return
          }
          if (duplicatePass) {
            showExistingPass(duplicatePass as TemporaryPass)
            return
          }
          setTemporaryFormNotice({ kind: 'warning', message: `Не удалось создать второй активный пропуск на номер ${value}: такой номер уже зарегистрирован. Обновите список и проверьте его статус.` })
          return
        }

        if (error.code === '42501') {
          throw new Error('У вашей учётной записи нет прав на заказ пропуска. Обратитесь к администратору ПУЛЬС.')
        }
        if (error.code === '23503') {
          throw new Error('Не удалось связать заказ с вашей учётной записью. Обратитесь к администратору ПУЛЬС.')
        }
        const details = error.message || 'Неизвестная ошибка базы данных.'
        if (/failed to fetch|network|timeout/i.test(details)) {
          throw new Error('Не удалось связаться с сервером. Проверьте подключение к интернету и повторите заказ.')
        }
        throw new Error(`Не удалось оформить пропуск. ${details}`)
      }

      setTemporaryPlate('')
      setTemporaryFormNotice(null)
      onNotice('Временный пропуск заказан. СБ увидит машину в списке ожидающих въезда.')
      await load()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось оформить пропуск. Повторите попытку или обратитесь к администратору ПУЛЬС.'
      setTemporaryFormNotice({ kind: 'error', message })
      onError(message)
    } finally {
      temporaryRegisterInFlightRef.current = false
      setLoading(false)
    }
  }

  const registerPermanent = async () => {
    if (!supabase || permanentRegisterInFlightRef.current) return
    const value = plateDisplay(permanentPlate)
    const normalized = normalizePlate(value)
    if (normalized.length < 5) { onError('Проверьте госномер.'); return }

    // The permanent-pass directory has one row per normalized plate, including
    // deactivated passes. Check the already-loaded list before making a write.
    const existingPass = permanentPasses.find(pass =>
      normalizePlate(pass.plate_normalized || pass.plate_number) === normalized
    )
    if (existingPass) {
      onNotice(existingPass.is_active
        ? `Постоянный пропуск ${existingPass.plate_number} уже есть в списке. Повторно добавлять его не нужно.`
        : `Постоянный пропуск ${existingPass.plate_number} уже существует, но отключён. Найдите его в списке и нажмите «Восстановить».`)
      return
    }

    // Lock synchronously: React state alone does not prevent two rapid clicks
    // from starting two requests before the disabled state is rendered.
    permanentRegisterInFlightRef.current = true
    setLoading(true)
    try {
      // DO NOTHING keeps the unique plate index as the source of truth while
      // turning a duplicate (including a simultaneous insert by another user)
      // into a normal no-op instead of a PostgreSQL 23505 error.
      const { data, error } = await supabase.from('energy_vehicle_permanent_passes')
        .upsert({
          plate_number: value,
          plate_normalized: normalized,
          created_by: profile.id,
          is_active: true,
        }, { onConflict: 'plate_normalized', ignoreDuplicates: true })
        .select('id')
        .maybeSingle()

      if (error) throw error
      if (!data) {
        // A different user may have registered the same plate after this
        // client's list was loaded. Refresh the list and explain the next step.
        await load()
        const { data: currentPass, error: lookupError } = await supabase
          .from('energy_vehicle_permanent_passes')
          .select('plate_number,is_active')
          .eq('plate_normalized', normalized)
          .maybeSingle()
        if (lookupError) throw lookupError
        onNotice(currentPass?.is_active === false
          ? `Постоянный пропуск ${currentPass.plate_number} уже существует, но отключён. Найдите его в списке и нажмите «Восстановить».`
          : `Постоянный пропуск ${currentPass?.plate_number || value} уже есть в списке. Повторно добавлять его не нужно.`)
        return
      }

      setPermanentPlate('')
      onNotice('Постоянный пропуск добавлен. Он не расходуется после въезда и выезда.')
      await load()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось добавить постоянный пропуск.')
    } finally {
      permanentRegisterInFlightRef.current = false
      setLoading(false)
    }
  }

  const togglePermanentPass = async (pass: PermanentPass) => {
    if (!supabase) return
    const activeVisit = activePermanentVisits.find(visit => visit.permanent_pass_id === pass.id)
    if (pass.is_active && activeVisit) {
      onError('Нельзя отключить постоянный пропуск, пока машина находится на территории. Сначала зафиксируйте выезд.')
      return
    }
    setLoading(true)
    const { error } = await supabase.from('energy_vehicle_permanent_passes')
      .update({ is_active: !pass.is_active })
      .eq('id', pass.id)
    setLoading(false)
    if (error) { onError(error.message); return }
    onNotice(pass.is_active ? `Постоянный пропуск ${pass.plate_number} отключён.` : `Постоянный пропуск ${pass.plate_number} восстановлен.`)
    await load()
  }

  const actTemporary = async (pass: TemporaryPass, action: 'enter' | 'deny' | 'exit') => {
    if (!supabase) return
    const nextStatus: VehicleStatus = action === 'enter' ? 'inside' : action === 'deny' ? 'denied' : 'exited'
    const { data, error } = await supabase.from('energy_vehicle_passes')
      .update({ status: nextStatus }).eq('id', pass.id).eq('status', pass.status).select('id').maybeSingle()
    if (error) { onError(error.message); return }
    if (!data) { onError('Статус временного пропуска уже изменился. Обновите список и проверьте машину повторно.'); await load(); return }
    onNotice(action === 'enter'
      ? `Въезд ${pass.plate_number} по временному пропуску зафиксирован.`
      : action === 'exit'
        ? `Выезд ${pass.plate_number} зафиксирован. Временный пропуск израсходован.`
        : `Для ${pass.plate_number} отказано во въезде по временному пропуску.`)
    setSelected(null)
    await load()
    if (!isEnergy) await loadHistory(historyDate)
  }

  const enterPermanent = async (pass: PermanentPass) => {
    if (!supabase) return
    const { error } = await supabase.from('energy_vehicle_permanent_visits').insert({
      permanent_pass_id: pass.id,
      entered_by: profile.id,
    })
    if (error) {
      onError(error.code === '23505' ? 'По постоянному пропуску эта машина уже отмечена на территории.' : error.message)
      await load()
      return
    }
    onNotice(`Въезд ${pass.plate_number} по постоянному пропуску зафиксирован. Пропуск остаётся действующим.`)
    setSelected(null)
    await load()
    await loadHistory(historyDate)
  }

  const exitPermanent = async (visit: PermanentVisit, pass: PermanentPass) => {
    if (!supabase) return
    const { data, error } = await supabase.from('energy_vehicle_permanent_visits')
      .update({ exited_by: profile.id, exited_at: new Date().toISOString() })
      .eq('id', visit.id).is('exited_at', null).select('id').maybeSingle()
    if (error) { onError(error.message); return }
    if (!data) { onError('Выезд уже зафиксирован. Обновите список.'); await load(); return }
    onNotice(`Выезд ${pass.plate_number} зафиксирован. Постоянный пропуск остаётся действующим для следующих посещений.`)
    setSelected(null)
    await load()
    await loadHistory(historyDate)
  }

  const denyPermanent = (pass: PermanentPass) => {
    onNotice(`Въезд ${pass.plate_number} не разрешён. Постоянный пропуск не изменён.`)
    setSelected(null)
  }

  const statusLabel = (pass: TemporaryPass) => {
    if (pass.status === 'inside') return 'На территории'
    if (pass.status === 'expected') return 'Ожидает въезда'
    if (pass.status === 'denied') return 'Во въезде отказано'
    return 'Пропуск израсходован'
  }
  const selectedTemporary = selected?.kind === 'temporary' ? selected.pass : null
  const selectedPermanent = selected?.kind === 'permanent' ? selected.pass : null
  const selectedPermanentVisit = selected?.kind === 'permanent' ? selected.visit : null
  const dashboardInsideRows = [
    ...insideTemporary.map(pass => ({ id: `temp-${pass.id}`, plate: pass.plate_number, kind: 'Временный пропуск', entered: pass.entered_at })),
    ...insidePermanentVisits.map(visit => ({
      id: `perm-${visit.id}`,
      plate: permanentById.get(visit.permanent_pass_id)?.plate_number || 'Госномер недоступен',
      kind: 'Постоянный пропуск',
      entered: visit.entered_at,
    })),
  ]

  return <div className="energy-vehicles">
    {isEnergy && <header className="energy-header"><div><h2>Заказ пропуска</h2><p>Простой заказ пропуска для ожидаемых автомобилей ТК Энергия без указания даты приезда.</p></div></header>}

    {isEnergy ? <>
      <nav className="energy-pass-tabs" aria-label="Тип пропуска">
        <button type="button" className={energyTab === 'temporary' ? 'active' : ''} onClick={() => setEnergyTab('temporary')}><Ticket size={17}/> Временный пропуск</button>
        <button type="button" className={energyTab === 'permanent' ? 'active' : ''} onClick={() => setEnergyTab('permanent')}><IdCard size={17}/> Постоянный пропуск</button>
      </nav>

      {energyTab === 'temporary' ? <>
        <section className="energy-register-card">
          <div className="energy-card-title"><Ticket size={18}/><strong>Заказ временного пропуска</strong></div>
          <label htmlFor="energy-temporary-plate">Государственный номер автомобиля</label>
          <div className="energy-register-row">
            <input id="energy-temporary-plate" value={temporaryPlate} onChange={event => { setTemporaryPlate(event.target.value.toUpperCase()); setTemporaryFormNotice(null) }} placeholder="Например, А123ВС 750" maxLength={16} aria-describedby="energy-temporary-help" onKeyDown={event => { if (event.key === 'Enter') void registerTemporary() }}/>
            <button onClick={() => void registerTemporary()} disabled={loading || !temporaryPlate.trim() || !temporaryPlateIsValid || temporaryPassLookupPending || !!activeTemporaryPassForInput}>
              <Plus size={17}/>{loading ? 'Оформляем…' : 'Заказать пропуск'}
            </button>
          </div>
          {temporaryPlate.trim() && !temporaryPlateIsValid && <div className="energy-form-feedback info" role="status">Проверьте госномер: после удаления пробелов и знаков должно остаться не менее 5 букв и цифр.</div>}
          {temporaryPassLookupPending && <div className="energy-form-feedback info" role="status">Проверяем, не заказан ли уже активный пропуск на этот госномер…</div>}
          {currentTemporaryPassLookup?.status === 'error' && <div className="energy-form-feedback error" role="status">{currentTemporaryPassLookup.message}</div>}
          {activeTemporaryPassForInput && <div className="energy-form-feedback warning" role="status">
            {activeTemporaryPassForInput.status === 'inside'
              ? `На автомобиль ${activeTemporaryPassForInput.plate_number} уже оформлен временный пропуск (${dateTime(activeTemporaryPassForInput.created_at, true)}). Машина уже находится на территории. Повторный заказ станет возможен после фиксации выезда.`
              : `Временный пропуск на автомобиль ${activeTemporaryPassForInput.plate_number} уже заказан (${dateTime(activeTemporaryPassForInput.created_at, true)}) и ожидает въезда. Служба безопасности уже видит эту машину в списке. Повторно заказывать пропуск не нужно.`}
          </div>}
          {!activeTemporaryPassForInput && activePermanentPassForInput && <div className="energy-form-feedback info" role="status">
            Для номера {activePermanentPassForInput.plate_number} уже действует постоянный пропуск. Он не расходуется после въезда и выезда; временный заказывайте только для отдельной разовой поездки.
          </div>}
          {temporaryFormNotice && <div className={`energy-form-feedback ${temporaryFormNotice.kind}`} role="status">{temporaryFormNotice.message}</div>}
          <small id="energy-temporary-help">Временный пропуск используется один раз: после въезда и выезда он считается израсходованным. После фиксации выезда можно заказать новый. Повторный заказ, пока предыдущий пропуск ожидает въезда или машина находится на территории, не допускается.</small>
        </section>
        <section className="energy-register-list">
          <div className="energy-section-heading"><div><h3>Последние заказы временных пропусков</h3><p>История заказов временных пропусков</p></div><b>{temporaryPasses.length}</b></div>
          {temporaryPasses.slice(0, 12).map(pass => <div className="energy-compact-row" key={pass.id}>
            <strong>{pass.plate_number}</strong>
            <span className={`energy-status ${pass.status}`}>{statusLabel(pass)}</span>
            <small>{dateTime(pass.created_at, true)}</small>
          </div>)}
          {!temporaryPasses.length && <div className="energy-empty"><CarFront size={24}/><strong>Заказов временных пропусков пока нет</strong></div>}
        </section>
      </> : <>
        <section className="energy-register-card energy-permanent-register">
          <div className="energy-card-title"><IdCard size={18}/><strong>Добавить постоянный пропуск</strong></div>
          <label htmlFor="energy-permanent-plate">Государственный номер автомобиля</label>
          <div className="energy-register-row">
            <input id="energy-permanent-plate" value={permanentPlate} onChange={event => setPermanentPlate(event.target.value.toUpperCase())} placeholder="Например, А123ВС 750" maxLength={16} onKeyDown={event => { if (event.key === 'Enter') void registerPermanent() }}/>
            <button onClick={() => void registerPermanent()} disabled={loading || !permanentPlate.trim()}><Plus size={17}/> Добавить постоянный пропуск</button>
          </div>
          <small>Постоянный пропуск не расходуется после въезда и выезда. Госномер остаётся в списке и может использоваться для повторных посещений.</small>
        </section>
        <section className="energy-register-list">
          <div className="energy-section-heading"><div><h3>Список постоянных пропусков</h3><p>Действующие и отключённые разрешения</p></div><b>{permanentPasses.length}</b></div>
          {permanentPasses.map(pass => {
            const onTerritory = activePermanentVisits.some(visit => visit.permanent_pass_id === pass.id)
            return <div className="energy-permanent-row" key={pass.id}>
              <div className="energy-permanent-number"><strong>{pass.plate_number}</strong><small>Добавлен {dateTime(pass.created_at, true)}</small></div>
              <span className={`energy-permanent-state ${pass.is_active ? 'active' : 'inactive'}`}>{onTerritory ? 'На территории' : pass.is_active ? 'Действует постоянно' : 'Отключён'}</span>
              <button type="button" className={pass.is_active ? 'energy-deactivate' : 'energy-reactivate'} onClick={() => void togglePermanentPass(pass)} disabled={loading || onTerritory} title={onTerritory ? 'Сначала зафиксируйте выезд машины' : undefined}>
                {pass.is_active ? <><Power size={15}/> Отключить</> : <><RotateCcw size={15}/> Восстановить</>}
              </button>
            </div>
          })}
          {!permanentPasses.length && <div className="energy-empty"><IdCard size={24}/><strong>Постоянных пропусков пока нет</strong><span>Добавьте госномер — он останется в списке для повторных посещений.</span></div>}
        </section>
      </>}
    </> : <>
      <section className="energy-stats" aria-label="Сводка по машинам ТК Энергия">
        <button type="button" className={`energy-stat energy-stat-inside ${dashboardFilter === 'inside' ? 'active' : ''}`} onClick={() => setDashboardFilter(current => current === 'inside' ? null : 'inside')} aria-expanded={dashboardFilter === 'inside'}>
          <span>Сейчас на территории</span><strong>{insideCount}</strong><small>машин ТК Энергия · нажмите, чтобы посмотреть</small>
        </button>
        <button type="button" className={`energy-stat energy-stat-expected ${dashboardFilter === 'expected' ? 'active' : ''}`} onClick={() => setDashboardFilter(current => current === 'expected' ? null : 'expected')} aria-expanded={dashboardFilter === 'expected'}>
          <span>Ожидают въезда</span><strong>{expectedTemporary.length}</strong><small>действующих временных пропусков · нажмите, чтобы посмотреть</small>
        </button>
      </section>

      {dashboardFilter === 'inside' && <section className="energy-dashboard-details">
        <div className="energy-section-heading"><div><h3>Сейчас на территории</h3><p>Временные и постоянные пропуска, по которым зафиксирован въезд.</p></div><b>{dashboardInsideRows.length}</b></div>
        {dashboardInsideRows.length ? <div className="energy-vehicle-list">{dashboardInsideRows.map(row => <div className="energy-vehicle-row" key={row.id}>
          <span className="energy-plate">{row.plate}</span><span className="energy-vehicle-meta"><strong>{row.kind}</strong><small><Clock3 size={13}/> Въезд: {dateTime(row.entered)}</small></span>
        </div>)}</div> : <div className="energy-empty"><CarFront size={24}/><strong>Машин на территории нет</strong></div>}
      </section>}
      {dashboardFilter === 'expected' && <section className="energy-dashboard-details">
        <div className="energy-section-heading"><div><h3>Ожидают въезда</h3><p>Машины с действующим неиспользованным временным пропуском.</p></div><b>{expectedTemporary.length}</b></div>
        {expectedTemporary.length ? <div className="energy-vehicle-list">{expectedTemporary.map(pass => <button type="button" key={pass.id} className="energy-vehicle-row energy-vehicle-row-clickable" onClick={() => setSelected({ kind: 'temporary', pass })}>
          <span className="energy-plate">{pass.plate_number}</span><span className="energy-vehicle-meta"><strong>Временный пропуск</strong><small><Clock3 size={13}/> Заказан: {dateTime(pass.created_at, true)}</small></span><span className="energy-open-link">Открыть <ChevronRight size={15}/></span>
        </button>)}</div> : <div className="energy-empty"><CarFront size={24}/><strong>Ожидающих въезда нет</strong></div>}
      </section>}

      <section className="energy-search-card">
        <label htmlFor="energy-search">Проверить госномер при въезде</label>
        <div className="energy-search-row"><Search size={20}/><input id="energy-search" value={search} onChange={event => { setSearch(event.target.value); setSelected(null) }} placeholder="Введите госномер автомобиля..."/></div>
        {search.trim() && <div className="energy-search-results">
          {matches.length ? matches.map((match, index) => <button key={`${match.kind}-${match.pass.id}`} className={`energy-result ${match.kind}`} onClick={() => setSelected(match.kind === 'temporary' ? { kind: 'temporary', pass: match.pass } : { kind: 'permanent', pass: match.pass, visit: match.visit })}>
            <span><strong>{match.pass.plate_number}</strong><small>{match.kind === 'temporary' ? `Временный пропуск · ${statusLabel(match.pass)}` : `Постоянный пропуск · ${match.visit ? 'На территории' : match.pass.is_active ? 'Действует' : 'Отключён'}`}</small></span>
            <span className="energy-result-action">{index === 0 ? 'Проверить' : 'Открыть'}</span>
          </button>) : <div className="energy-no-match"><XCircle size={18}/> Совпадений не найдено. ТК Энергия не заказывала пропуск на данную машину.</div>}
        </div>}
      </section>

      {selectedTemporary && <section className="energy-selected">
        <div><span className="energy-eyebrow"><Ticket size={13}/> ВРЕМЕННЫЙ ПРОПУСК</span><h3>{selectedTemporary.plate_number}</h3><p>{statusLabel(selectedTemporary)} · заказан {dateTime(selectedTemporary.created_at, true)}</p>
          {permanentPasses.some(pass => pass.is_active && normalizePlate(pass.plate_normalized || pass.plate_number) === normalizePlate(selectedTemporary.plate_normalized || selectedTemporary.plate_number)) && <p className="energy-priority-note">Для этого госномера также оформлен постоянный пропуск. Сначала используется временный; постоянный останется действующим после его завершения.</p>}
          {selectedTemporary.status === 'exited' && <p className="energy-consumed-note">Этот временный пропуск уже использован. Для следующего въезда по временному пропуску требуется новый заказ.</p>}
        </div>
        {selectedTemporary.status === 'expected' ? <div className="energy-actions"><button className="energy-allow" onClick={() => void actTemporary(selectedTemporary, 'enter')}><LogIn size={17}/> Запустить на территорию</button><button className="energy-deny" onClick={() => void actTemporary(selectedTemporary, 'deny')}><XCircle size={17}/> Не запускать</button></div>
          : selectedTemporary.status === 'inside' ? <button className="energy-exit" onClick={() => void actTemporary(selectedTemporary, 'exit')}><LogOut size={17}/> Зафиксировать выезд</button>
          : <span className="energy-closed-status">{statusLabel(selectedTemporary)}</span>}
      </section>}

      {selectedPermanent && <section className="energy-selected">
        <div><span className="energy-eyebrow"><IdCard size={13}/> ПОСТОЯННЫЙ ПРОПУСК</span><h3>{selectedPermanent.plate_number}</h3>
          <p>{selectedPermanent.is_active ? selectedPermanentVisit ? `На территории · въезд ${dateTime(selectedPermanentVisit.entered_at)}` : 'Постоянный пропуск действует' : 'Постоянный пропуск отключён'}</p>
          <p className="energy-priority-note">Постоянный пропуск не расходуется после выезда и может использоваться повторно.</p>
        </div>
        {selectedPermanent.is_active && !selectedPermanentVisit ? <div className="energy-actions"><button className="energy-allow" onClick={() => void enterPermanent(selectedPermanent)}><LogIn size={17}/> Запустить на территорию</button><button className="energy-deny" onClick={() => denyPermanent(selectedPermanent)}><XCircle size={17}/> Не запускать</button></div>
          : selectedPermanent.is_active && selectedPermanentVisit ? <button className="energy-exit" onClick={() => void exitPermanent(selectedPermanentVisit, selectedPermanent)}><LogOut size={17}/> Зафиксировать выезд</button>
          : <span className="energy-closed-status">Пропуск отключён</span>}
      </section>}

      <section className="energy-history-card">
        <div className="energy-history-heading">
          <div><h3><History size={19}/> История въездов и выездов</h3><p>Выберите дату, чтобы посмотреть посещения по временным и постоянным пропускам.</p></div>
          <label className="energy-history-date" htmlFor="energy-history-date"><CalendarDays size={17}/><input id="energy-history-date" type="date" value={historyDate} onChange={event => setHistoryDate(event.target.value)}/></label>
        </div>
        {historyLoading ? <div className="energy-empty"><Clock3 size={22}/><span>Загружаем историю...</span></div> : historyRows.length ? <div className="energy-history-table-wrap">
          <table className="energy-history-table"><thead><tr><th>Госномер</th><th>Тип пропуска</th><th>Время въезда</th><th>Время выезда</th><th>Статус</th></tr></thead>
            <tbody>{historyRows.map(row => <tr key={row.id}><td><strong>{row.plate_number}</strong></td><td>{row.pass_kind}</td><td>{dateTime(row.entered_at)}</td><td>{dateTime(row.exited_at)}</td><td><span className={`energy-status ${row.exited_at ? 'exited' : 'inside'}`}>{row.status}</span></td></tr>)}</tbody>
          </table>
        </div> : <div className="energy-empty"><History size={24}/><strong>За выбранную дату въездов не было</strong><span>В истории сохраняются посещения по обоим типам пропусков.</span></div>}
        <div className="energy-history-footnote"><CheckCircle2 size={14}/> Время указано по Москве (МСК).</div>
      </section>
    </>}
  </div>
}
