import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import type { Profile } from './types'
import {
  Search, Plus, LogIn, LogOut, XCircle, CarFront, Clock3, ShieldCheck,
  CalendarDays, History, ChevronRight, CheckCircle2,
} from 'lucide-react'
import './energy-vehicles.css'

type VehicleStatus = 'expected' | 'inside' | 'denied' | 'exited'
type Vehicle = {
  id: string
  plate_number: string
  plate_normalized: string
  status: VehicleStatus
  created_at: string
  created_by: string
  entered_at: string | null
  entered_by: string | null
  exited_at: string | null
  exited_by: string | null
  updated_at: string
}
type DashboardFilter = 'inside' | 'expected' | null

const MOSCOW_TIME_ZONE = 'Europe/Moscow'
const normalizePlate = (value: string) => value.toUpperCase().replace(/[\s-]/g, '')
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
  // Московское время постоянно UTC+3. Передаём границы дня в UTC для фильтра Supabase.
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
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [plate, setPlate] = useState('')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<Vehicle | null>(null)
  const [dashboardFilter, setDashboardFilter] = useState<DashboardFilter>(null)
  const [historyDate, setHistoryDate] = useState(moscowDateValue())
  const [historyRows, setHistoryRows] = useState<Vehicle[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const loadingRef = useRef(false)

  const inside = vehicles.filter(vehicle => vehicle.status === 'inside')
  const expected = vehicles.filter(vehicle => vehicle.status === 'expected')
  const normalizedSearch = normalizePlate(search)
  const matches = useMemo(() => normalizedSearch
    ? vehicles.filter(vehicle => normalizePlate(vehicle.plate_number).includes(normalizedSearch)).slice(0, 8)
    : [], [vehicles, normalizedSearch])

  const load = useCallback(async () => {
    if (!supabase || loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('energy_vehicle_passes')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1000)
      if (error) onError(error.message)
      else setVehicles((data || []) as Vehicle[])
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось загрузить список машин.')
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }, [onError])

  const loadHistory = useCallback(async (date: string) => {
    if (!supabase || !date) return
    setHistoryLoading(true)
    try {
      const bounds = moscowDayBounds(date)
      const { data, error } = await supabase
        .from('energy_vehicle_passes')
        .select('*')
        .not('entered_at', 'is', null)
        .gte('entered_at', bounds.start)
        .lt('entered_at', bounds.end)
        .order('entered_at', { ascending: false })
        .limit(1000)
      if (error) onError(error.message)
      else setHistoryRows((data || []) as Vehicle[])
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось загрузить историю въездов.')
    } finally {
      setHistoryLoading(false)
    }
  }, [onError])

  useEffect(() => {
    void load()
    if (!isEnergy) void loadHistory(historyDate)
    const interval = window.setInterval(() => {
      void load()
      if (!isEnergy) void loadHistory(historyDate)
    }, 60_000)
    return () => window.clearInterval(interval)
  }, [load, loadHistory, historyDate, isEnergy])

  const register = async () => {
    if (!supabase) return
    const value = plateDisplay(plate)
    if (normalizePlate(value).length < 5) {
      onError('Проверьте госномер.')
      return
    }
    setLoading(true)
    const { error } = await supabase.from('energy_vehicle_passes').insert({
      plate_number: value,
      plate_normalized: normalizePlate(value),
      created_by: profile.id,
      status: 'expected',
    })
    setLoading(false)
    if (error) {
      onError(error.code === '23505'
        ? 'Для этого госномера уже есть действующий пропуск: машина ожидает въезда или находится на территории.'
        : error.message)
      return
    }
    setPlate('')
    onNotice('Пропуск зарегистрирован. СБ увидит машину в списке ожидающих въезда.')
    await load()
  }

  const act = async (vehicle: Vehicle, action: 'enter' | 'deny' | 'exit') => {
    if (!supabase) return
    const nextStatus: VehicleStatus = action === 'enter' ? 'inside' : action === 'deny' ? 'denied' : 'exited'
    // Сравнение с исходным статусом защищает от повторного клика и параллельного изменения записи.
    const { data, error } = await supabase
      .from('energy_vehicle_passes')
      .update({ status: nextStatus })
      .eq('id', vehicle.id)
      .eq('status', vehicle.status)
      .select('id')
      .maybeSingle()

    if (error) {
      onError(error.message)
      return
    }
    if (!data) {
      onError('Статус пропуска уже изменился. Обновите список и проверьте машину повторно.')
      await load()
      return
    }

    onNotice(action === 'enter'
      ? `Въезд ${vehicle.plate_number} зафиксирован.`
      : action === 'exit'
        ? `Выезд ${vehicle.plate_number} зафиксирован. Пропуск израсходован; для следующего въезда Энергии нужно зарегистрировать новый.`
        : `Для ${vehicle.plate_number} отказано во въезде.`)
    setSelected(null)
    await load()
    if (!isEnergy) await loadHistory(historyDate)
  }

  const statusLabel = (vehicle: Vehicle) => {
    if (vehicle.status === 'inside') return 'На территории'
    if (vehicle.status === 'expected') return 'Ожидает въезда'
    if (vehicle.status === 'denied') return 'Отказано во въезде'
    return 'Пропуск использован'
  }

  const activeDashboardVehicles = dashboardFilter === 'inside' ? inside : expected
  const dashboardTitle = dashboardFilter === 'inside' ? 'Сейчас на территории' : 'Ожидают въезда'

  return <div className="energy-vehicles">
    <header className="energy-header">
      <div>
        <span className="energy-eyebrow"><ShieldCheck size={14}/> РАСПРЕДЕЛИТЕЛЬНЫЙ ЦЕНТР · ТК ЭНЕРГИЯ</span>
        <h2>{isEnergy ? 'Регистрация машин' : 'ТК Энергия'}</h2>
        <p>{isEnergy
          ? 'Укажите госномер ожидаемой машины. Дату приезда указывать не нужно.'
          : 'Проверка пропусков, контроль въезда и выезда, история посещений.'}</p>
      </div>
      <div className="energy-auto-refresh"><Clock3 size={14}/> Автообновление каждые 60 сек.</div>
    </header>

    {isEnergy ? <>
      <section className="energy-register-card">
        <label htmlFor="energy-plate">Государственный номер автомобиля</label>
        <div className="energy-register-row">
          <input
            id="energy-plate"
            value={plate}
            onChange={event => setPlate(event.target.value.toUpperCase())}
            placeholder="Например, А123ВС 750"
            maxLength={16}
            onKeyDown={event => { if (event.key === 'Enter') void register() }}
          />
          <button onClick={() => void register()} disabled={loading || !plate.trim()}><Plus size={17}/> Зарегистрировать</button>
        </div>
        <small>После въезда и выезда пропуск будет израсходован. Для следующего въезда нужно зарегистрировать госномер заново.</small>
      </section>
      <section className="energy-register-list">
        <div className="energy-section-heading">
          <div><h3>Последние регистрации</h3><p>История заказанных пропусков</p></div>
          <b>{vehicles.length}</b>
        </div>
        {vehicles.slice(0, 12).map(vehicle => <div className="energy-compact-row" key={vehicle.id}>
          <strong>{vehicle.plate_number}</strong>
          <span className={`energy-status ${vehicle.status}`}>{statusLabel(vehicle)}</span>
          <small>{dateTime(vehicle.created_at, true)}</small>
        </div>)}
        {!vehicles.length && <div className="energy-empty"><CarFront size={24}/><strong>Регистраций пока нет</strong></div>}
      </section>
    </> : <>
      <section className="energy-stats" aria-label="Сводка по машинам ТК Энергия">
        <button
          type="button"
          className={`energy-stat energy-stat-inside ${dashboardFilter === 'inside' ? 'active' : ''}`}
          onClick={() => setDashboardFilter(current => current === 'inside' ? null : 'inside')}
          aria-expanded={dashboardFilter === 'inside'}
        >
          <span>Сейчас на территории</span><strong>{inside.length}</strong><small>машин ТК Энергия · нажмите, чтобы посмотреть</small>
        </button>
        <button
          type="button"
          className={`energy-stat energy-stat-expected ${dashboardFilter === 'expected' ? 'active' : ''}`}
          onClick={() => setDashboardFilter(current => current === 'expected' ? null : 'expected')}
          aria-expanded={dashboardFilter === 'expected'}
        >
          <span>Ожидают въезда</span><strong>{expected.length}</strong><small>действующих пропусков · нажмите, чтобы посмотреть</small>
        </button>
      </section>

      {dashboardFilter && <section className="energy-dashboard-details">
        <div className="energy-section-heading">
          <div><h3>{dashboardTitle}</h3><p>{dashboardFilter === 'inside' ? 'Машины, въезд которых зафиксирован.' : 'Машины с зарегистрированным, ещё не использованным пропуском.'}</p></div>
          <b>{activeDashboardVehicles.length}</b>
        </div>
        {activeDashboardVehicles.length ? <div className="energy-vehicle-list">
          {activeDashboardVehicles.map(vehicle => <button type="button" key={vehicle.id} className="energy-vehicle-row energy-vehicle-row-clickable" onClick={() => setSelected(vehicle)}>
            <span className="energy-plate">{vehicle.plate_number}</span>
            <span className="energy-vehicle-meta">
              <strong>{statusLabel(vehicle)}</strong>
              <small><Clock3 size={13}/> {dashboardFilter === 'inside' ? `Въезд: ${dateTime(vehicle.entered_at)}` : `Регистрация: ${dateTime(vehicle.created_at, true)}`}</small>
            </span>
            <span className="energy-open-link">Открыть <ChevronRight size={15}/></span>
          </button>)}
        </div> : <div className="energy-empty"><CarFront size={24}/><strong>{dashboardFilter === 'inside' ? 'Машин на территории нет' : 'Ожидающих въезда нет'}</strong></div>}
      </section>}

      <section className="energy-search-card">
        <label htmlFor="energy-search">Проверить госномер при въезде</label>
        <div className="energy-search-row"><Search size={20}/><input id="energy-search" value={search} onChange={event => { setSearch(event.target.value); setSelected(null) }} placeholder="Введите госномер автомобиля..."/></div>
        {search.trim() && <div className="energy-search-results">
          {matches.length ? matches.map(vehicle => <button key={vehicle.id} className={`energy-result ${vehicle.status}`} onClick={() => setSelected(vehicle)}>
            <span><strong>{vehicle.plate_number}</strong><small>{statusLabel(vehicle)} · регистрация {dateTime(vehicle.created_at, true)}</small></span>
            <span className="energy-result-action">Открыть</span>
          </button>) : <div className="energy-no-match"><XCircle size={18}/> Совпадений не найдено. Машина не зарегистрирована Энергией.</div>}
        </div>}
      </section>

      {selected && <section className="energy-selected">
        <div>
          <span className="energy-eyebrow">РЕЗУЛЬТАТ ПРОВЕРКИ</span>
          <h3>{selected.plate_number}</h3>
          <p>{statusLabel(selected)} · заявка от {dateTime(selected.created_at, true)}</p>
          {selected.status === 'exited' && <p className="energy-consumed-note">Этот пропуск уже использован. Для следующего въезда требуется новая регистрация ТК Энергия.</p>}
        </div>
        {selected.status === 'expected' ? <div className="energy-actions">
          <button className="energy-allow" onClick={() => void act(selected, 'enter')}><LogIn size={17}/> Запустить на территорию</button>
          <button className="energy-deny" onClick={() => void act(selected, 'deny')}><XCircle size={17}/> Не запускать</button>
        </div> : selected.status === 'inside'
          ? <button className="energy-exit" onClick={() => void act(selected, 'exit')}><LogOut size={17}/> Зафиксировать выезд</button>
          : <span className="energy-closed-status">{selected.status === 'exited' ? 'Пропуск израсходован' : 'Въезд не разрешён'}</span>}
      </section>}

      <section className="energy-history-card">
        <div className="energy-history-heading">
          <div><h3><History size={19}/> История въездов и выездов</h3><p>Выберите дату, чтобы посмотреть все машины, въехавшие в этот день.</p></div>
          <label className="energy-history-date" htmlFor="energy-history-date"><CalendarDays size={17}/><input id="energy-history-date" type="date" value={historyDate} onChange={event => setHistoryDate(event.target.value)}/></label>
        </div>
        {historyLoading ? <div className="energy-empty"><Clock3 size={22}/><span>Загружаем историю...</span></div> : historyRows.length ? <div className="energy-history-table-wrap">
          <table className="energy-history-table">
            <thead><tr><th>Госномер</th><th>Время въезда</th><th>Время выезда</th><th>Статус</th></tr></thead>
            <tbody>{historyRows.map(vehicle => <tr key={vehicle.id}>
              <td><strong>{vehicle.plate_number}</strong></td>
              <td>{dateTime(vehicle.entered_at)}</td>
              <td>{dateTime(vehicle.exited_at)}</td>
              <td><span className={`energy-status ${vehicle.status}`}>{vehicle.status === 'inside' ? 'На территории' : 'Выехала'}</span></td>
            </tr>)}</tbody>
          </table>
        </div> : <div className="energy-empty"><History size={24}/><strong>За выбранную дату въездов не было</strong><span>История сохраняется после каждого подтверждённого въезда.</span></div>}
        <div className="energy-history-footnote"><CheckCircle2 size={14}/> Время указано по Москве (МСК).</div>
      </section>
    </>}
  </div>
}
