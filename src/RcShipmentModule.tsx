import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  AlertCircle, Ban, CalendarClock, CalendarDays, Check, CheckCircle2, ChevronLeft, ChevronRight,
  ClipboardList, Clock3, Copy, Download, FileClock, Plus, Printer, RefreshCw, Route, Save, Settings2,
  ShieldCheck, Snowflake, Truck, Undo2, Users, Warehouse, X, MoreVertical, Pencil, ListOrdered
} from 'lucide-react'
import { supabase } from './lib/supabase'

type RcPage = 'shipment' | 'references' | 'schedules'
type RcProfile = { id: string; role: string; portal_role?: string | null; position_title?: string | null }
type BusinessUnitOption = { id: string; code: string; name: string }
type LoaderOption = { id: string; full_name: string; is_active: boolean }
type VehicleOption = { id: string; vehicle_number: string; phone: string | null; driver_name: string | null; is_active: boolean }
type GateOption = { id: string; gate_name: string; sort_order: number; is_active: boolean }
type ShipmentRow = {
  id: string
  shipment_date: string
  business_unit_id: string
  is_double_trip: boolean
  second_business_unit_id: string | null
  driver_name: string | null
  schedule_id: string | null
  scheduled_sequence: number | null
  display_order: number | null
  is_extra: boolean
  is_refrigerated: boolean
  is_not_redeemed: boolean
  is_return_trip: boolean
  return_source_active: boolean
  transport_request_id: string | null
  return_request_no: number | null
  return_transport_date: string | null
  moved_from_shipment_id: string | null
  moved_to_shipment_id: string | null
  moved_from_date: string | null
  moved_to_date: string | null
  plan_time: string | null
  trip_number: string | null
  arrival_time: string | null
  gate: string | null
  loading_start: string | null
  loading_end: string | null
  departure_time: string | null
  loader_id: string | null
  vehicle_number: string | null
  phone: string | null
  kdkz: number | null
  im_stock: number | null
  total_kdkz_stock: number
  kdk: number | null
  auto_fill_move: number | null
  total_quantity: number
  updated_at?: string
}
type ScheduleDraft = { id?: string; business_unit_id: string; weekday: number; machine_count: number; planned_time: string; is_active: boolean; is_double_trip: boolean; intermediate_business_unit_id: string | null; is_refrigerated: boolean }

const weekdays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье']
const weekShort = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const todayMsk = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const y = Number(parts.find((p) => p.type === 'year')?.value)
  const m = Number(parts.find((p) => p.type === 'month')?.value)
  const d = Number(parts.find((p) => p.type === 'day')?.value)
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
const toISO = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const parseISO = (value: string) => new Date(`${value}T00:00:00`)
const tomorrowMsk = () => { const date = parseISO(todayMsk()); date.setDate(date.getDate() + 1); return toISO(date) }
const monthLabel = (value: Date) => value.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })
const dateLong = (value: string) => parseISO(value).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long' })
const dateShort = (value: string) => parseISO(value).toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' })
const num = (value: number | null | undefined) => value === null || value === undefined ? '' : String(value)
const normalizeTime = (value: string | null | undefined) => value ? value.slice(0, 5) : ''
const normalizeShipmentFieldValue = (field: keyof ShipmentRow, value: unknown): unknown => {
  if (['arrival_time', 'loading_start', 'loading_end', 'departure_time'].includes(field)) {
    return normalizeTime(typeof value === 'string' ? value : null) || null
  }
  if (['plan_time', 'trip_number', 'gate', 'vehicle_number', 'phone', 'driver_name'].includes(field)) {
    return typeof value === 'string' ? value.trim() || null : null
  }
  if (['kdkz', 'im_stock', 'kdk', 'auto_fill_move'].includes(field)) {
    return value === null || value === undefined || value === '' ? null : Number(value)
  }
  if (['is_double_trip', 'is_refrigerated', 'is_not_redeemed'].includes(field)) return Boolean(value)
  if (['business_unit_id', 'second_business_unit_id', 'loader_id'].includes(field)) return value || null
  return value ?? null
}
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Не удалось выполнить операцию.'

const withTimeout = <T,>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => reject(new Error(message)), timeoutMs)
    promise.then(
      (value) => { window.clearTimeout(timeoutId); resolve(value) },
      (error) => { window.clearTimeout(timeoutId); reject(error) }
    )
  })

const renderReportSheetToPng = (element: HTMLElement): Promise<Blob> => new Promise((resolve, reject) => {
  let settled = false
  let timeoutId = 0
  const finishResolve = (blob: Blob) => {
    if (settled) return
    settled = true
    if (timeoutId) window.clearTimeout(timeoutId)
    resolve(blob)
  }
  const finishReject = (error: Error) => {
    if (settled) return
    settled = true
    if (timeoutId) window.clearTimeout(timeoutId)
    reject(error)
  }
  timeoutId = window.setTimeout(() => finishReject(new Error('Формирование изображения заняло слишком много времени. Попробуйте ещё раз.')), 12000)
  try {
    // Draw the report with native Canvas primitives instead of serializing the DOM
    // into SVG foreignObject. foreignObject can load cross-origin fonts/assets and
    // taint the canvas, making toBlob() fail with a SecurityError.
    const bounds = element.getBoundingClientRect()
    const width = Math.ceil(Math.max(bounds.width, element.scrollWidth))
    const height = Math.ceil(Math.max(bounds.height, element.scrollHeight))
    if (!width || !height) {
      finishReject(new Error('Не удалось определить размер отчёта.'))
      return
    }

    const scale = Math.min(2, 10000 / Math.max(width, height), Math.sqrt(24000000 / (width * height)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) {
      finishReject(new Error('Браузер не смог подготовить изображение отчёта.'))
      return
    }

    context.scale(scale, scale)
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.textBaseline = 'middle'

    const rootRect = element.getBoundingClientRect()
    const positionOf = (node: Element) => {
      const rect = node.getBoundingClientRect()
      return {
        x: rect.left - rootRect.left + element.scrollLeft,
        y: rect.top - rootRect.top + element.scrollTop,
        width: rect.width,
        height: rect.height
      }
    }
    const textOf = (node: Element) => (node.textContent || '').replace(/\s+/g, ' ').trim()
    const fontOf = (style: CSSStyleDeclaration, minimum = 6) => {
      const size = Math.max(minimum, Number.parseFloat(style.fontSize) || 9)
      const weightValue = Number.parseInt(style.fontWeight, 10)
      const weight = Number.isFinite(weightValue) && weightValue >= 600 || style.fontWeight === 'bold' ? '700' : '400'
      return { size, weight, font: `${weight} ${size}px Arial, Helvetica, sans-serif`, color: style.color || '#203449' }
    }
    const drawTextElement = (node: Element, overrideText?: string) => {
      const text = overrideText ?? textOf(node)
      if (!text) return
      const box = positionOf(node)
      const style = window.getComputedStyle(node)
      const font = fontOf(style)
      context.font = font.font
      context.fillStyle = font.color
      const align = style.textAlign
      context.textAlign = align === 'center' || align === 'right' ? align : 'left'
      const x = align === 'center' ? box.x + box.width / 2 : align === 'right' ? box.x + box.width : box.x
      context.fillText(text, x, box.y + box.height / 2, Math.max(1, box.width))
      context.textAlign = 'left'
    }
    const drawChip = (node: HTMLElement) => {
      const box = positionOf(node)
      const style = window.getComputedStyle(node)
      const background = style.backgroundColor
      const borderColor = style.borderTopColor
      const radius = Number.parseFloat(style.borderTopLeftRadius) || 5
      const r = Math.min(radius, box.width / 2, box.height / 2)
      context.beginPath()
      context.moveTo(box.x + r, box.y)
      context.lineTo(box.x + box.width - r, box.y)
      context.quadraticCurveTo(box.x + box.width, box.y, box.x + box.width, box.y + r)
      context.lineTo(box.x + box.width, box.y + box.height - r)
      context.quadraticCurveTo(box.x + box.width, box.y + box.height, box.x + box.width - r, box.y + box.height)
      context.lineTo(box.x + r, box.y + box.height)
      context.quadraticCurveTo(box.x, box.y + box.height, box.x, box.y + box.height - r)
      context.lineTo(box.x, box.y + r)
      context.quadraticCurveTo(box.x, box.y, box.x + r, box.y)
      context.closePath()
      context.fillStyle = background && background !== 'rgba(0, 0, 0, 0)' ? background : '#f5f8fb'
      context.fill()
      context.strokeStyle = borderColor || '#dce5ed'
      context.lineWidth = 1
      context.stroke()

      const strong = node.querySelector('b')
      if (!strong) {
        drawTextElement(node)
        return
      }
      const paddingLeft = Number.parseFloat(style.paddingLeft) || 0
      const paddingRight = Number.parseFloat(style.paddingRight) || 0
      const strongText = textOf(strong)
      const restText = textOf(node).replace(strongText, '').trim()
      const normalFont = fontOf(style)
      const strongFont = fontOf(window.getComputedStyle(strong))
      context.textAlign = 'left'
      context.textBaseline = 'middle'
      context.font = strongFont.font
      context.fillStyle = strongFont.color
      const textX = box.x + paddingLeft
      context.fillText(strongText, textX, box.y + box.height / 2)
      if (restText) {
        const strongWidth = context.measureText(strongText).width
        context.font = normalFont.font
        context.fillStyle = normalFont.color
        context.fillText(restText, textX + strongWidth + 4, box.y + box.height / 2, Math.max(1, box.width - paddingLeft - paddingRight - strongWidth - 4))
      }
    }

    // Sheet frame and the report heading.
    context.strokeStyle = '#dce5ed'
    context.lineWidth = 1
    context.strokeRect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1))
    const brand = element.querySelector('.rc-report-brand')
    const title = element.querySelector('.rc-daily-report-header h2')
    const reportDate = element.querySelector('.rc-daily-report-header p')
    if (brand) drawTextElement(brand)
    if (title) drawTextElement(title)
    if (reportDate) drawTextElement(reportDate)

    const summary = element.querySelector('.rc-report-summary')
    if (summary) summary.querySelectorAll<HTMLElement>('span').forEach(drawChip)

    const reportHeader = element.querySelector<HTMLElement>('.rc-daily-report-header')
    if (reportHeader) {
      const headerBox = positionOf(reportHeader)
      const style = window.getComputedStyle(reportHeader)
      const borderWidth = Number.parseFloat(style.borderBottomWidth) || 2
      context.fillStyle = style.borderBottomColor || '#2386b8'
      context.fillRect(headerBox.x, headerBox.y + headerBox.height - borderWidth, headerBox.width, borderWidth)
    }

    // Rebuild the table from its live DOM cells. Text and borders are painted
    // directly, so no external image, webfont, stylesheet or SVG resource is used.
    const table = element.querySelector<HTMLTableElement>('.rc-daily-report-table')
    if (table) {
      const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>('tr'))
      rows.forEach((row) => {
        const cells = Array.from(row.cells)
        cells.forEach((cell) => {
          const box = positionOf(cell)
          if (!box.width || !box.height) return
          const cellStyle = window.getComputedStyle(cell)
          const rowStyle = window.getComputedStyle(row)
          const ownBackground = cellStyle.backgroundColor
          const rowBackground = rowStyle.backgroundColor
          const background = ownBackground && ownBackground !== 'rgba(0, 0, 0, 0)'
            ? ownBackground
            : rowBackground && rowBackground !== 'rgba(0, 0, 0, 0)' ? rowBackground : '#ffffff'
          context.fillStyle = background
          context.fillRect(box.x, box.y, box.width, box.height)
          context.strokeStyle = cellStyle.borderTopColor || '#d7e1e9'
          context.lineWidth = Math.max(0.7, Number.parseFloat(cellStyle.borderTopWidth) || 1)
          context.strokeRect(box.x + 0.35, box.y + 0.35, Math.max(0, box.width - 0.7), Math.max(0, box.height - 0.7))

          const paddingLeft = Number.parseFloat(cellStyle.paddingLeft) || 4
          const paddingRight = Number.parseFloat(cellStyle.paddingRight) || 4
          const paddingTop = Number.parseFloat(cellStyle.paddingTop) || 3
          const paddingBottom = Number.parseFloat(cellStyle.paddingBottom) || 3
          const contentWidth = Math.max(8, box.width - paddingLeft - paddingRight - 2)
          const textItems: { text: string; style: CSSStyleDeclaration; marginTop: number }[] = []
          // React may split one visually continuous inline value into several
          // adjacent text nodes (for example: "18:15", " – ", "20:55").
          // Merge those nodes before wrapping so the Canvas export preserves the
          // same inline layout as the HTML table instead of stacking each part.
          let pendingInlineText = ''
          const flushInlineText = () => {
            const text = pendingInlineText.replace(/\s+/g, ' ').trim()
            if (text) textItems.push({ text, style: cellStyle, marginTop: 0 })
            pendingInlineText = ''
          }
          Array.from(cell.childNodes).forEach((child) => {
            if (child.nodeType === Node.TEXT_NODE) {
              pendingInlineText += child.textContent || ''
            } else if (child.nodeType === Node.ELEMENT_NODE) {
              const childElement = child as HTMLElement
              if (childElement.tagName.toLowerCase() === 'svg') return
              flushInlineText()
              const text = textOf(childElement)
              if (text) {
                const childStyle = window.getComputedStyle(childElement)
                textItems.push({ text, style: childStyle, marginTop: Number.parseFloat(childStyle.marginTop) || 0 })
              }
            }
          })
          flushInlineText()
          if (!textItems.length) {
            const text = textOf(cell)
            if (text) textItems.push({ text, style: cellStyle, marginTop: 0 })
          }

          const wrappedItems = textItems.map((item) => {
            const font = fontOf(item.style, 5.5)
            context.font = font.font
            const words = item.text.split(/\s+/)
            const lines: string[] = []
            let line = ''
            words.forEach((word) => {
              const candidate = line ? `${line} ${word}` : word
              if (line && context.measureText(candidate).width > contentWidth) {
                lines.push(line)
                line = word
              } else line = candidate
            })
            if (line) lines.push(line)
            const lineHeightValue = Number.parseFloat(item.style.lineHeight)
            const lineHeight = Number.isFinite(lineHeightValue) ? lineHeightValue : font.size * 1.25
            return { ...item, font, lines, lineHeight }
          })
          const contentHeight = wrappedItems.reduce((sum, item) => sum + item.lines.length * item.lineHeight + item.marginTop, 0)
          const verticalAlign = cellStyle.verticalAlign
          let cursorY = box.y + paddingTop + (verticalAlign === 'middle' ? Math.max(0, (box.height - paddingTop - paddingBottom - contentHeight) / 2) : 0)
          wrappedItems.forEach((item) => {
            cursorY += item.marginTop
            context.font = item.font.font
            context.fillStyle = item.font.color
            context.textAlign = cellStyle.textAlign === 'center' ? 'center' : cellStyle.textAlign === 'right' ? 'right' : 'left'
            const textX = context.textAlign === 'center'
              ? box.x + box.width / 2
              : context.textAlign === 'right' ? box.x + box.width - paddingRight : box.x + paddingLeft
            item.lines.forEach((line) => {
              context.fillText(line, textX, cursorY + item.font.size, contentWidth)
              cursorY += item.lineHeight
            })
          })
          context.textAlign = 'left'
        })
      })
    }

    // Footer labels and its top separator.
    const footer = element.querySelector<HTMLElement>('.rc-daily-report-footer')
    if (footer) {
      const footerBox = positionOf(footer)
      const footerStyle = window.getComputedStyle(footer)
      const borderWidth = Number.parseFloat(footerStyle.borderTopWidth) || 1
      context.fillStyle = footerStyle.borderTopColor || '#dce4eb'
      context.fillRect(footerBox.x, footerBox.y, footerBox.width, borderWidth)
      footer.querySelectorAll('span').forEach((node) => drawTextElement(node))
    }

    canvas.toBlob((blob) => {
      if (blob && blob.size > 0) finishResolve(blob)
      else finishReject(new Error('Не удалось сформировать PNG-изображение отчёта.'))
    }, 'image/png')
  } catch (error) {
    finishReject(error instanceof Error ? error : new Error('Не удалось подготовить изображение отчёта.'))
  }
})

const downloadReportPng = (blob: Blob, date: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `itogi-otgruzki-${date}.png`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const normalizeVehicleKey = (value: string) => value.trim().replace(/[\s-]+/g, '').toLocaleUpperCase('ru-RU')
const normalizePhoneKey = (value: string) => { const digits = value.replace(/\D/g, ''); return digits.length >= 10 ? digits.slice(-10) : digits }
const normalizeDriverKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU')
const moneylessTotal = (row: ShipmentRow) => (Number(row.kdkz) || 0) + (Number(row.im_stock) || 0)
const movementTotal = (row: ShipmentRow) => (Number(row.kdk) || 0) + (Number(row.auto_fill_move) || 0)
const fullTotal = (row: ShipmentRow) => moneylessTotal(row) + movementTotal(row)

function MoveTripGlyph({ size = 14 }: { size?: number }) {
  return <svg
    className="rc-move-glyph"
    width={size}
    height={Math.round(size * 0.6)}
    viewBox="0 0 20 12"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    {/* Three right-facing chevrons: compact visual cue for moving a shipment forward. */}
    <path
      d="M1.8 1.7L6.1 6L1.8 10.3 M7.1 1.7L11.4 6L7.1 10.3 M12.4 1.7L16.7 6L12.4 10.3"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
}
const hasFilledValue = (value: string | number | null | undefined) =>
  typeof value === 'string' ? value.trim().length > 0 : value !== null && value !== undefined
const hasNumericValue = (value: number | null | undefined) =>
  value !== null && value !== undefined && Number.isFinite(Number(value))
const dispatcherDone = (row: ShipmentRow) => {
  if (row.is_not_redeemed) return true
  const requiredFields: (string | null | undefined)[] = [
    row.business_unit_id,
    row.trip_number,
    row.arrival_time,
    row.gate,
    row.vehicle_number,
    row.phone,
    row.driver_name,
    ...(row.is_double_trip ? [row.second_business_unit_id] : [])
  ]
  return requiredFields.every(hasFilledValue)
}
const shiftDone = (row: ShipmentRow) =>
  [row.loading_start, row.loading_end, row.departure_time, row.loader_id].every(hasFilledValue)
  && [row.kdkz, row.im_stock, row.kdk, row.auto_fill_move].every(hasNumericValue)

export default function RcShipmentModule({ page, profile, onNotice, onError, enableReturnTripSync = false }: {
  page: RcPage
  profile: RcProfile
  onNotice: (message: string) => void
  onError: (message: string) => void
  // Explicitly enabled only by the operational RC workspace; never by KPP.
  enableReturnTripSync?: boolean
}) {
  const portalRole = profile.portal_role || profile.role
  const canSyncReturnShipments = enableReturnTripSync && page === 'shipment'
    && ['admin', 'super_admin', 'dispatcher'].includes(portalRole)
  const allFields = portalRole === 'admin' || portalRole === 'super_admin' || (portalRole === 'dispatcher' && profile.position_title === 'Руководитель РЦ')
  const dispatcherFields = allFields || (portalRole === 'dispatcher' && (!profile.position_title || profile.position_title === 'Диспетчер'))
  const shiftFields = allFields || (portalRole === 'dispatcher' && profile.position_title === 'Старший смены РЦ')
  const canCreate = allFields || (portalRole === 'dispatcher' && (!profile.position_title || profile.position_title === 'Диспетчер'))
  const canManageReferences = allFields || (portalRole === 'dispatcher' && ['Диспетчер', 'Старший смены РЦ'].includes(profile.position_title || 'Диспетчер'))
  // The Dispatcher position can edit schedules; Senior Shift remains read-only.
  // allFields also includes the RC Manager, Administrator and Super Administrator.
  const canManageSchedules = dispatcherFields
  const observer = !dispatcherFields && !shiftFields

  const [month, setMonth] = useState(() => {
    const current = parseISO(todayMsk())
    return new Date(current.getFullYear(), current.getMonth(), 1)
  })
  const [selectedDate, setSelectedDate] = useState(todayMsk())
  const autoPlanAttempted = useRef<Set<string>>(new Set())
  const [shipments, setShipments] = useState<ShipmentRow[]>([])
  const [units, setUnits] = useState<BusinessUnitOption[]>([])
  const [loaders, setLoaders] = useState<LoaderOption[]>([])
  const [vehicles, setVehicles] = useState<VehicleOption[]>([])
  const [gates, setGates] = useState<GateOption[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [selectedShipmentId, setSelectedShipmentId] = useState<string | null>(null)
  const [draft, setDraft] = useState<ShipmentRow | null>(null)
  const [editingTripId, setEditingTripId] = useState<string | null>(null)
  const [tripNumberValue, setTripNumberValue] = useState('')
  const [tripNumberSaving, setTripNumberSaving] = useState(false)
  const [reorderingRows, setReorderingRows] = useState(false)
  const [draggedShipmentId, setDraggedShipmentId] = useState<string | null>(null)
  const [dragOverShipmentId, setDragOverShipmentId] = useState<string | null>(null)
  const [dragInsertAfter, setDragInsertAfter] = useState(false)
  const pointerDragRef = useRef<{ pointerId: number; sourceId: string; targetId: string | null; insertAfter: boolean; startX: number; startY: number; didMove: boolean } | null>(null)
  const dayRecordsRef = useRef<HTMLDivElement | null>(null)
  const previousRowPositionsRef = useRef<Map<string, number>>(new Map())
  const preserveDraftOnRowRefresh = useRef(false)
  const [extraUnitId, setExtraUnitId] = useState('')
  const [extraPlanTime, setExtraPlanTime] = useState('')
  const [extraRefrigerated, setExtraRefrigerated] = useState(false)
  const [showExtraForm, setShowExtraForm] = useState(false)
  const [showMoveDialog, setShowMoveDialog] = useState(false)
  const [moveTargetDate, setMoveTargetDate] = useState(tomorrowMsk)
  const [movingShipment, setMovingShipment] = useState(false)
  const [showDailyReport, setShowDailyReport] = useState(false)
  const [copyingDailyReport, setCopyingDailyReport] = useState(false)
  const dailyReportSheetRef = useRef<HTMLDivElement | null>(null)

  const [loaderName, setLoaderName] = useState('')
  const [editingLoaderId, setEditingLoaderId] = useState<string | null>(null)
  const [vehicleDraft, setVehicleDraft] = useState({ id: '', vehicle_number: '', phone: '', driver_name: '' })
  const [gateName, setGateName] = useState('')
  const [editingGateId, setEditingGateId] = useState<string | null>(null)
  const [referenceSaving, setReferenceSaving] = useState(false)

  const [scheduleRows, setScheduleRows] = useState<ScheduleDraft[]>([])
  const [scheduleLoading, setScheduleLoading] = useState(false)
  const [scheduleSaving, setScheduleSaving] = useState(false)

  const copyDailyReportImage = async () => {
    const sheet = dailyReportSheetRef.current
    if (!sheet || copyingDailyReport) return

    setCopyingDailyReport(true)
    try {
      // Keep the promised PNG in ClipboardItem so clipboard permission is requested
      // directly from the click gesture, but never wait indefinitely for the browser.
      const imageBlobPromise = renderReportSheetToPng(sheet)
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined' && window.isSecureContext) {
        try {
          const clipboardItem = new ClipboardItem({ 'image/png': imageBlobPromise })
          await withTimeout(
            navigator.clipboard.write([clipboardItem]),
            10000,
            'Браузер не завершил копирование изображения.'
          )
          onNotice('Изображение итогов дня скопировано. Можно вставить его в чат сочетанием Ctrl+V.')
          return
        } catch {
          const imageBlob = await imageBlobPromise
          downloadReportPng(imageBlob, selectedDate)
          onNotice('Не удалось скопировать изображение в буфер обмена. PNG сохранён на устройство.')
          return
        }
      }

      const imageBlob = await imageBlobPromise
      downloadReportPng(imageBlob, selectedDate)
      onNotice('Копирование изображения недоступно в этом браузере. PNG сохранён на устройство.')
    } catch (error) {
      onError(`Не удалось подготовить итоги дня: ${errorMessage(error)}`)
    } finally {
      setCopyingDailyReport(false)
    }
  }


  const monthStart = new Date(month.getFullYear(), month.getMonth(), 1)
  const monthEnd = new Date(month.getFullYear(), month.getMonth() + 1, 0)
  const rangeStart = toISO(monthStart)
  const rangeEnd = toISO(monthEnd)
  const monthDays = useMemo(() => {
    const offset = (monthStart.getDay() + 6) % 7
    const daysInMonth = monthEnd.getDate()
    // Show five calendar weeks by default. Add a full sixth row only when
    // the first weekday offset plus the days in this month exceed 35 cells.
    const count = offset + daysInMonth > 35 ? 42 : 35
    return Array.from({ length: count }, (_, i) => {
      const day = new Date(monthStart)
      day.setDate(1 - offset + i)
      return day
    })
  }, [monthStart.getFullYear(), monthStart.getMonth()])
  const selectedRows = useMemo(() => shipments.filter((row) => row.shipment_date === selectedDate).sort((a, b) => {
    // Archived source cards stay together at the bottom and cannot be edited or reordered.
    const aArchived = Boolean(a.moved_to_date)
    const bArchived = Boolean(b.moved_to_date)
    if (aArchived !== bArchived) return Number(aArchived) - Number(bArchived)
    // A manually assigned display order takes precedence over the generated fallback order.
    if (a.display_order !== null && a.display_order !== undefined && b.display_order !== null && b.display_order !== undefined && a.display_order !== b.display_order) {
      return a.display_order - b.display_order
    }
    if (a.display_order !== null && a.display_order !== undefined && (b.display_order === null || b.display_order === undefined)) return -1
    if (b.display_order !== null && b.display_order !== undefined && (a.display_order === null || a.display_order === undefined)) return 1
    // Return vehicles are always grouped after all regular RC outbound shipments when no manual order exists.
    if (a.is_return_trip !== b.is_return_trip) return Number(a.is_return_trip) - Number(b.is_return_trip)
    const unitA = units.find((u) => u.id === a.business_unit_id)?.name || ''
    const unitB = units.find((u) => u.id === b.business_unit_id)?.name || ''
    return unitA.localeCompare(unitB, 'ru') || Number(a.is_extra) - Number(b.is_extra) || (a.trip_number || '').localeCompare(b.trip_number || '', 'ru')
  }), [shipments, selectedDate, units])
  const selectedOperationalRows = useMemo(() => selectedRows.filter((row) => !row.moved_to_date && row.return_source_active !== false), [selectedRows])
  const selectedRow = useMemo(() => selectedRows.find((row) => row.id === selectedShipmentId) || null, [selectedRows, selectedShipmentId])

  // Animate list reordering with a FLIP transition after the server confirms the new order.
  useLayoutEffect(() => {
    const root = dayRecordsRef.current
    if (!root) return
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-shipment-id]'))
    const nextPositions = new Map<string, number>()
    nodes.forEach((node) => {
      const id = node.dataset.shipmentId
      if (!id) return
      const top = node.getBoundingClientRect().top
      const previousTop = previousRowPositionsRef.current.get(id)
      if (previousTop !== undefined && Math.abs(previousTop - top) > 1) {
        node.style.transition = 'none'
        node.style.transform = `translateY(${previousTop - top}px)`
        node.style.zIndex = '2'
        node.style.willChange = 'transform'
        void node.offsetHeight
        const finishAnimation = (event: TransitionEvent) => {
          if (event.propertyName !== 'transform') return
          node.style.transition = ''
          node.style.transform = ''
          node.style.zIndex = ''
          node.style.willChange = ''
          node.removeEventListener('transitionend', finishAnimation)
        }
        node.addEventListener('transitionend', finishAnimation)
        requestAnimationFrame(() => {
          if (!node.isConnected) return
          node.style.transition = 'transform 260ms cubic-bezier(.2,.8,.2,1)'
          node.style.transform = 'translateY(0)'
        })
      }
      nextPositions.set(id, top)
    })
    previousRowPositionsRef.current = nextPositions
  }, [selectedRows])
  const canEditShiftData = dispatcherFields || shiftFields
  const movedArchive = Boolean(draft?.moved_to_date)
  const dirtyFields = [
    ...(dispatcherFields ? ['business_unit_id','is_double_trip','second_business_unit_id','driver_name','plan_time','trip_number','arrival_time','gate','vehicle_number','phone','is_not_redeemed','is_refrigerated'] as (keyof ShipmentRow)[] : []),
    ...(canEditShiftData ? ['loading_start','loading_end','departure_time','loader_id','kdkz','im_stock','kdk','auto_fill_move'] as (keyof ShipmentRow)[] : [])
  ]
  const draftIsDirty = Boolean(draft && selectedRow && dirtyFields.some((field) =>
    !Object.is(normalizeShipmentFieldValue(field, draft[field]), normalizeShipmentFieldValue(field, selectedRow[field]))
  ))
  function confirmDiscardDraft() {
    return !draftIsDirty || window.confirm('Есть несохранённые изменения в карточке рейса. Отменить их и перейти дальше?')
  }
  async function loadLookups() {
    if (!supabase) return
    const [unitResult, loaderResult, vehicleResult, gateResult] = await Promise.all([
      supabase.from('business_units').select('id,code,name').eq('kind', 'BE').eq('is_active', true).order('code'),
      supabase.from('rc_shipment_loaders').select('id,full_name,is_active').order('full_name'),
      supabase.from('rc_shipment_vehicles').select('id,vehicle_number,phone,driver_name,is_active').order('vehicle_number'),
      supabase.from('rc_shipment_gates').select('id,gate_name,sort_order,is_active').order('sort_order').order('gate_name')
    ])
    const failed = [unitResult.error, loaderResult.error, vehicleResult.error, gateResult.error].find(Boolean)
    if (failed) onError(`Не удалось загрузить справочники отгрузки. Проверьте миграцию 0016_rc_shipment_module.sql. ${failed.message}`)
    setUnits((unitResult.data || []) as BusinessUnitOption[])
    setLoaders((loaderResult.data || []) as LoaderOption[])
    setVehicles((vehicleResult.data || []) as VehicleOption[])
    setGates((gateResult.data || []) as GateOption[])
  }

  async function loadShipments(fromDate = rangeStart, toDate = rangeEnd) {
    if (!supabase) return
    setLoading(true)
    // Синхронизация изменяет данные, поэтому выполняется только при явном разрешении
    // из рабочего раздела «Распределительный центр». Тот же компонент используется
    // в КПП, где даже администратор/суперадминистратор должен только просматривать рейсы.
    // В режиме КПП RPC не вызывается вообще — без лишнего запроса и ошибки 42501 в Postgres.
    if (canSyncReturnShipments) {
      const { error: syncError } = await supabase.rpc('sync_rc_return_shipments', {
        p_from_date: fromDate,
        p_to_date: toDate
      })
      if (syncError) onError(`Не удалось синхронизировать возвратные рейсы: ${syncError.message}. Проверьте права доступа к модулю РЦ и миграцию 0043_rc_return_trip_sync_permissions.sql.`)
    }

    const [shipmentResult, orderResult] = await Promise.all([
      supabase.from('rc_shipments')
        .select('id,shipment_date,business_unit_id,is_double_trip,second_business_unit_id,driver_name,schedule_id,scheduled_sequence,is_extra,is_refrigerated,is_not_redeemed,is_return_trip,return_source_active,transport_request_id,return_request_no,return_transport_date,moved_from_shipment_id,moved_to_shipment_id,moved_from_date,moved_to_date,plan_time,trip_number,arrival_time,gate,loading_start,loading_end,departure_time,loader_id,vehicle_number,phone,kdkz,im_stock,total_kdkz_stock,kdk,auto_fill_move,total_quantity,updated_at')
        .eq('return_source_active', true)
        .gte('shipment_date', fromDate).lte('shipment_date', toDate)
        .order('shipment_date', { ascending: true }).order('created_at', { ascending: true }),
      supabase.from('rc_shipment_day_order')
        .select('shipment_date,shipment_ids')
        .gte('shipment_date', fromDate).lte('shipment_date', toDate)
    ])
    if (shipmentResult.error) {
      onError(`Не удалось загрузить отгрузки: ${shipmentResult.error.message}. Убедитесь, что применены миграции 0016 и 0030.`)
    } else if (orderResult.error) {
      onError(`Не удалось загрузить порядок рейсов: ${orderResult.error.message}. Примените миграцию 0038_rc_shipment_order_storage.sql.`)
    } else {
      const orderByShipment = new Map<string, number>()
      for (const dayOrder of (orderResult.data || []) as { shipment_date: string; shipment_ids: string[] }[]) {
        dayOrder.shipment_ids.forEach((shipmentId, index) => orderByShipment.set(shipmentId, index + 1))
      }
      const rows = (shipmentResult.data || []).map((item: Omit<ShipmentRow, 'display_order'>) => ({
        ...item,
        display_order: orderByShipment.get(item.id) ?? null
      })) as ShipmentRow[]
      setShipments(rows)
    }
    setLoading(false)
  }

  async function loadSchedules() {
    if (!supabase) return
    setScheduleLoading(true)
    const { data, error } = await supabase.from('rc_shipment_schedules')
      .select('id,business_unit_id,weekday,machine_count,planned_time,is_active,is_double_trip,intermediate_business_unit_id,is_refrigerated')
    if (error) onError(`Не удалось загрузить графики машин: ${error.message}`)
    else setScheduleRows((data || []).map((row: any) => ({
      id: row.id, business_unit_id: row.business_unit_id, weekday: row.weekday,
      machine_count: row.machine_count, planned_time: row.planned_time || '', is_active: row.is_active,
      is_double_trip: Boolean(row.is_double_trip), intermediate_business_unit_id: row.intermediate_business_unit_id || null,
      is_refrigerated: Boolean(row.is_refrigerated)
    })))
    setScheduleLoading(false)
  }

  useEffect(() => { void loadLookups() }, [profile.id])
  useEffect(() => {
    if (page === 'shipment') void loadShipments()
    if (page === 'schedules') void loadSchedules()
  }, [page, month.getTime(), profile.id])
  // For today and future dates, synchronize schedule-backed rows on first opening.
  // Existing planned rows are updated with the current route/flags; completed field data is preserved.
  // Past dates remain untouched to avoid retroactively changing historical trips.
  useEffect(() => {
    if (page !== 'shipment' || !canCreate || !supabase || selectedDate < todayMsk()) return
    if (autoPlanAttempted.current.has(selectedDate)) return
    autoPlanAttempted.current.add(selectedDate)
    let active = true
    void (async () => {
      setGenerating(true)
      const { data, error } = await supabase.rpc('generate_rc_shipment_plan', { p_shipment_date: selectedDate })
      if (!active) return
      if (error) onError(`Не удалось автоматически синхронизировать план: ${error.message}`)
      else {
        const inserted = Number((data as any)?.inserted ?? 0)
        const updated = Number((data as any)?.updated ?? 0)
        if (inserted + updated > 0) {
          onNotice(`План на ${dateShort(selectedDate)} синхронизирован: добавлено ${inserted}, обновлено ${updated}.`)
          await loadShipments()
        }
      }
      if (active) setGenerating(false)
    })()
    return () => { active = false }
  }, [page, canCreate, selectedDate])
  useEffect(() => {
    if (selectedRows.length && !selectedRows.some((row) => row.id === selectedShipmentId)) setSelectedShipmentId(selectedRows[0].id)
    if (!selectedRows.length) { setSelectedShipmentId(null); setDraft(null) }
  }, [selectedDate, selectedRows.map((row) => row.id).join('|')])
  useEffect(() => {
    setEditingTripId(null)
    setTripNumberValue('')
  }, [selectedDate])
  useEffect(() => {
    if (preserveDraftOnRowRefresh.current) {
      preserveDraftOnRowRefresh.current = false
      return
    }
    setDraft(selectedRow ? { ...selectedRow } : null)
  }, [selectedRow])

  function changeMonth(delta: number) {
    if (!confirmDiscardDraft()) return
    const nextMonth = new Date(month.getFullYear(), month.getMonth() + delta, 1)
    const maxDay = new Date(nextMonth.getFullYear(), nextMonth.getMonth() + 1, 0).getDate()
    const currentDay = parseISO(selectedDate).getDate()
    const nextDate = toISO(new Date(nextMonth.getFullYear(), nextMonth.getMonth(), Math.min(currentDay, maxDay)))
    setMonth(nextMonth)
    setSelectedDate(nextDate)
    setSelectedShipmentId(null)
    setShowExtraForm(false)
  }
  function updateDraft<K extends keyof ShipmentRow>(key: K, value: ShipmentRow[K]) {
    setDraft((current) => current ? { ...current, [key]: value } : current)
  }
  function selectShipment(rowId: string) {
    if (rowId !== selectedShipmentId && confirmDiscardDraft()) setSelectedShipmentId(rowId)
  }
  function startTripNumberEdit(row: ShipmentRow) {
    if (!dispatcherFields || row.moved_to_date || row.return_source_active === false || tripNumberSaving || !confirmDiscardDraft()) return
    setEditingTripId(row.id)
    setTripNumberValue(row.trip_number || '')
  }
  function cancelTripNumberEdit() {
    setEditingTripId(null)
    setTripNumberValue('')
  }
  async function saveInlineTripNumber(row: ShipmentRow) {
    if (!supabase || !dispatcherFields || row.moved_to_date || row.return_source_active === false || tripNumberSaving) return
    if (!confirmDiscardDraft()) return
    setTripNumberSaving(true)
    try {
      const { data, error } = await supabase.rpc('update_rc_shipment_trip_numbers', {
        p_shipment_date: selectedDate,
        p_rows: [{ id: row.id, original_trip_number: row.trip_number, trip_number: tripNumberValue.trim() || null }]
      })
      if (error) throw new Error(error.message)
      const result = data as { status?: string; conflicts?: { id: string; current_trip_number: string | null }[] } | null
      if (result?.status === 'conflict') {
        await loadShipments()
        onError('Номер этого рейса уже изменён другим сотрудником. Данные обновлены — проверьте номер и повторите ввод.')
        return
      }
      if (result?.status !== 'saved' && result?.status !== 'unchanged') throw new Error('Сервер вернул неожиданный ответ при сохранении номера рейса.')
      cancelTripNumberEdit()
      onNotice('Номер рейса сохранён.')
      await loadShipments()
    } catch (error) {
      onError(`Не удалось сохранить номер рейса: ${errorMessage(error)}`)
    } finally {
      setTripNumberSaving(false)
    }
  }
  async function applyTripNumberSequence(row: ShipmentRow) {
    if (!supabase || !dispatcherFields || row.moved_to_date || row.return_source_active === false || tripNumberSaving) return
    if (!confirmDiscardDraft()) return
    const match = /^(.*?)([0-9]+)$/.exec(tripNumberValue.trim())
    if (!match) {
      onError('Введите номер, который заканчивается цифрами, например 00-1245.')
      return
    }
    const prefix = match[1]
    const suffix = match[2]
    const startNumber = Number(suffix)
    const rowIndex = selectedOperationalRows.findIndex((item) => item.id === row.id)
    if (rowIndex < 0 || !Number.isSafeInteger(startNumber)) {
      onError('Не удалось определить позицию рейса или числовую часть номера.')
      return
    }
    const firstNumber = startNumber - rowIndex
    if (firstNumber < 0 || !Number.isSafeInteger(firstNumber + selectedOperationalRows.length - 1)) {
      onError('Для выбранного места не хватает числового диапазона. Укажите номер с большей числовой частью.')
      return
    }
    const assignments = selectedOperationalRows.map((item, index) => ({
      id: item.id,
      original_trip_number: item.trip_number,
      trip_number: `${prefix}${String(firstNumber + index).padStart(suffix.length, '0')}`
    }))
    setTripNumberSaving(true)
    try {
      const { data, error } = await supabase.rpc('update_rc_shipment_trip_numbers', {
        p_shipment_date: selectedDate,
        p_rows: assignments
      })
      if (error) throw new Error(error.message)
      const result = data as { status?: string; updated?: number; conflicts?: { id: string; current_trip_number: string | null }[] } | null
      if (result?.status === 'conflict') {
        await loadShipments()
        onError('Один или несколько номеров уже изменены другим сотрудником. Данные обновлены, автозаполнение не применено — повторите действие.')
        return
      }
      if (result?.status !== 'saved' && result?.status !== 'unchanged') throw new Error('Сервер вернул неожиданный ответ при автозаполнении номеров.')
      cancelTripNumberEdit()
      onNotice(`Номера рейсов проставлены по порядку: ${assignments.length} записей, ${assignments[0].trip_number} — ${assignments[assignments.length - 1].trip_number}.`)
      await loadShipments()
    } catch (error) {
      onError(`Не удалось проставить номера рейсов: ${errorMessage(error)}`)
    } finally {
      setTripNumberSaving(false)
    }
  }
  async function moveShipmentToPosition(rowId: string, targetRowId: string, insertAfter: boolean) {
    if (!supabase || !dispatcherFields || reorderingRows || !confirmDiscardDraft()) return

    // Reorder only active cards for the selected date. The payload contains IDs only:
    // trip numbers, scheduled_sequence and all shipment fields are never recalculated.
    const currentOrder = selectedOperationalRows.filter((row) =>
      row.return_source_active === true && !row.moved_to_date
    )
    const fromIndex = currentOrder.findIndex((row) => row.id === rowId)
    const targetIndex = currentOrder.findIndex((row) => row.id === targetRowId)
    if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) return

    const [movingRow] = currentOrder.splice(fromIndex, 1)
    const adjustedTargetIndex = currentOrder.findIndex((row) => row.id === targetRowId)
    if (adjustedTargetIndex < 0) return
    currentOrder.splice(adjustedTargetIndex + (insertAfter ? 1 : 0), 0, movingRow)

    const orderedIds = currentOrder.map((item) => item.id)
    setReorderingRows(true)
    try {
      const { data, error } = await supabase.rpc('reorder_rc_shipment_day', {
        p_shipment_date: selectedDate,
        p_shipment_ids: orderedIds
      })
      if (error) throw new Error(error.message)
      const result = data as { status?: string; updated?: number } | null
      if (result?.status !== 'saved') throw new Error('Сервер не подтвердил изменение порядка рейсов.')

      // Verify only the separate order table. rc_shipments is never updated by dragging.
      const { data: persistedRow, error: verifyError } = await supabase
        .from('rc_shipment_day_order')
        .select('shipment_ids')
        .eq('shipment_date', selectedDate)
        .maybeSingle()
      if (verifyError) throw new Error(`Порядок сохранён, но не удалось проверить результат: ${verifyError.message}`)

      const persistedIds = ((persistedRow as { shipment_ids: string[] } | null)?.shipment_ids || [])
      const orderConfirmed = persistedIds.length === orderedIds.length && orderedIds.every((id, index) => persistedIds[index] === id)
      if (!orderConfirmed) throw new Error('База данных не подтвердила новую последовательность. Обновите список и повторите перемещение.')

      const savedOrder = new Map<string, number>(orderedIds.map((id, index) => [id, index + 1] as const))
      setShipments((current) => current.map((item) => {
        const displayOrder = savedOrder.get(item.id)
        return displayOrder === undefined ? item : { ...item, display_order: displayOrder }
      }))
      onNotice('Порядок отображения сохранён. Данные карточек и номера рейсов не изменялись.')
    } catch (error) {
      onError(`Не удалось изменить порядок рейсов: ${errorMessage(error)}`)
    } finally {
      setReorderingRows(false)
      setDraggedShipmentId(null)
      setDragOverShipmentId(null)
      setDragInsertAfter(false)
    }
  }
  function startShipmentPointerDrag(event: ReactPointerEvent<HTMLButtonElement>, row: ShipmentRow) {
    if (!dispatcherFields || reorderingRows || row.moved_to_date || row.return_source_active === false) return
    if (!event.isPrimary || event.button !== 0 || !dayRecordsRef.current) return

    event.preventDefault()
    event.stopPropagation()
    const root = dayRecordsRef.current
    pointerDragRef.current = {
      pointerId: event.pointerId,
      sourceId: row.id,
      targetId: row.id,
      insertAfter: false,
      startX: event.clientX,
      startY: event.clientY,
      didMove: false
    }
    try {
      root.setPointerCapture(event.pointerId)
    } catch {
      pointerDragRef.current = null
      return
    }
    setDraggedShipmentId(row.id)
    setDragOverShipmentId(row.id)
    setDragInsertAfter(false)
  }

  function updateShipmentPointerDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = pointerDragRef.current
    const root = dayRecordsRef.current
    if (!drag || !root || drag.pointerId !== event.pointerId) return

    if (!drag.didMove && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return
    drag.didMove = true

    const hit = document.elementFromPoint(event.clientX, event.clientY)
    const targetCard = hit?.closest<HTMLElement>('[data-shipment-id]') || null
    if (!targetCard || !root.contains(targetCard)) {
      drag.targetId = null
      setDragOverShipmentId(null)
      return
    }

    const targetId = targetCard.dataset.shipmentId || null
    const targetRow = targetId ? selectedOperationalRows.find((item) => item.id === targetId) : null
    if (!targetRow) {
      drag.targetId = null
      setDragOverShipmentId(null)
      return
    }

    const bounds = targetCard.getBoundingClientRect()
    drag.targetId = targetRow.id
    drag.insertAfter = event.clientY >= bounds.top + bounds.height / 2
    setDragOverShipmentId(targetRow.id)
    setDragInsertAfter(drag.insertAfter)
  }

  function finishShipmentPointerDrag(event: ReactPointerEvent<HTMLDivElement>, cancelled = false) {
    const drag = pointerDragRef.current
    const root = dayRecordsRef.current
    if (!drag || drag.pointerId !== event.pointerId) return

    pointerDragRef.current = null
    if (root?.hasPointerCapture(event.pointerId)) {
      try { root.releasePointerCapture(event.pointerId) } catch { /* The pointer may already have been released by the browser. */ }
    }

    setDraggedShipmentId(null)
    setDragOverShipmentId(null)
    setDragInsertAfter(false)

    if (!cancelled && drag.didMove && drag.targetId && drag.sourceId !== drag.targetId) {
      void moveShipmentToPosition(drag.sourceId, drag.targetId, drag.insertAfter)
    }
  }

  async function moveSelectedShipment() {
    if (!supabase || !selectedRow || !draft || movingShipment) return
    if (!dispatcherFields) {
      onError('Перенос рейса доступен диспетчеру и администраторам РЦ.')
      return
    }
    if (draftIsDirty) {
      onError('Сначала сохраните изменения в карточке рейса, затем выполните перенос.')
      return
    }
    if (!moveTargetDate || moveTargetDate === selectedRow.shipment_date) {
      onError('Выберите другую дату переноса.')
      return
    }
    setMovingShipment(true)
    try {
      const { data, error } = await supabase.rpc('move_rc_shipment', {
        p_shipment_id: selectedRow.id,
        p_target_date: moveTargetDate
      })
      if (error) throw new Error(error.message)
      const result = data as { status?: string; new_shipment_id?: string; from_date?: string; to_date?: string } | null
      if (!result?.new_shipment_id) throw new Error('Сервер не вернул идентификатор перенесённого рейса.')

      const target = parseISO(moveTargetDate)
      const targetMonth = new Date(target.getFullYear(), target.getMonth(), 1)
      const targetMonthStart = toISO(targetMonth)
      const targetMonthEnd = toISO(new Date(target.getFullYear(), target.getMonth() + 1, 0))
      setShowMoveDialog(false)
      setShowExtraForm(false)
      await loadShipments(targetMonthStart, targetMonthEnd)
      setMonth(targetMonth)
      setSelectedDate(moveTargetDate)
      setSelectedShipmentId(result.new_shipment_id)
      setDraft(null)
      onNotice(`Рейс перенесён на ${dateShort(moveTargetDate)}. Исходная карточка сохранена в дате ${dateShort(selectedRow.shipment_date)} с префиксом ADC_.`)
    } catch (error) {
      onError(`Не удалось перенести рейс: ${errorMessage(error)}`)
    } finally {
      setMovingShipment(false)
    }
  }

  function findVehicleByField(field: 'vehicle_number' | 'phone' | 'driver_name', value: string) {
    const key = field === 'vehicle_number' ? normalizeVehicleKey(value) : field === 'phone' ? normalizePhoneKey(value) : normalizeDriverKey(value)
    if (!key) return null
    const matches = vehicles.filter((vehicle) => {
      if (!vehicle.is_active || !vehicle[field]) return false
      const candidate = field === 'vehicle_number'
        ? normalizeVehicleKey(vehicle.vehicle_number)
        : field === 'phone'
          ? normalizePhoneKey(vehicle.phone || '')
          : normalizeDriverKey(vehicle.driver_name || '')
      return candidate === key
    })
    // Phone numbers and driver names can be shared by multiple vehicles.
    // Only auto-fill when the lookup key resolves to one unambiguous record.
    return matches.length === 1 ? matches[0] : null
  }
  function updateVehicleField(field: 'vehicle_number' | 'phone' | 'driver_name', value: string) {
    const match = findVehicleByField(field, value)
    setDraft((current) => {
      if (!current) return current
      const next = { ...current, [field]: value }
      if (!match) return next
      return {
        ...next,
        vehicle_number: field === 'vehicle_number' ? value : match.vehicle_number,
        phone: field === 'phone' ? value : (match.phone || ''),
        driver_name: field === 'driver_name' ? value : (match.driver_name || '')
      }
    })
  }
  function dayRows(date: string) { return shipments.filter((row) => row.shipment_date === date) }

  async function generatePlan() {
    if (!supabase || !canCreate || !confirmDiscardDraft()) return
    setGenerating(true)
    const { data, error } = await supabase.rpc('generate_rc_shipment_plan', { p_shipment_date: selectedDate })
    if (error) onError(`Не удалось сформировать план на ${dateShort(selectedDate)}: ${error.message}`)
    else {
      const inserted = Number((data as any)?.inserted ?? 0)
      const updated = Number((data as any)?.updated ?? 0)
      onNotice(inserted + updated
        ? `План синхронизирован: добавлено ${inserted}, обновлено ${updated} рейсов.`
        : 'Изменений нет: план уже соответствует графику или на этот день нет машин.')
      await loadShipments()
    }
    setGenerating(false)
  }

  async function addExtra() {
    if (!supabase || !canCreate || !confirmDiscardDraft()) return
    if (!extraUnitId) { onError('Выберите бизнес-единицу для дополнительного рейса.'); return }
    setGenerating(true)
    const { data, error } = await supabase.from('rc_shipments').insert({
      shipment_date: selectedDate, business_unit_id: extraUnitId, is_extra: true,
      plan_time: extraPlanTime.trim() || null,
      is_refrigerated: extraRefrigerated
    }).select('id').single()
    if (error) onError(`Не удалось добавить дополнительный рейс: ${error.message}`)
    else {
      onNotice('Дополнительный рейс добавлен.')
      setShowExtraForm(false); setExtraUnitId(''); setExtraPlanTime(''); setExtraRefrigerated(false)
      await loadShipments()
      if (data?.id) setSelectedShipmentId(data.id)
    }
    setGenerating(false)
  }

  async function saveShipment() {
    if (!supabase || !draft || !selectedRow || draft.id !== selectedRow.id) return
    const candidatePayload: Record<string, unknown> = {}
    if (dispatcherFields) {
      if (draft.is_double_trip && (!draft.second_business_unit_id || draft.second_business_unit_id === draft.business_unit_id)) {
        onError('Для сдвоенного рейса выберите две разные бизнес-единицы: промежуточную и конечную.')
        return
      }
      if (!draft.is_return_trip) {
        candidatePayload.business_unit_id = draft.business_unit_id
        candidatePayload.is_double_trip = Boolean(draft.is_double_trip)
        candidatePayload.second_business_unit_id = draft.is_double_trip ? draft.second_business_unit_id : null
      }
      candidatePayload.driver_name = draft.driver_name?.trim() || null
      candidatePayload.plan_time = draft.plan_time?.trim() || null
      candidatePayload.trip_number = draft.trip_number?.trim() || null
      candidatePayload.arrival_time = normalizeTime(draft.arrival_time) || null
      candidatePayload.gate = draft.gate?.trim() || null
      candidatePayload.vehicle_number = draft.vehicle_number?.trim() || null
      candidatePayload.phone = draft.phone?.trim() || null
      candidatePayload.is_refrigerated = Boolean(draft.is_refrigerated)
      if (!draft.is_extra && !draft.is_return_trip) candidatePayload.is_not_redeemed = draft.is_not_redeemed
    }
    if (canEditShiftData) {
      candidatePayload.loading_start = normalizeTime(draft.loading_start) || null
      candidatePayload.loading_end = normalizeTime(draft.loading_end) || null
      candidatePayload.departure_time = normalizeTime(draft.departure_time) || null
      candidatePayload.loader_id = draft.loader_id || null
      candidatePayload.kdkz = draft.kdkz === null ? null : Number(draft.kdkz)
      candidatePayload.im_stock = draft.im_stock === null ? null : Number(draft.im_stock)
      candidatePayload.kdk = draft.kdk === null ? null : Number(draft.kdk)
      candidatePayload.auto_fill_move = draft.auto_fill_move === null ? null : Number(draft.auto_fill_move)
    }

    // Send only fields that this user actually changed. Keep the raw database
    // values as the baseline so the server can detect same-field conflicts.
    const changes: Record<string, unknown> = {}
    const originalValues: Record<string, unknown> = {}
    Object.entries(candidatePayload).forEach(([rawField, value]) => {
      const field = rawField as keyof ShipmentRow
      const nextValue = normalizeShipmentFieldValue(field, value)
      const originalValue = selectedRow[field]
      const normalizedOriginal = normalizeShipmentFieldValue(field, originalValue)
      if (!Object.is(nextValue, normalizedOriginal)) {
        changes[rawField] = nextValue
        originalValues[rawField] = originalValue ?? null
      }
    })

    if (!Object.keys(changes).length) return

    setSaving(true)
    try {
      const { data, error } = await supabase.rpc('update_rc_shipment_fields', {
        p_shipment_id: draft.id,
        p_original_values: originalValues,
        p_changes: changes
      })
      if (error) {
        onError(`Не удалось сохранить рейс: ${error.message}. Проверьте применение миграции 0035_rc_shipment_concurrent_field_updates.sql.`)
        return
      }

      const result = data as {
        status?: string
        conflicts?: string[]
        current_row?: ShipmentRow
      } | null

      if (result?.status === 'conflict' && result.current_row) {
        const currentRow = result.current_row
        const labels: Partial<Record<keyof ShipmentRow, string>> = {
          business_unit_id: 'Бизнес-единица', is_double_trip: 'Сдвоенный рейс',
          second_business_unit_id: 'Конечная БЕ', driver_name: 'Водитель',
          plan_time: 'Плановое время', trip_number: 'Номер рейса', arrival_time: 'Время приезда',
          gate: 'Ворота', vehicle_number: 'Номер автомобиля', phone: 'Телефон',
          is_not_redeemed: 'Не выкуплен', is_refrigerated: 'Рефрижератор',
          loading_start: 'Начало загрузки', loading_end: 'Окончание загрузки',
          departure_time: 'Убытие', loader_id: 'Грузчик', kdkz: 'КДКЗ',
          im_stock: 'ИМ сток', kdk: 'КДК', auto_fill_move: 'Автополнение / перемещение'
        }
        const conflictDetails = (result.conflicts || []).map((rawField) => {
          const field = rawField as keyof ShipmentRow
          const show = (value: unknown) => value === null || value === undefined || value === '' ? 'пусто' : String(value)
          return `${labels[field] || rawField}: в базе «${show(currentRow[field])}», у вас «${show(changes[rawField])}»`
        })

        // Refresh untouched values from the database, but keep the user's
        // attempted edits in the form. A second Save is an explicit decision
        // to apply those values over the conflicting server values.
        preserveDraftOnRowRefresh.current = true
        setShipments((current) => current.map((row) => row.id === currentRow.id ? currentRow : row))
        setDraft({ ...currentRow, ...changes } as ShipmentRow)
        onError(`Другой сотрудник уже изменил ${conflictDetails.join('; ')}. Ваши значения оставлены в форме, но не сохранены. Проверьте их и нажмите «Сохранить рейс» повторно только если хотите применить именно свои значения.`)
        return
      }

      if (result?.status !== 'saved' && result?.status !== 'unchanged') {
        onError('Не удалось сохранить рейс: сервер вернул неожиданный ответ. Обновите карточку и попробуйте ещё раз.')
        return
      }

      onNotice('Данные рейса сохранены.')
      await loadShipments()
    } catch (error) {
      onError(`Не удалось сохранить рейс: ${errorMessage(error)}`)
    } finally {
      setSaving(false)
    }
  }

  async function toggleActive(table: 'rc_shipment_loaders' | 'rc_shipment_vehicles' | 'rc_shipment_gates', id: string, value: boolean) {
    if (!supabase || !canManageReferences) return
    const { error } = await supabase.from(table).update({ is_active: value, updated_by: profile.id }).eq('id', id)
    if (error) onError(`Не удалось изменить запись справочника: ${error.message}`)
    else { onNotice(value ? 'Запись активирована.' : 'Запись скрыта из списков выбора.'); await loadLookups() }
  }

  async function saveLoader() {
    if (!supabase || !canManageReferences) return
    const fullName = loaderName.trim().replace(/\s+/g, ' ')
    if (fullName.length < 2) { onError('Укажите ФИО грузчика.'); return }
    setReferenceSaving(true)
    const result = editingLoaderId
      ? await supabase.from('rc_shipment_loaders').update({ full_name: fullName, updated_by: profile.id }).eq('id', editingLoaderId)
      : await supabase.from('rc_shipment_loaders').insert({ full_name: fullName, created_by: profile.id })
    if (result.error) onError(`Не удалось сохранить грузчика: ${result.error.message}`)
    else { setLoaderName(''); setEditingLoaderId(null); onNotice(editingLoaderId ? 'ФИО грузчика обновлено.' : 'Грузчик добавлен в справочник.'); await loadLookups() }
    setReferenceSaving(false)
  }

  async function saveVehicle() {
    if (!supabase || !canManageReferences) return
    const vehicleNumber = vehicleDraft.vehicle_number.trim().replace(/\s+/g, ' ').toLocaleUpperCase('ru-RU')
    const phone = vehicleDraft.phone.trim() || null
    const driverName = vehicleDraft.driver_name.trim().replace(/\s+/g, ' ') || null
    if (vehicleNumber.length < 2) { onError('Укажите номер автомобиля.'); return }
    if (driverName && driverName.length < 2) { onError('Проверьте ФИО водителя.'); return }
    setReferenceSaving(true)
    const payload = { vehicle_number: vehicleNumber, phone, driver_name: driverName, updated_by: profile.id }
    const result = vehicleDraft.id
      ? await supabase.from('rc_shipment_vehicles').update(payload).eq('id', vehicleDraft.id)
      : await supabase.from('rc_shipment_vehicles').insert({ ...payload, created_by: profile.id })
    if (result.error) onError(`Не удалось сохранить автомобиль: ${result.error.message}`)
    else { setVehicleDraft({ id: '', vehicle_number: '', phone: '', driver_name: '' }); onNotice(vehicleDraft.id ? 'Автомобиль обновлён.' : 'Автомобиль добавлен в справочник.'); await loadLookups() }
    setReferenceSaving(false)
  }

  async function saveGate() {
    if (!supabase || !canManageReferences) return
    const name = gateName.trim()
    if (!name) { onError('Укажите номер или название ворот.'); return }
    setReferenceSaving(true)
    const result = editingGateId
      ? await supabase.from('rc_shipment_gates').update({ gate_name: name, updated_by: profile.id }).eq('id', editingGateId)
      : await supabase.from('rc_shipment_gates').insert({ gate_name: name, created_by: profile.id, sort_order: gates.length + 1 })
    if (result.error) onError(`Не удалось сохранить ворота: ${result.error.message}`)
    else { setGateName(''); setEditingGateId(null); onNotice(editingGateId ? 'Ворота обновлены.' : 'Ворота добавлены.'); await loadLookups() }
    setReferenceSaving(false)
  }

  function scheduleValue(unitId: string, weekday: number): ScheduleDraft {
    return scheduleRows.find((row) => row.business_unit_id === unitId && row.weekday === weekday)
      || { business_unit_id: unitId, weekday, machine_count: 0, planned_time: '', is_active: true, is_double_trip: false, intermediate_business_unit_id: null, is_refrigerated: false }
  }
  function changeSchedule(unitId: string, weekday: number, patch: Partial<ScheduleDraft>) {
    setScheduleRows((current) => {
      const existing = current.find((row) => row.business_unit_id === unitId && row.weekday === weekday)
      if (existing) return current.map((row) => row.business_unit_id === unitId && row.weekday === weekday ? { ...row, ...patch } : row)
      return [...current, { business_unit_id: unitId, weekday, machine_count: 0, planned_time: '', is_active: true, is_double_trip: false, intermediate_business_unit_id: null, is_refrigerated: false, ...patch }]
    })
  }
  async function saveSchedules() {
    if (!supabase || !canManageSchedules) return
    const invalidDoubleRoute = units.flatMap((unit) => Array.from({ length: 7 }, (_, index) => ({ unit, row: scheduleValue(unit.id, index + 1) })))
      .find(({ unit, row }) => row.is_double_trip
        && (!row.intermediate_business_unit_id || row.intermediate_business_unit_id === unit.id))
    if (invalidDoubleRoute) {
      onError(`Для сдвоенного маршрута БЕ «${invalidDoubleRoute.unit.name}» выберите другую промежуточную БЕ.`)
      return
    }
    const payload = units.flatMap((unit) => Array.from({ length: 7 }, (_, index) => {
      const row = scheduleValue(unit.id, index + 1)
      return {
        business_unit_id: unit.id, weekday: index + 1, machine_count: Math.max(0, Math.min(300, Math.floor(Number(row.machine_count) || 0))),
        planned_time: row.planned_time.trim() || null, is_active: (Number(row.machine_count) || 0) > 0,
        is_double_trip: Boolean(row.is_double_trip),
        intermediate_business_unit_id: row.is_double_trip ? row.intermediate_business_unit_id : null,
        is_refrigerated: Boolean(row.is_refrigerated), updated_by: profile.id
      }
    }))
    setScheduleSaving(true)
    const { error } = await supabase.from('rc_shipment_schedules').upsert(payload, { onConflict: 'business_unit_id,weekday' })
    if (error) onError(`Не удалось сохранить график машин: ${error.message}`)
    else {
      // Force a fresh sync when the user returns to the calendar. The SQL generator
      // upserts only schedule-derived fields and leaves dispatcher/shift data intact.
      autoPlanAttempted.current.clear()
      onNotice('График машин сохранён. При возврате в календарь план текущих и будущих дат будет синхронизирован с новыми маршрутами.')
      await loadSchedules()
    }
    setScheduleSaving(false)
  }

  if (page === 'references') return <div className="rc-module-content"><div className="rc-module-intro"><span className="rc-eyebrow">РАСПРЕДЕЛИТЕЛЬНЫЙ ЦЕНТР</span><h2>Справочники отгрузки</h2><p>Повторяющиеся значения выбираются из списка. Это сокращает ручной ввод и снижает количество ошибок.</p></div>
    {!canManageReferences && <div className="rc-readonly-note"><ShieldCheck size={16}/> Доступен просмотр справочников. Изменять их могут диспетчерские и руководящие роли РЦ.</div>}
    <div className="rc-reference-grid">
      <section className="surface-card rc-reference-card"><div className="rc-section-head"><div><h3><Users size={17}/> Грузчики</h3><p>ФИО для выбора в карточке рейса</p></div><span className="rc-count">{loaders.length}</span></div>
        {canManageReferences && <div className="rc-reference-form"><input value={loaderName} onChange={(e) => setLoaderName(e.target.value)} placeholder="Фамилия Имя Отчество" maxLength={180}/><button className="button button-primary" onClick={() => void saveLoader()} disabled={referenceSaving}><Plus size={14}/>{editingLoaderId ? 'Сохранить' : 'Добавить'}</button>{editingLoaderId && <button className="icon-button" title="Отменить редактирование" onClick={() => { setEditingLoaderId(null); setLoaderName('') }}><X size={15}/></button>}</div>}
        <div className="rc-reference-list">{loaders.map((item) => <div className={`rc-reference-row ${item.is_active ? '' : 'inactive'}`} key={item.id}><span>{item.full_name}{!item.is_active && <small>Неактивен</small>}</span>{canManageReferences && <div><button className="icon-button small" title="Редактировать" onClick={() => { setEditingLoaderId(item.id); setLoaderName(item.full_name) }}><Settings2 size={13}/></button><button className="icon-button small" title={item.is_active ? 'Убрать из списка выбора' : 'Вернуть в список выбора'} onClick={() => void toggleActive('rc_shipment_loaders', item.id, !item.is_active)}>{item.is_active ? <X size={13}/> : <CheckCircle2 size={13}/>}</button></div>}</div>)}{!loaders.length && <div className="rc-empty-small">Справочник грузчиков пока пуст.</div>}</div>
      </section>

      <section className="surface-card rc-reference-card"><div className="rc-section-head"><div><h3><Truck size={17}/> Автомобили</h3><p>Номер автомобиля, телефон и ФИО водителя — единая связка для автозаполнения рейса</p></div><span className="rc-count">{vehicles.length}</span></div>
        {canManageReferences && <div className="rc-reference-form rc-reference-form-stack rc-vehicle-reference-form">
          <input value={vehicleDraft.vehicle_number} onChange={(e) => setVehicleDraft({ ...vehicleDraft, vehicle_number: e.target.value })} placeholder="Номер автомобиля" maxLength={40}/>
          <input value={vehicleDraft.phone} onChange={(e) => setVehicleDraft({ ...vehicleDraft, phone: e.target.value })} placeholder="Номер телефона" maxLength={40}/>
          <input value={vehicleDraft.driver_name} onChange={(e) => setVehicleDraft({ ...vehicleDraft, driver_name: e.target.value })} placeholder="ФИО водителя" maxLength={180}/>
          <div className="rc-vehicle-reference-actions"><button className="button button-primary" onClick={() => void saveVehicle()} disabled={referenceSaving}><Plus size={14}/>{vehicleDraft.id ? 'Сохранить' : 'Добавить'}</button>{vehicleDraft.id && <button className="button button-secondary" onClick={() => setVehicleDraft({ id: '', vehicle_number: '', phone: '', driver_name: '' })}>Отмена</button>}</div>
        </div>}
        <div className="rc-reference-list">{vehicles.map((item) => <div className={`rc-reference-row ${item.is_active ? '' : 'inactive'}`} key={item.id}><span><strong>{item.vehicle_number}</strong><small>{item.phone || 'Телефон не указан'} · {item.driver_name || 'Водитель не указан'}{!item.is_active ? ' · Неактивен' : ''}</small></span>{canManageReferences && <div><button className="icon-button small" title="Редактировать" onClick={() => setVehicleDraft({ id: item.id, vehicle_number: item.vehicle_number, phone: item.phone || '', driver_name: item.driver_name || '' })}><Settings2 size={13}/></button><button className="icon-button small" title={item.is_active ? 'Убрать из списка выбора' : 'Вернуть в список выбора'} onClick={() => void toggleActive('rc_shipment_vehicles', item.id, !item.is_active)}>{item.is_active ? <X size={13}/> : <CheckCircle2 size={13}/>}</button></div>}</div>)}{!vehicles.length && <div className="rc-empty-small">Справочник автомобилей пока пуст.</div>}</div>
      </section>

      <section className="surface-card rc-reference-card"><div className="rc-section-head"><div><h3><Warehouse size={17}/> Ворота</h3><p>Список доступных ворот РЦ</p></div><span className="rc-count">{gates.length}</span></div>
        {canManageReferences && <div className="rc-reference-form"><input value={gateName} onChange={(e) => setGateName(e.target.value)} placeholder="Например, 1" maxLength={40}/><button className="button button-primary" onClick={() => void saveGate()} disabled={referenceSaving}><Plus size={14}/>{editingGateId ? 'Сохранить' : 'Добавить'}</button>{editingGateId && <button className="icon-button" title="Отмена" onClick={() => { setEditingGateId(null); setGateName('') }}><X size={15}/></button>}</div>}
        <div className="rc-reference-list">{gates.map((item) => <div className={`rc-reference-row ${item.is_active ? '' : 'inactive'}`} key={item.id}><span>{item.gate_name}{!item.is_active && <small>Неактивны</small>}</span>{canManageReferences && <div><button className="icon-button small" title="Редактировать" onClick={() => { setEditingGateId(item.id); setGateName(item.gate_name) }}><Settings2 size={13}/></button><button className="icon-button small" title={item.is_active ? 'Убрать из списка выбора' : 'Вернуть в список выбора'} onClick={() => void toggleActive('rc_shipment_gates', item.id, !item.is_active)}>{item.is_active ? <X size={13}/> : <CheckCircle2 size={13}/>}</button></div>}</div>)}{!gates.length && <div className="rc-empty-small">Справочник ворот пока пуст.</div>}</div>
      </section>
    </div>
  </div>

  if (page === 'schedules') return <div className="rc-module-content"><div className="rc-module-intro"><span className="rc-eyebrow">РАСПРЕДЕЛИТЕЛЬНЫЙ ЦЕНТР</span><h2>Графики машин</h2><p>Плановое количество машин для каждой БЕ по дням недели. Для каждой БЕ и дня можно задать сдвоенный маршрут с промежуточной точкой и включить рефрижератор. При открытии текущих и будущих дат календарь сверяет рейсы с актуальным графиком.</p></div>
    {!canManageSchedules && <div className="rc-readonly-note"><ShieldCheck size={16}/> Графики доступны для просмотра. Изменять план могут диспетчер, руководитель РЦ и администраторы.</div>}
    <section className="surface-card rc-schedule-card"><div className="rc-schedule-toolbar"><div><strong>Недельный план по БЕ</strong><small>После сохранения графика маршруты текущих и будущих дат обновятся при возврате в календарь. Данные отгрузки сохраняются.</small></div><button className="button button-primary" onClick={() => void saveSchedules()} disabled={!canManageSchedules || scheduleSaving || scheduleLoading || !units.length}><Save size={14}/>{scheduleSaving ? 'Сохраняем…' : 'Сохранить график'}</button></div>
      {scheduleLoading ? <div className="rc-loading"><RefreshCw size={17}/> Загружаем графики…</div> : !units.length ? <div className="rc-empty-state">В справочнике пока нет активных бизнес-единиц.</div> : <div className="rc-schedule-units">{units.map((unit) => <div className="rc-schedule-unit" key={unit.id}><div className="rc-schedule-unit-title"><strong>{unit.name}</strong><span>{unit.code}</span><small>БЕ — конечная точка маршрута</small></div><div className="rc-schedule-grid"><div className="rc-schedule-grid-head"><span>День недели</span><span>Машин</span><span>Плановое время</span><span>Признаки</span></div>{weekdays.map((day, index) => { const row = scheduleValue(unit.id, index + 1); return <div className="rc-schedule-day-wrap" key={day}><div className="rc-schedule-grid-row"><strong>{day}</strong><input aria-label={`${unit.name}: машин в ${day}`} type="number" min="0" max="300" step="1" value={row.machine_count} disabled={!canManageSchedules} onChange={(e) => changeSchedule(unit.id, index + 1, { machine_count: Number(e.target.value) || 0, is_active: true })}/><input aria-label={`${unit.name}: плановое время в ${day}`} type="text" placeholder="к 19:00" value={row.planned_time} maxLength={80} disabled={!canManageSchedules} onChange={(e) => changeSchedule(unit.id, index + 1, { planned_time: e.target.value })}/><div className="rc-schedule-flags"><button type="button" className={`rc-flag-icon-button rc-flag-double-trip ${row.is_double_trip ? 'is-active' : ''}`} title={row.is_double_trip ? 'Отключить сдвоенный маршрут' : 'Настроить сдвоенный маршрут'} aria-label={`Сдвоенный маршрут: ${unit.name}, ${day}`} aria-pressed={row.is_double_trip} disabled={!canManageSchedules} onClick={() => changeSchedule(unit.id, index + 1, { is_double_trip: !row.is_double_trip, intermediate_business_unit_id: row.is_double_trip ? null : row.intermediate_business_unit_id })}><Route size={16}/></button><button type="button" className={`rc-flag-icon-button rc-flag-refrigerated ${row.is_refrigerated ? 'is-active' : ''}`} title={row.is_refrigerated ? 'Отключить рефрижератор' : 'Включить рефрижератор'} aria-label={`Рефрижератор: ${unit.name}, ${day}`} aria-pressed={row.is_refrigerated} disabled={!canManageSchedules} onClick={() => changeSchedule(unit.id, index + 1, { is_refrigerated: !row.is_refrigerated })}><Snowflake size={16}/></button></div></div>{row.is_double_trip && <div className="rc-schedule-intermediate"><label>Промежуточная БЕ (откуда едет машина)<select value={row.intermediate_business_unit_id || ''} disabled={!canManageSchedules} onChange={(e) => changeSchedule(unit.id, index + 1, { intermediate_business_unit_id: e.target.value || null })}><option value="">Выберите промежуточную БЕ</option>{units.filter((candidate) => candidate.id !== unit.id).map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.code} · {candidate.name}</option>)}</select></label><small>Маршрут: {row.intermediate_business_unit_id ? `${units.find((candidate) => candidate.id === row.intermediate_business_unit_id)?.name || 'Промежуточная БЕ'} → ${unit.name}` : `… → ${unit.name}`}</small></div>}</div>})}</div></div>)}</div>}
    </section>
  </div>

  const dayRowsTotal = selectedRows.length
  const extraTripsCount = selectedRows.filter((row) => row.is_extra).length
  const returnTripsCount = selectedRows.filter((row) => row.is_return_trip).length

  // A moved source card remains visible in history on its original date, but it
  // must no longer count as an operating trip for that day. The replacement
  // card on the target date is an addition, even when it occupies a free
  // schedule slot: planned counts represent the schedule slots, while moved-in
  // cards are counted separately as additions.
  const reportActiveRows = selectedRows.filter((row) => !row.moved_to_date && row.return_source_active !== false)
  const reportPlannedTrips = reportActiveRows.filter((row) =>
    Boolean(row.schedule_id) && !row.is_extra && !row.is_return_trip
  ).length
  const reportExtraTrips = reportActiveRows.filter((row) =>
    Boolean(row.moved_from_date) || (!row.is_return_trip && row.is_extra)
  ).length
  const reportReturnTrips = reportActiveRows.filter((row) => row.is_return_trip && !row.moved_from_date).length
  const reportTransferredTrips = selectedRows.filter((row) => Boolean(row.moved_to_date)).length
  const reportNotRedeemedTrips = reportActiveRows.filter((row) => row.is_not_redeemed).length
  const reportTotalTrips = Math.max(0, reportPlannedTrips + reportExtraTrips + reportReturnTrips - reportNotRedeemedTrips)
  const reportTotalCargoPlaces = reportActiveRows.reduce((sum, row) => sum + fullTotal(row), 0)
  return <div className="rc-module-content">
    <div className="rc-module-intro"><span className="rc-eyebrow">РАСПРЕДЕЛИТЕЛЬНЫЙ ЦЕНТР</span><h2>Отгрузка</h2><p>Планирование и контроль рейсов РЦ. На текущие и будущие даты строки по графику создаются автоматически при открытии дня.</p></div>

    <section className="surface-card rc-day-summary rc-day-summary-header">
      <div className="rc-day-summary-main">
        <div className="rc-day-title">
          <div><span className="rc-eyebrow">ВЫБРАННАЯ ДАТА</span><h3>{dateLong(selectedDate)}</h3></div>
        </div>
        <div className="rc-day-actions">
          {canCreate && <button className="button button-secondary" onClick={() => void generatePlan()} disabled={generating}><CalendarDays size={14}/>{generating ? 'Формируем…' : 'Сформировать план'}</button>}
          <button className="button button-secondary" onClick={() => { if (confirmDiscardDraft()) void loadShipments() }} disabled={loading}><RefreshCw size={14}/>{loading ? 'Обновление…' : 'Обновить'}</button>
          {canCreate && <button className="button button-primary rc-add-extra-button" onClick={() => { if (showExtraForm) setExtraRefrigerated(false); setShowExtraForm((v) => !v) }}><Plus size={14}/> Добавить «Доп»</button>}
          <button className="button button-secondary rc-daily-report-button" onClick={() => setShowDailyReport(true)} disabled={!selectedRows.length}><ClipboardList size={14}/> Итоги дня</button>
        </div>
      </div>
      {showExtraForm && <div className="rc-extra-form"><label>Бизнес-единица<select value={extraUnitId} onChange={(e) => setExtraUnitId(e.target.value)}><option value="">Выберите БЕ</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} · {unit.name}</option>)}</select></label><label>Плановое время / условие<input value={extraPlanTime} onChange={(e) => setExtraPlanTime(e.target.value)} placeholder="Например, к 19:00" maxLength={80}/></label><button type="button" className={`rc-flag-icon-button rc-flag-refrigerated ${extraRefrigerated ? 'is-active' : ''}`} title={extraRefrigerated ? 'Рефрижератор включён' : 'Включить рефрижератор'} aria-label="Рефрижератор" aria-pressed={extraRefrigerated} onClick={() => setExtraRefrigerated((value) => !value)}><Snowflake size={17}/></button><button className="button button-primary" onClick={() => void addExtra()} disabled={generating || !extraUnitId}>Создать рейс</button><button className="button button-secondary" onClick={() => { setShowExtraForm(false); setExtraRefrigerated(false) }}>Отмена</button></div>}
      <div className="rc-day-kpis">
        <div><span>Заполнено диспетчером</span><strong>{selectedRows.filter(dispatcherDone).length}/{dayRowsTotal}</strong></div>
        <div><span>Заполнено старшим смены</span><strong>{selectedRows.filter(shiftDone).length}/{dayRowsTotal}</strong></div>
        <div><span>Доп</span><strong>{selectedRows.filter((row) => row.is_extra).length}</strong></div>
        <div><span>Возвратные машины</span><strong>{selectedRows.filter((row) => row.is_return_trip).length}</strong></div>
      </div>
    </section>

    <div className="rc-shipment-workspace">
      <section className="surface-card rc-calendar-card">
        <div className="rc-calendar-head"><div><h3><CalendarDays size={17}/> Календарь отгрузок</h3><p>Нажмите на дату, чтобы открыть рейсы</p></div><div className="rc-month-controls"><button className="icon-button small" onClick={() => changeMonth(-1)} title="Предыдущий месяц"><ChevronLeft size={15}/></button><strong>{monthLabel(month)}</strong><button className="icon-button small" onClick={() => changeMonth(1)} title="Следующий месяц"><ChevronRight size={15}/></button><button className="button button-secondary button-compact" onClick={() => { if (!confirmDiscardDraft()) return; const current = parseISO(todayMsk()); setMonth(new Date(current.getFullYear(), current.getMonth(), 1)); setSelectedDate(todayMsk()); setSelectedShipmentId(null); setShowExtraForm(false) }}>Сегодня</button></div></div>
        <div className="rc-calendar-weekdays">{weekShort.map((day) => <span key={day}>{day}</span>)}</div>
        <div className="rc-calendar-grid">{monthDays.map((day) => {
          const date = toISO(day)
          const isCurrentMonth = day.getMonth() === month.getMonth()
          const rows = dayRows(date)
          const outbound = rows.filter((row) => !row.is_return_trip && !row.is_not_redeemed).length
          const extras = rows.filter((row) => row.is_extra).length
          const notRedeemed = rows.filter((row) => row.is_not_redeemed).length
          const refrigerated = rows.filter((row) => row.is_refrigerated).length
          const doubleTrips = rows.filter((row) => row.is_double_trip).length
          const returnTrips = rows.filter((row) => row.is_return_trip && row.return_source_active).length
          const movedTrips = rows.filter((row) => row.moved_from_date || row.moved_to_date).length
          const isSelected = date === selectedDate
          return <button type="button" key={date} className={`rc-calendar-day ${!isCurrentMonth ? 'outside' : ''} ${isSelected ? 'selected' : ''} ${date === todayMsk() ? 'today' : ''}`} onClick={() => { if (date === selectedDate || !confirmDiscardDraft()) return; if (!isCurrentMonth) setMonth(new Date(day.getFullYear(), day.getMonth(), 1)); setSelectedDate(date); setSelectedShipmentId(null); setShowExtraForm(false) }}>
            <span className="rc-calendar-day-top"><span className="rc-calendar-day-number">{day.getDate()}</span></span>
            {rows.length > 0 && <span className="rc-calendar-day-count" title={`${rows.length} машин`} aria-label={`${rows.length} машин`}>{rows.length}</span>}
            {rows.length > 0 && <span className="rc-calendar-indicators" aria-label={`Рейсов: ${rows.length}`}>
              {outbound > 0 && <span className="rc-calendar-indicator rc-indicator-outbound" title={`Отгрузка РЦ: ${outbound}`}><Truck size={10}/><b>{outbound}</b></span>}
              {extras > 0 && <span className="rc-calendar-indicator rc-indicator-extra" title={`Дополнительные рейсы: ${extras}`}><Plus size={10}/><b>{extras}</b></span>}
              {notRedeemed > 0 && <span className="rc-calendar-indicator rc-indicator-cancelled" title={`Не выкуплен: ${notRedeemed}`}><Ban size={10}/><b>{notRedeemed}</b></span>}
              {refrigerated > 0 && <span className="rc-calendar-indicator rc-indicator-refrigerated" title={`Рефрижератор: ${refrigerated}`}><Snowflake size={10}/><b>{refrigerated}</b></span>}
              {doubleTrips > 0 && <span className="rc-calendar-indicator rc-indicator-double" title={`Сдвоенные маршруты: ${doubleTrips}`}><Route size={10}/><b>{doubleTrips}</b></span>}
              {returnTrips > 0 && <span className="rc-calendar-indicator rc-indicator-return" title={`Возвратные машины: ${returnTrips}`}><Undo2 size={10}/><b>{returnTrips}</b></span>}
              {movedTrips > 0 && <span className="rc-calendar-indicator rc-indicator-moved" title={`Перенесённые рейсы: ${movedTrips}`}><MoveTripGlyph size={14}/><b>{movedTrips}</b></span>}
            </span>}
          </button>
        })}</div>
        <div className="rc-calendar-legend">
          <span className="rc-indicator-outbound"><Truck size={11}/> Отгрузка РЦ</span>
          <span className="rc-indicator-extra"><Plus size={11}/> Дополнительный рейс</span>
          <span className="rc-indicator-cancelled"><Ban size={11}/> Не выкуплен</span>
          <span className="rc-indicator-refrigerated"><Snowflake size={11}/> Рефрижератор</span>
          <span className="rc-indicator-double"><Route size={11}/> Сдвоенный маршрут</span>
          <span className="rc-indicator-return"><Undo2 size={11}/> Возвратная машина</span>
          <span className="rc-indicator-moved"><MoveTripGlyph size={15}/> Перенесённый рейс</span>
        </div>
      </section>

      <section className="rc-selected-day-panel">
        <div
          className="rc-day-records"
          ref={dayRecordsRef}
          onPointerMove={updateShipmentPointerDrag}
          onPointerUp={(event) => finishShipmentPointerDrag(event)}
          onPointerCancel={(event) => finishShipmentPointerDrag(event, true)}
        >
          <div className="rc-day-records-head"><div className="rc-day-records-heading"><strong>Рейсы выбранного дня</strong>{dispatcherFields && <small>Зажмите ⋮ левой кнопкой и перетащите рейс, чтобы изменить порядок · список рядом с номером проставляет последовательность</small>}</div><span>{loading ? 'Обновление…' : `${dayRowsTotal} записей`}</span></div>
          {loading ? <div className="rc-loading"><RefreshCw size={16}/> Загружаем отгрузку…</div> : selectedRows.length ? selectedRows.map((row) => {
            const unit = units.find((item) => item.id === row.business_unit_id)
            const secondUnit = row.is_double_trip ? units.find((item) => item.id === row.second_business_unit_id) : null
            const active = row.id === selectedShipmentId
            const dispatcherComplete = dispatcherDone(row)
            const shiftComplete = shiftDone(row)
            const completionState = dispatcherComplete && shiftComplete ? 'complete' : dispatcherComplete ? 'dispatcher-complete' : 'incomplete'
            const completionLabel = completionState === 'complete'
              ? 'Все поля диспетчера и старшего смены заполнены'
              : completionState === 'dispatcher-complete'
                ? 'Поля диспетчера заполнены, поля старшего смены ожидают заполнения'
                : 'Не все поля диспетчера заполнены'
            const shipmentKind = row.is_return_trip ? 'return' : row.is_extra ? 'extra' : 'outbound'
            const shipmentKindLabel = row.is_return_trip ? 'Возврат БЕ' : row.is_extra ? 'Дополнительный рейс' : 'Отгрузка РЦ'
            const archived = Boolean(row.moved_to_date)
            const operational = !archived && row.return_source_active !== false
            const editableTripNumber = dispatcherFields && operational
            const editingTripNumber = editingTripId === row.id
            return <article
              key={row.id}
              data-shipment-id={row.id}
              className={`rc-shipment-record status-${completionState} ${active ? 'active' : ''} ${archived ? 'is-archived' : ''} ${draggedShipmentId === row.id ? 'is-dragging' : ''} ${dragOverShipmentId === row.id ? `is-drop-target ${dragInsertAfter ? 'is-drop-after' : 'is-drop-before'}` : ''}`}
              onClick={(event) => {
                // Keep the familiar row-to-card selection without intercepting inline controls.
                if (!(event.target as HTMLElement).closest('button, input')) selectShipment(row.id)
              }}
            >
              <span className="rc-record-progress" title={completionLabel} aria-label={completionLabel}/>
              <div
                className="rc-record-cell rc-record-place"
                style={{
                  display: 'grid',
                  // IMPORTANT: .rc-record-cell sets justify-content:center.
                  // Define a full-width explicit track and stretch it so the
                  // grid itself cannot shrink-wrap and appear centered.
                  gridTemplateColumns: 'minmax(0, 1fr)',
                  gridTemplateRows: '9px minmax(0, 1fr)',
                  width: '100%',
                  minWidth: 0,
                  alignContent: 'stretch',
                  alignItems: 'stretch',
                  justifyContent: 'stretch',
                  justifyItems: 'stretch',
                  textAlign: 'left',
                }}
              >
                <span
                  className="rc-record-cell-label"
                  style={{
                    display: 'block',
                    gridRow: 1,
                    alignSelf: 'start',
                    justifySelf: 'stretch',
                    width: '100%',
                    height: 9,
                    lineHeight: '9px',
                    textAlign: 'left',
                  }}
                >Бизнес-единица</span>
                <div
                  role="button"
                  tabIndex={0}
                  className="rc-record-place-content"
                  style={{
                    gridRow: 2,
                    justifySelf: 'stretch',
                    alignSelf: 'stretch',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    justifyContent: 'center',
                    gap: 3,
                    width: '100%',
                    minWidth: 0,
                    maxWidth: '100%',
                    minHeight: 0,
                    margin: 0,
                    padding: 0,
                    border: 0,
                    background: 'transparent',
                    color: 'var(--text)',
                    font: 'inherit',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                  onClick={(event) => { event.stopPropagation(); selectShipment(row.id) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      event.stopPropagation()
                      selectShipment(row.id)
                    }
                  }}
                  aria-label={`Открыть карточку рейса: ${unit?.name || 'Бизнес-единица'}`}
                  title="Открыть карточку рейса"
                >
                  <strong style={{
                    display: 'block', alignSelf: 'flex-start', width: '100%', minWidth: 0, maxWidth: '100%',
                    margin: 0, overflow: 'hidden', color: 'var(--text)', fontSize: 11, fontWeight: 850,
                    lineHeight: 1.2, textAlign: 'left', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>{unit?.name || 'Бизнес-единица'}</strong>
                  {secondUnit && <small style={{
                    display: 'flex', alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'flex-start',
                    gap: 3, width: '100%', minWidth: 0, maxWidth: '100%', margin: 0, overflow: 'hidden',
                    color: 'var(--muted)', fontSize: 8, lineHeight: 1.2, textAlign: 'left',
                    textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}><Route size={11}/> {secondUnit.name}</small>}
                  {row.is_return_trip && <small style={{
                    display: 'flex', alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'flex-start',
                    gap: 3, width: '100%', minWidth: 0, maxWidth: '100%', margin: 0, overflow: 'hidden',
                    color: 'var(--muted)', fontSize: 8, lineHeight: 1.2, textAlign: 'left',
                    textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>Заявка №{row.return_request_no ?? '—'} · вывоз {row.return_transport_date ? dateShort(row.return_transport_date) : '—'}</small>}
                  {row.plan_time && <small style={{
                    display: 'flex', alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'flex-start',
                    gap: 3, width: '100%', minWidth: 0, maxWidth: '100%', margin: 0, overflow: 'hidden',
                    color: 'var(--muted)', fontSize: 8, lineHeight: 1.2, textAlign: 'left',
                    textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>План: {row.plan_time}</small>}
                </div>
              </div>
              <div className="rc-record-cell rc-record-trip">
                <span className="rc-record-cell-label">Номер рейса</span>
                {editingTripNumber ? <div className="rc-record-trip-edit">
                  <input
                    autoFocus
                    value={tripNumberValue}
                    onChange={(event) => setTripNumberValue(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') { event.preventDefault(); void saveInlineTripNumber(row) }
                      if (event.key === 'Escape') { event.preventDefault(); cancelTripNumberEdit() }
                    }}
                    placeholder="00-1245"
                    maxLength={80}
                    aria-label={`Номер рейса для ${unit?.name || 'БЕ'}`}
                  />
                  <div className="rc-record-trip-actions">
                    <button type="button" className="rc-record-mini-action is-save" onClick={() => void saveInlineTripNumber(row)} disabled={tripNumberSaving} title="Сохранить номер рейса" aria-label="Сохранить номер рейса"><Check size={14}/></button>
                    <button type="button" className="rc-record-mini-action is-sequence" onClick={() => void applyTripNumberSequence(row)} disabled={tripNumberSaving || !tripNumberValue.trim()} title="Проставить номера по порядку относительно этой строки" aria-label="Автозаполнить последовательность номеров"><ListOrdered size={14}/></button>
                    <button type="button" className="rc-record-mini-action is-cancel" onClick={cancelTripNumberEdit} disabled={tripNumberSaving} title="Отменить ввод" aria-label="Отменить ввод номера"><X size={13}/></button>
                  </div>
                </div> : <div className="rc-record-trip-value">
                  {row.trip_number
                    ? <><strong>{row.trip_number}</strong>{editableTripNumber && <button type="button" className="rc-record-mini-action is-edit" onClick={() => startTripNumberEdit(row)} title="Изменить номер рейса" aria-label="Изменить номер рейса"><Pencil size={13}/></button>}</>
                    : editableTripNumber
                      ? <button type="button" className="rc-record-trip-add" onClick={() => startTripNumberEdit(row)}><Plus size={12}/> Ввести номер</button>
                      : <strong className="is-empty">Не указан</strong>}
                </div>}
              </div>
              <div className="rc-record-cell rc-record-movement">
                <span className="rc-record-cell-label">Перенос</span>
                {row.moved_to_date ? <div className="rc-record-movement-value is-to"><MoveTripGlyph size={17}/><strong>На {dateShort(row.moved_to_date)}</strong></div>
                  : row.moved_from_date ? <div className="rc-record-movement-value is-from"><MoveTripGlyph size={17}/><strong>С {dateShort(row.moved_from_date)}</strong></div>
                    : <span className="rc-record-no-move">Без переноса</span>}
              </div>
              <div className="rc-record-cell rc-record-flags-cell">
                <span className="rc-record-cell-label">Тип и признаки</span>
                <div className="rc-record-flags" aria-label="Признаки рейса">
                  <span className={`rc-record-kind kind-${shipmentKind}`} title={shipmentKindLabel} aria-label={shipmentKindLabel}>
                    {row.is_return_trip ? <Undo2 size={15}/> : row.is_extra ? <Plus size={15}/> : <Truck size={15}/>}
                  </span>
                  {row.is_refrigerated && <span className="rc-record-flag flag-refrigerated" title="Рефрижератор" aria-label="Рефрижератор"><Snowflake size={14}/></span>}
                  {row.is_double_trip && <span className="rc-record-flag flag-double" title="Сдвоенный маршрут" aria-label="Сдвоенный маршрут"><Route size={14}/></span>}
                  {row.is_not_redeemed && <span className="rc-record-flag flag-not-redeemed" title="Рейс не выкуплен" aria-label="Рейс не выкуплен"><Ban size={14}/></span>}
                </div>
              </div>
              <div className="rc-record-cell rc-record-time-cell">
                <span className="rc-record-cell-label">Время приезда</span>
                <strong className="rc-record-time">{normalizeTime(row.arrival_time) || '—'}</strong>
              </div>
              <div className="rc-record-cell rc-record-total-cell">
                <span className="rc-record-cell-label">Итого, мест</span>
                <strong className="rc-record-total">{fullTotal(row)}</strong>
              </div>
              <div className="rc-record-reorder" aria-label="Порядок рейса">
                {dispatcherFields && operational && <button
                  type="button"
                  className={`rc-record-drag-handle ${draggedShipmentId === row.id ? 'is-active' : ''}`}
                  disabled={reorderingRows}
                  onPointerDown={(event) => startShipmentPointerDrag(event, row)}
                  onClick={(event) => event.stopPropagation()}
                  title="Зажмите левой кнопкой мыши и перетащите, чтобы изменить порядок"
                  aria-label="Зажать и перетащить рейс для изменения порядка"
                ><MoreVertical size={19}/></button>}
              </div>
            </article>
          }) : <div className="rc-empty-state"><CalendarDays size={22}/><strong>На эту дату рейсов пока нет</strong><span>{canCreate ? 'Сформируйте план по графику или добавьте дополнительный рейс.' : 'После формирования плана здесь появятся рейсы.'}</span></div>}
        </div>
      </section>
    </div>
    {draft && <section className="surface-card rc-shipment-editor">
          <div className="rc-editor-head"><div><span className="rc-eyebrow">КАРТОЧКА РЕЙСА</span><h3>{draft.is_double_trip ? `${units.find((unit) => unit.id === draft.business_unit_id)?.name || 'Промежуточная БЕ'} → ${units.find((unit) => unit.id === draft.second_business_unit_id)?.name || 'Конечная БЕ'}` : (units.find((unit) => unit.id === draft.business_unit_id)?.name || 'Рейс')} {draft.is_return_trip && <em className="rc-return-pill">Возврат</em>} {draft.is_double_trip && <span className="rc-double-trip-pill"><Route size={11}/> Сдвоенный</span>} {draft.is_extra && <em className="rc-extra-pill">Доп</em>} {draft.is_refrigerated && <span className="rc-refrigerated-badge" title="Рефрижератор" aria-label="Рефрижератор"><Snowflake size={12}/></span>} {draft.is_not_redeemed && <em className="rc-not-redeemed-pill">Не выкуплен</em>}</h3><p>{draft.is_return_trip ? `${draft.trip_number ? `Рейс № ${draft.trip_number} · ` : ''}Заявка №${draft.return_request_no ?? '—'} · дата вывоза ${draft.return_transport_date ? dateShort(draft.return_transport_date) : '—'} · дата прибытия ${dateShort(draft.shipment_date)}` : `${draft.trip_number ? `№ ${draft.trip_number}` : 'Номер рейса не указан'} · ${dateShort(draft.shipment_date)}`}</p>{draft.moved_to_date && <small className="rc-move-history"><CalendarClock size={12}/> Перенесён на {dateShort(draft.moved_to_date)}</small>}{draft.moved_from_date && <small className="rc-move-history"><CalendarClock size={12}/> Перенесён с {dateShort(draft.moved_from_date)}</small>}</div><div className="rc-editor-head-actions">{dispatcherFields && <button type="button" className="icon-button small rc-move-trigger" title={draft.moved_to_date ? `Рейс уже перенесён на ${dateLong(draft.moved_to_date)}` : draftIsDirty ? 'Сначала сохраните изменения рейса' : 'Перенести рейс'} aria-label="Перенести рейс" disabled={Boolean(draft.moved_to_date) || draftIsDirty || movingShipment} onClick={() => { setMoveTargetDate(tomorrowMsk()); setShowMoveDialog(true) }}><CalendarClock size={16}/></button>}<span className="rc-total-badge">Итого: {fullTotal(draft)}</span></div></div>
          {movedArchive && <div className="rc-readonly-note rc-moved-archive-note"><CalendarClock size={15}/> Историческая карточка: рейс перенесён на {dateShort(draft.moved_to_date || '')}. Данные сохранены для истории и доступны только для просмотра.</div>}
          <div className="rc-editor-section"><div className="rc-editor-section-title"><span>01</span><strong>Данные диспетчера</strong><small>{dispatcherFields ? 'Редактирование доступно' : shiftFields ? 'Маршрут — только просмотр' : 'Только просмотр'}</small></div>
            <div className="rc-flag-actions" aria-label="Признаки рейса">
              {!draft.is_extra && !draft.is_return_trip && (dispatcherFields
                ? <button type="button" className={`rc-flag-icon-button rc-flag-not-redeemed ${draft.is_not_redeemed ? 'is-active' : ''}`} title={draft.is_not_redeemed ? 'Снять отметку «Не выкуплен»' : 'Отметить: не выкуплен, машину не ожидаем'} aria-label="Не выкуплен — машину не ожидаем" aria-pressed={draft.is_not_redeemed} disabled={movedArchive} onClick={() => updateDraft('is_not_redeemed', !draft.is_not_redeemed)}><Ban size={17}/></button>
                : draft.is_not_redeemed && <span className="rc-flag-icon-button is-active is-readonly rc-flag-not-redeemed" title="Не выкуплен — машину не ожидаем" aria-label="Не выкуплен — машину не ожидаем"><Ban size={17}/></span>)}
              {dispatcherFields
                ? <button type="button" className={`rc-flag-icon-button rc-flag-refrigerated ${draft.is_refrigerated ? 'is-active' : ''}`} title={draft.is_refrigerated ? 'Отключить рефрижератор' : 'Включить рефрижератор'} aria-label="Рефрижератор" aria-pressed={draft.is_refrigerated} onClick={() => updateDraft('is_refrigerated', !draft.is_refrigerated)}><Snowflake size={17}/></button>
                : draft.is_refrigerated && <span className="rc-flag-icon-button is-active is-readonly rc-flag-refrigerated" title="Рефрижератор" aria-label="Рефрижератор"><Snowflake size={17}/></span>}
              {dispatcherFields && !draft.is_return_trip
                ? <button type="button" className={`rc-flag-icon-button rc-flag-double-trip ${draft.is_double_trip ? 'is-active' : ''}`} title={draft.is_double_trip ? 'Отключить сдвоенный рейс' : 'Включить сдвоенный рейс'} aria-label="Сдвоенный рейс" aria-pressed={draft.is_double_trip} onClick={() => setDraft((current) => current ? { ...current, is_double_trip: !current.is_double_trip, second_business_unit_id: current.is_double_trip ? null : current.second_business_unit_id } : current)}><Route size={17}/></button>
                : draft.is_double_trip && <span className="rc-flag-icon-button is-active is-readonly rc-flag-double-trip" title="Сдвоенный рейс" aria-label="Сдвоенный рейс"><Route size={17}/></span>}
            </div>
            <div className="rc-editor-grid">
              <label className="rc-field rc-field-wide">{draft.is_return_trip ? 'БЕ заказчика (A)' : draft.is_double_trip ? 'Промежуточная БЕ (A)' : 'Бизнес-единица (A)'}<select value={draft.business_unit_id} disabled={!dispatcherFields || draft.is_return_trip || movedArchive} onChange={(e) => setDraft((current) => current ? { ...current, business_unit_id: e.target.value, second_business_unit_id: current.second_business_unit_id === e.target.value ? null : current.second_business_unit_id } : current)}>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} · {unit.name}</option>)}</select></label>
              {draft.is_double_trip && <label className="rc-field">Конечная БЕ<select value={draft.second_business_unit_id || ''} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateDraft('second_business_unit_id', e.target.value || null)}><option value="">Выберите конечную БЕ</option>{units.filter((unit) => unit.id !== draft.business_unit_id).map((unit) => <option key={unit.id} value={unit.id}>{unit.code} · {unit.name}</option>)}</select></label>}
              <label className="rc-field">Плановое время / условие (B)<input value={draft.plan_time || ''} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateDraft('plan_time', e.target.value)} placeholder="к 19:00" maxLength={80}/></label>
              <label className="rc-field">Номер рейса (C)<input value={draft.trip_number || ''} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateDraft('trip_number', e.target.value)} placeholder="00-00000000" maxLength={80}/></label>
              <label className="rc-field">Время приезда (D)<input type="time" value={normalizeTime(draft.arrival_time)} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateDraft('arrival_time', e.target.value || null)}/></label>
              <label className="rc-field">Ворота (E)<select value={draft.gate || ''} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateDraft('gate', e.target.value)}><option value="">Выберите ворота</option>{gates.filter((gate) => gate.is_active || gate.gate_name === draft.gate).map((gate) => <option key={gate.id} value={gate.gate_name}>{gate.gate_name}{!gate.is_active ? ' · Неактивны' : ''}</option>)}</select></label>
              {dispatcherFields && <div className="rc-field rc-field-wide rc-dispatch-vehicle-row">
                <div className="rc-dispatch-vehicle-grid">
                  <label className="rc-field">Номер автомобиля (K)<input list="rc-vehicle-number-list" value={draft.vehicle_number || ''} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateVehicleField('vehicle_number', e.target.value)} placeholder="Например, Н041МО-33"/><datalist id="rc-vehicle-number-list">{vehicles.filter((vehicle) => vehicle.is_active).map((vehicle) => <option key={vehicle.id} value={vehicle.vehicle_number}>{[vehicle.phone, vehicle.driver_name].filter(Boolean).join(' · ')}</option>)}</datalist></label>
                  <label className="rc-field">Номер телефона (L)<input list="rc-vehicle-phone-list" value={draft.phone || ''} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateVehicleField('phone', e.target.value)} placeholder="Телефон водителя" maxLength={40}/><datalist id="rc-vehicle-phone-list">{vehicles.filter((vehicle) => vehicle.is_active && vehicle.phone).map((vehicle) => <option key={vehicle.id} value={vehicle.phone || ''}>{[vehicle.vehicle_number, vehicle.driver_name].filter(Boolean).join(' · ')}</option>)}</datalist></label>
                  <label className="rc-field">ФИО водителя<input list="rc-vehicle-driver-list" value={draft.driver_name || ''} disabled={!dispatcherFields || movedArchive} onChange={(e) => updateVehicleField('driver_name', e.target.value)} placeholder="Фамилия Имя Отчество" maxLength={180}/><datalist id="rc-vehicle-driver-list">{vehicles.filter((vehicle) => vehicle.is_active && vehicle.driver_name).map((vehicle) => <option key={vehicle.id} value={vehicle.driver_name || ''}>{[vehicle.vehicle_number, vehicle.phone].filter(Boolean).join(' · ')}</option>)}</datalist></label>
                </div>
              </div>}
              {!dispatcherFields && <><label className="rc-field">Номер автомобиля (K)<input value={draft.vehicle_number || ''} disabled/></label><label className="rc-field">Номер телефона (L)<input value={draft.phone || ''} disabled/></label><label className="rc-field">ФИО водителя<input value={draft.driver_name || ''} disabled/></label></>}
            </div>
            <div className="rc-editor-subsection-title"><strong>Данные отгрузки</strong><small>{canEditShiftData ? 'Редактируют диспетчер и старший смены' : 'Только просмотр'}</small></div>
            <div className="rc-editor-grid">
              <label className="rc-field">Начало загрузки (F)<input type="time" value={normalizeTime(draft.loading_start)} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('loading_start', e.target.value || null)}/></label>
              <label className="rc-field">Окончание загрузки (G)<input type="time" value={normalizeTime(draft.loading_end)} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('loading_end', e.target.value || null)}/></label>
              <label className="rc-field">Убытие (H)<input type="time" value={normalizeTime(draft.departure_time)} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('departure_time', e.target.value || null)}/></label>
              <label className="rc-field">Грузчик (J)<select value={draft.loader_id || ''} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('loader_id', e.target.value || null)}><option value="">Не выбран</option>{loaders.filter((loader) => loader.is_active || loader.id === draft.loader_id).map((loader) => <option key={loader.id} value={loader.id}>{loader.full_name}{!loader.is_active ? ' · Неактивен' : ''}</option>)}</select></label>
            </div>
            <div className="rc-editor-grid rc-shipment-quantity-grid">
              <label className="rc-field">КДКЗ (M)<input type="number" min="0" step="1" value={num(draft.kdkz)} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('kdkz', e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value))))}/></label>
              <label className="rc-field">ИМ сток (N)<input type="number" min="0" step="1" value={num(draft.im_stock)} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('im_stock', e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value))))}/></label>
              <label className="rc-field">КДК (P)<input type="number" min="0" step="1" value={num(draft.kdk)} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('kdk', e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value))))}/></label>
              <label className="rc-field">Автополнение / перемещение (Q)<input type="number" min="0" step="1" value={num(draft.auto_fill_move)} disabled={!canEditShiftData || movedArchive} onChange={(e) => updateDraft('auto_fill_move', e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value))))}/></label>
              <div className="rc-field rc-calculated-field"><span>Итого (O)</span><strong>{moneylessTotal(draft)}</strong><small>КДКЗ + ИМ сток</small></div>
              <div className="rc-field rc-calculated-field rc-calculated-primary"><span>Итого (R)</span><strong>{fullTotal(draft)}</strong><small>O + КДК + автополнение / перемещение</small></div>
            </div>
          </div>
          {observer && <div className="rc-readonly-note"><ShieldCheck size={15}/> Режим наблюдателя: изменения недоступны.</div>}
          {(dispatcherFields || canEditShiftData) && <div className="rc-editor-actions"><span>{draftIsDirty ? 'Есть несохранённые изменения.' : 'Все изменения сохранены.'}</span><button className="button button-primary" onClick={() => void saveShipment()} disabled={saving || !draftIsDirty || movedArchive}><Save size={14}/>{saving ? 'Сохраняем…' : 'Сохранить рейс'}</button></div>}
        </section>}
    {showMoveDialog && draft && <div className="rc-move-overlay" role="dialog" aria-modal="true" aria-label="Перенести рейс" onMouseDown={(event) => { if (event.target === event.currentTarget && !movingShipment) setShowMoveDialog(false) }}>
      <div className="rc-move-dialog">
        <header className="rc-move-dialog-head">
          <div><span className="rc-eyebrow">ПЕРЕНОС РЕЙСА</span><h3>Выберите новую дату</h3><p>{draft.trip_number ? `Рейс ${draft.trip_number}` : 'Номер рейса не указан'} · текущая дата {dateShort(draft.shipment_date)}</p></div>
          <button type="button" className="icon-button small" title="Закрыть" aria-label="Закрыть" disabled={movingShipment} onClick={() => setShowMoveDialog(false)}><X size={16}/></button>
        </header>
        <div className="rc-move-dialog-body">
          <label className="rc-field">Дата переноса<input type="date" value={moveTargetDate} onChange={(event) => setMoveTargetDate(event.target.value)} disabled={movingShipment}/></label>
          <p>В новой дате появится копия рейса со всеми заполненными данными и прежним номером. В исходной дате карточка останется в истории с префиксом ADC_.</p>
        </div>
        <footer className="rc-move-dialog-actions">
          <button type="button" className="button button-secondary" disabled={movingShipment} onClick={() => setShowMoveDialog(false)}>Отмена</button>
          <button type="button" className="button button-primary" disabled={movingShipment || !moveTargetDate || moveTargetDate === draft.shipment_date} onClick={() => void moveSelectedShipment()}>{movingShipment ? <><RefreshCw size={14}/> Переносим…</> : <><CalendarClock size={14}/> Перенести рейс</>}</button>
        </footer>
      </div>
    </div>}
    {showDailyReport && <div className="rc-daily-report-overlay" role="dialog" aria-modal="true" aria-label="Итоги отгрузки за день" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowDailyReport(false) }}>
      <div className="rc-daily-report-dialog">
        <div className="rc-daily-report-toolbar"><div><strong>Итоги дня</strong><span>{dateLong(selectedDate)}</span></div><div><button className="button button-secondary" onClick={() => window.print()}><Printer size={14}/> Печать / сохранить PDF</button><button className="button button-secondary rc-report-copy-button" onClick={() => void copyDailyReportImage()} disabled={copyingDailyReport} title="Скопировать отчёт как изображение для вставки в чат"><Copy size={14}/>{copyingDailyReport ? 'Готовим снимок…' : 'Копировать снимок'}</button><button className="icon-button" title="Закрыть" onClick={() => setShowDailyReport(false)}><X size={16}/></button></div></div>
        <div ref={dailyReportSheetRef} className={`rc-daily-report-sheet ${reportActiveRows.length > 10 ? 'is-dense' : ''} ${reportActiveRows.length > 16 ? 'is-ultra-compact' : ''}`}>
          <header className="rc-daily-report-header"><div><span className="rc-report-brand">ПУЛЬС <i>•</i> РЦ</span><h2>Итоги отгрузки</h2><p>{dateLong(selectedDate)}</p></div><div className="rc-report-summary"><span><b>{reportPlannedTrips}</b> плановых</span><span><b>{reportExtraTrips}</b> доп.</span><span><b>{reportReturnTrips}</b> возвратных</span><span><b>{reportTransferredTrips}</b> перенос</span><span><b>{reportNotRedeemedTrips}</b> не выкуплено</span><span><b>{reportTotalTrips.toLocaleString('ru-RU')}</b> итого</span></div></header>
          {reportActiveRows.length ? <table className="rc-daily-report-table"><thead><tr><th>Маршрут / рейс</th><th>План / приезд</th><th>Ворота</th><th>Загрузка / убытие</th><th>Автомобиль / водитель / телефон</th><th>Грузчик</th><th>КДКЗ / ИМ сток / O</th><th>КДК / перемещение / R</th><th>Итого грузомест</th></tr></thead><tbody>{reportActiveRows.map((row) => {
            const first = units.find((unit) => unit.id === row.business_unit_id)
            const second = row.is_double_trip ? units.find((unit) => unit.id === row.second_business_unit_id) : null
            const loader = loaders.find((item) => item.id === row.loader_id)
            return <tr key={row.id}>
              <td><strong>{first?.name || 'БЕ не указана'}{second && <> <Route size={9} className="rc-report-route-icon"/> {second.name}</>}</strong><small>{row.is_return_trip ? `ВОЗВРАТ · заявка №${row.return_request_no ?? '—'} · вывоз ${row.return_transport_date ? dateShort(row.return_transport_date) : '—'}` : `№ ${row.trip_number || '—'} ${row.is_extra ? '· ДОП' : ''}`} {row.moved_from_date ? `· ПЕРЕНОС С ${dateShort(row.moved_from_date)} · ДОП` : ''} {row.moved_to_date ? `· ПЕРЕНОС НА ${dateShort(row.moved_to_date)}` : ''} {row.is_refrigerated ? '· ❄' : ''} {row.is_not_redeemed ? '· НЕ ВЫКУПЛЕН' : ''}</small></td>
              <td>{row.plan_time || '—'}<small>Факт: {normalizeTime(row.arrival_time) || '—'}</small></td>
              <td>{row.gate || '—'}</td>
              <td>{normalizeTime(row.loading_start) || '—'} – {normalizeTime(row.loading_end) || '—'}<small>Убытие: {normalizeTime(row.departure_time) || '—'}</small></td>
              <td><strong>{row.vehicle_number || '—'}</strong><small>{row.driver_name || 'Водитель не указан'}</small><small>{row.phone || 'Телефон не указан'}</small></td>
              <td>{loader?.full_name || '—'}</td>
              <td>{row.kdkz ?? 0} / {row.im_stock ?? 0}<strong className="rc-report-number">{moneylessTotal(row)}</strong></td>
              <td>{row.kdk ?? 0} / {row.auto_fill_move ?? 0}<strong className="rc-report-number">{movementTotal(row)}</strong></td>
              <td><strong className="rc-report-number rc-report-grand-total">{fullTotal(row).toLocaleString('ru-RU')}</strong></td>
            </tr>
          })}</tbody></table> : <div className="rc-report-empty">На выбранную дату рейсов нет.</div>}
          <footer className="rc-daily-report-footer"><span>Сформировано в ПУЛЬС · Распределительный центр</span><span>Итого грузомест — {reportTotalCargoPlaces.toLocaleString('ru-RU')}</span></footer>
        </div>
        <div className="rc-daily-report-hint">Отчёт подготовлен для одного снимка экрана. При печати выберите альбомную ориентацию или сохранение в PDF.</div>
      </div>
    </div>}
  </div>
}
