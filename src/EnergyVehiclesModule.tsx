import { useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'
import type { Profile } from './types'
import { Search, Plus, RefreshCw, LogIn, LogOut, CheckCircle2, XCircle, CarFront, Clock3, ShieldCheck } from 'lucide-react'
import './energy-vehicles.css'

type Vehicle = {
  id: string; plate_number: string; status: 'expected' | 'inside' | 'denied' | 'exited'
  created_at: string; created_by: string; entered_at: string | null; entered_by: string | null
  exited_at: string | null; exited_by: string | null; updated_at: string
}
const normalizePlate = (v: string) => v.toUpperCase().replace(/[\s-]/g, '')
const plateDisplay = (v: string) => v.toUpperCase().replace(/\s+/g, ' ').trim()
const dateTime = (v: string | null) => v ? new Date(v).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'

export default function EnergyVehiclesModule({ profile, onNotice, onError }: { profile: Profile; onNotice: (v: string) => void; onError: (v: string) => void }) {
  const role = profile.portal_role || profile.role
  const isEnergy = role === 'energy'
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [plate, setPlate] = useState('')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<Vehicle | null>(null)
  const inside = vehicles.filter(v => v.status === 'inside')
  const expected = vehicles.filter(v => v.status === 'expected')
  const normalizedSearch = normalizePlate(search)
  const matches = useMemo(() => normalizedSearch ? vehicles.filter(v => normalizePlate(v.plate_number).includes(normalizedSearch)).slice(0, 8) : [], [vehicles, normalizedSearch])

  const load = async () => {
    if (!supabase) return
    setLoading(true)
    const { data, error } = await supabase.from('energy_vehicle_passes').select('*').order('created_at', { ascending: false }).limit(500)
    if (error) onError(error.message)
    else setVehicles((data || []) as Vehicle[])
    setLoading(false)
  }
  useEffect(() => { void load() }, [])

  const register = async () => {
    if (!supabase) return
    const value = plateDisplay(plate)
    if (normalizePlate(value).length < 5) { onError('Проверьте госномер.'); return }
    setLoading(true)
    const { error } = await supabase.from('energy_vehicle_passes').insert({ plate_number: value, plate_normalized: normalizePlate(value), created_by: profile.id, status: 'expected' })
    setLoading(false)
    if (error) { onError(error.code === '23505' ? 'Этот госномер уже зарегистрирован и ожидает въезда или находится на территории.' : error.message); return }
    setPlate(''); onNotice('Машина зарегистрирована. СБ увидит её в списке ожидаемых.'); await load()
  }

  const act = async (vehicle: Vehicle, action: 'enter' | 'deny' | 'exit') => {
    if (!supabase) return
    const patch = action === 'enter' ? { status: 'inside', entered_at: new Date().toISOString(), entered_by: profile.id }
      : action === 'deny' ? { status: 'denied' }
      : { status: 'exited', exited_at: new Date().toISOString(), exited_by: profile.id }
    const { error } = await supabase.from('energy_vehicle_passes').update(patch).eq('id', vehicle.id)
    if (error) { onError(error.message); return }
    onNotice(action === 'enter' ? `Въезд ${vehicle.plate_number} зафиксирован.` : action === 'exit' ? `Выезд ${vehicle.plate_number} зафиксирован.` : `Для ${vehicle.plate_number} отказано во въезде.`)
    setSelected(null); await load()
  }

  const statusLabel = (v: Vehicle) => v.status === 'inside' ? 'На территории' : v.status === 'expected' ? 'Ожидает въезда' : v.status === 'denied' ? 'Отказано' : 'Выехала'
  return <div className="energy-vehicles">
    <header className="energy-header">
      <div><span className="energy-eyebrow"><ShieldCheck size={14}/> РАСПРЕДЕЛИТЕЛЬНЫЙ ЦЕНТР · ТК ЭНЕРГИЯ</span><h2>{isEnergy ? 'Регистрация машин' : 'ТК Энергия'}</h2><p>{isEnergy ? 'Укажите госномер ожидаемой машины. Дату приезда указывать не нужно.' : 'Проверка пропуска, фиксация въезда и выезда машин арендатора.'}</p></div>
      <button className="energy-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={16}/> Обновить</button>
    </header>

    {isEnergy ? <section className="energy-register-card">
      <label htmlFor="energy-plate">Государственный номер автомобиля</label>
      <div className="energy-register-row"><input id="energy-plate" value={plate} onChange={e => setPlate(e.target.value.toUpperCase())} placeholder="Например, А123ВС 750" maxLength={16} onKeyDown={e => { if (e.key === 'Enter') void register() }}/><button onClick={() => void register()} disabled={loading || !plate.trim()}><Plus size={17}/> Зарегистрировать</button></div>
      <small>После регистрации госномер появится в списке для проверки на КПП.</small>
    </section> : <>
      <section className="energy-stats">
        <article className="energy-stat energy-stat-inside"><span>Сейчас на территории</span><strong>{inside.length}</strong><small>машин ТК Энергия</small></article>
        <article className="energy-stat energy-stat-expected"><span>Ожидают въезда</span><strong>{expected.length}</strong><small>зарегистрированных машин</small></article>
      </section>
      <section className="energy-search-card">
        <label htmlFor="energy-search">Проверить госномер при въезде</label>
        <div className="energy-search-row"><Search size={20}/><input id="energy-search" value={search} onChange={e => { setSearch(e.target.value); setSelected(null) }} placeholder="Введите госномер автомобиля..."/></div>
        {search.trim() && <div className="energy-search-results">
          {matches.length ? matches.map(v => <button key={v.id} className={`energy-result ${v.status}`} onClick={() => setSelected(v)}><span><strong>{v.plate_number}</strong><small>{statusLabel(v)} · регистрация {dateTime(v.created_at)}</small></span><span className="energy-result-action">Открыть</span></button>) : <div className="energy-no-match"><XCircle size={18}/> Совпадений не найдено. Машина не зарегистрирована Энергией.</div>}
        </div>}
      </section>
      {selected && <section className="energy-selected">
        <div><span className="energy-eyebrow">РЕЗУЛЬТАТ ПРОВЕРКИ</span><h3>{selected.plate_number}</h3><p>{statusLabel(selected)} · заявка от {dateTime(selected.created_at)}</p></div>
        {selected.status === 'expected' ? <div className="energy-actions"><button className="energy-allow" onClick={() => void act(selected, 'enter')}><LogIn size={17}/> Запустить на территорию</button><button className="energy-deny" onClick={() => void act(selected, 'deny')}><XCircle size={17}/> Не запускать</button></div> : selected.status === 'inside' ? <button className="energy-exit" onClick={() => void act(selected, 'exit')}><LogOut size={17}/> Зафиксировать выезд</button> : <span className="energy-closed-status">{statusLabel(selected)}</span>}
      </section>}
      <section className="energy-inside-list">
        <div className="energy-section-heading"><div><h3><CarFront size={19}/> Машины на территории</h3><p>Список обновляется после фиксации въезда и выезда</p></div><b>{inside.length}</b></div>
        {inside.length ? <div className="energy-vehicle-list">{inside.map(v => <article key={v.id} className="energy-vehicle-row"><div className="energy-plate">{v.plate_number}</div><div className="energy-vehicle-meta"><strong>На территории</strong><small><Clock3 size={13}/> Въезд: {dateTime(v.entered_at)}</small></div><button onClick={() => void act(v, 'exit')}><LogOut size={15}/> Выехала</button></article>)}</div> : <div className="energy-empty"><CarFront size={25}/><strong>Машин ТК Энергия на территории нет</strong><span>После въезда они появятся здесь.</span></div>}
      </section>
    </>}
    {isEnergy && <section className="energy-register-list"><div className="energy-section-heading"><div><h3>Последние регистрации</h3><p>Зарегистрированные госномера</p></div><b>{vehicles.length}</b></div>{vehicles.slice(0, 12).map(v => <div className="energy-compact-row" key={v.id}><strong>{v.plate_number}</strong><span className={`energy-status ${v.status}`}>{statusLabel(v)}</span><small>{dateTime(v.created_at)}</small></div>)}</section>}
  </div>
}
