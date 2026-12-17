/** Legacy operational roles stored in profiles.role and used by existing request workflows. */
export type OperationalRole = 'customer' | 'dispatcher' | 'utz' | 'admin'
/** General portal roles also include the read-only Security observer role. */
export type Role = OperationalRole | 'security'
export type PortalRole = Role | 'super_admin' | 'technician' | 'be' | 'security' | 'energy'
export type DispatcherPosition = 'Диспетчер' | 'Руководитель РЦ' | 'Старший смены РЦ'
export type RequestStatus = 'created' | 'search' | 'confirmed' | 'completed' | 'cancelled'
export type CargoType = 'goods' | 'equipment' | 'packaging'

export interface Profile {
  id: string
  username: string
  /** Operational role retained for the existing transport-request permissions. */
  role: OperationalRole
  /** Portal role controls which modules are visible to the user. */
  portal_role?: PortalRole | null
  /** Distinguishes the three matrix positions that share the dispatcher operational role. */
  position_title?: DispatcherPosition | null
  business_unit_id: string | null
  default_from_id: string | null
  is_active: boolean
}
export interface BusinessUnit {
  id: string
  code: string
  name: string
  kind: 'BE' | 'RC'
  address: string | null
  is_active: boolean
}
export interface CargoLine {
  cargo_type: CargoType
  stock_pallets: number
  kdk_pallets: number
  packaging_qty: number
  equipment_pallet_places: number
}
export interface TransportRequest {
  id: string
  request_no: number
  requester_id: string
  business_unit_id: string | null
  registry_file_path?: string | null
  registry_file_name?: string | null
  transport_date: string
  slot_number: number
  slot_type: 'main' | 'reserve'
  from_unit_id: string | null
  from_other_address: string | null
  to_unit_id: string | null
  to_other_address: string | null
  capacity_tons: number
  loading_type: 'rear' | 'side'
  status: RequestStatus
  dispatcher_comment: string | null
  created_at?: string
  updated_at?: string
  transport_task_number?: string | null
  request_comment?: string | null
  rc_arrival_slot_date?: string | null
  rc_arrival_slot_hour?: number | null
  rc_arrival_slot_source?: 'dockslot' | 'puls_evening' | null
  dockslot_booking_id?: string | null
  dockslot_arrival_date?: string | null
  dockslot_slot_hour?: number | null
  dockslot_sync_status?: 'not_required' | 'pending' | 'booked' | 'error' | 'cancelled'
  dockslot_sync_error?: string | null
  profiles?: { username: string } | null
  business_units?: { code: string; name: string } | null
  request_cargo?: CargoLine[]
}
