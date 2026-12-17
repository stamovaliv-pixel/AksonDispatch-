import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...cors, 'Content-Type': 'application/json' }
})

type PortalRole = 'super_admin' | 'admin' | 'technician' | 'utz' | 'dispatcher' | 'be' | 'customer' | 'security' | 'energy'
type LegacyRole = 'customer' | 'dispatcher' | 'utz' | 'admin'
type DispatcherPosition = 'Диспетчер' | 'Руководитель РЦ' | 'Старший смены РЦ'
const portalRoles: PortalRole[] = ['super_admin', 'admin', 'technician', 'utz', 'dispatcher', 'be', 'customer', 'security', 'energy']
const positions: DispatcherPosition[] = ['Диспетчер', 'Руководитель РЦ', 'Старший смены РЦ']
const legacyRoleFor = (role: PortalRole): LegacyRole => {
  if (role === 'super_admin' || role === 'admin') return 'admin'
  if (role === 'technician' || role === 'be' || role === 'security' || role === 'energy') return 'customer'
  if (role === 'utz') return 'utz'
  if (role === 'dispatcher') return 'dispatcher'
  return 'customer'
}

Deno.serve(async (req) => {
  try {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const url = Deno.env.get('SUPABASE_URL')
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !anon || !service) return json({ error: 'Server configuration is incomplete.' }, 500)

  const authHeader = req.headers.get('Authorization') || ''
  const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } } })
  const { data: userData, error: userError } = await caller.auth.getUser()
  if (userError || !userData.user) return json({ error: 'Unauthorized' }, 401)

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON body.' }, 400) }

  const admin = createClient(url, service)
  const actorId = userData.user.id
  const { data: actor, error: actorError } = await admin.from('profiles')
    .select('role,portal_role,is_active').eq('id', actorId).single()
  const actorRole = String(actor?.portal_role || actor?.role || '')
  if (actorError) return json({ error: 'Не удалось проверить права администратора.', details: actorError.message }, 500)
  if (!actor?.is_active || !['admin', 'super_admin'].includes(actorRole)) return json({ error: 'Недостаточно прав: изменение пользователей доступно только администратору и суперадминистратору.' }, 403)
  const actorIsSuperAdmin = actorRole === 'super_admin'

  const userId = String(body.user_id || '')
  const username = String(body.username || '').trim()
  const requestedRole = String(body.portal_role || body.role || '').trim() as PortalRole
  // Hidden UI fields can retain old values after changing a user's role.
  // Only keep assignments that are meaningful for the selected portal role.
  const rawBusinessUnitId = typeof body.business_unit_id === 'string' && body.business_unit_id ? body.business_unit_id : null
  const rawDefaultFromId = typeof body.default_from_id === 'string' && body.default_from_id ? body.default_from_id : null
  const businessUnitId = ['customer', 'be'].includes(requestedRole) ? rawBusinessUnitId : null
  const defaultFromId = ['customer', 'dispatcher'].includes(requestedRole) ? rawDefaultFromId : null
  const password = typeof body.password === 'string' ? body.password : ''
  const positionValue = body.position_title == null ? '' : String(body.position_title)
  if (body.is_active !== undefined && typeof body.is_active !== 'boolean') return json({ error: 'Поле is_active должно иметь логическое значение.' }, 400)
  const isActive = typeof body.is_active === 'boolean' ? body.is_active : undefined

  if (!userId || !/^[A-Za-z0-9_-]{3,40}$/.test(username) || !portalRoles.includes(requestedRole)) {
    return json({ error: 'Проверьте логин и роль пользователя.' }, 400)
  }
  if (password && (password.length < 12 || password.length > 128)) return json({ error: 'Новый пароль должен содержать от 12 до 128 символов.' }, 400)
  if (requestedRole === 'super_admin' && !actorIsSuperAdmin) return json({ error: 'Назначить суперадминистратора может только суперадминистратор.' }, 403)

  const { data: oldProfile, error: profileReadError } = await admin.from('profiles')
    .select('id,username,role,portal_role,position_title,business_unit_id,default_from_id,is_active')
    .eq('id', userId).single()
  if (profileReadError) return json({ error: 'Не удалось прочитать профиль пользователя.', details: profileReadError.message }, 500)
  if (!oldProfile) return json({ error: 'Пользователь не найден.' }, 404)
  const oldPortalRole = String(oldProfile.portal_role || oldProfile.role)
  if (oldPortalRole === 'super_admin' && !actorIsSuperAdmin) return json({ error: 'Управлять учётной записью суперадминистратора может только суперадминистратор.' }, 403)
  if (userId === actorId && (requestedRole !== oldPortalRole || isActive === false)) {
    return json({ error: 'Нельзя изменить собственную роль или отключить свою учётную запись.' }, 400)
  }
  if (!actorIsSuperAdmin && requestedRole === 'super_admin') return json({ error: 'Назначить суперадминистратора может только суперадминистратор.' }, 403)

  const oldPosition = positions.includes(oldProfile.position_title as DispatcherPosition)
    ? oldProfile.position_title as DispatcherPosition
    : 'Диспетчер'
  const positionTitle: DispatcherPosition | null = requestedRole === 'dispatcher'
    ? (positions.includes(positionValue as DispatcherPosition) ? positionValue as DispatcherPosition : oldPosition)
    : null
  if (requestedRole !== 'dispatcher' && positionValue) return json({ error: 'Должность может быть указана только для роли «Диспетчер».' }, 400)

  const { data: existingProfiles, error: usernameLookupError } = await admin.from('profiles').select('id,username').neq('id', userId)
  if (usernameLookupError) return json({ error: 'Не удалось проверить уникальность логина.' }, 500)
  if ((existingProfiles || []).some((profile) => profile.username.toLowerCase() === username.toLowerCase())) {
    return json({ error: 'Пользователь с таким логином уже существует. Логин не должен отличаться только регистром.' }, 409)
  }

  const unitIds = [businessUnitId, defaultFromId].filter((value): value is string => Boolean(value))
  let unitRows: { id: string; kind: string; is_active: boolean }[] = []
  if (unitIds.length) {
    const { data, error } = await admin.from('business_units').select('id,kind,is_active').in('id', [...new Set(unitIds)])
    if (error) return json({ error: 'Не удалось проверить выбранные БЕ.' }, 500)
    unitRows = data || []
  }
  if (requestedRole === 'be' && !businessUnitId) return json({ error: 'Для роли БЕ необходимо назначить бизнес-единицу.' }, 400)
  if (businessUnitId) {
    const assigned = unitRows.find((unit) => unit.id === businessUnitId)
    if (!assigned || assigned.kind !== 'BE' || !assigned.is_active) return json({ error: 'Бизнес-единица должна быть действующей БЕ.' }, 400)
  }
  if (defaultFromId) {
    const origin = unitRows.find((unit) => unit.id === defaultFromId)
    if (!origin || origin.kind !== 'BE' || !origin.is_active) return json({ error: 'БЕ по умолчанию должна быть действующей.' }, 400)
  }

  const email = `${username.toLowerCase()}@login.akson-transport.invalid`
  const { data: authUser, error: authReadError } = await admin.auth.admin.getUserById(userId)
  if (authReadError || !authUser.user) return json({ error: 'Не удалось найти учётную запись авторизации.' }, 404)
  const oldEmail = authUser.user.email
  const authUpdate: { email?: string; email_confirm?: boolean; password?: string } = {}
  if (oldProfile.username.toLowerCase() !== username.toLowerCase()) {
    authUpdate.email = email
    authUpdate.email_confirm = true
  }
  if (password) authUpdate.password = password
  if (Object.keys(authUpdate).length) {
    const { error } = await admin.auth.admin.updateUserById(userId, authUpdate)
    if (error) return json({ error: `Не удалось обновить данные входа: ${error.message}` }, 400)
  }

  const legacyRole = legacyRoleFor(requestedRole)
  const updatePayload: Record<string, unknown> = {
    username,
    role: legacyRole,
    portal_role: requestedRole,
    position_title: positionTitle,
    business_unit_id: businessUnitId,
    default_from_id: defaultFromId
  }
  if (isActive !== undefined) updatePayload.is_active = isActive
  const { error: updateError } = await admin.from('profiles').update(updatePayload).eq('id', userId)
  if (updateError) {
    if (authUpdate.email && oldEmail) await admin.auth.admin.updateUserById(userId, { email: oldEmail, email_confirm: true })
    return json({ error: updateError.message }, 400)
  }

  const { error: auditError } = await admin.from('audit_log').insert({
    actor_id: actorId,
    action: 'profile_update',
    entity_type: 'profile',
    entity_id: userId,
    details: {
      old: {
        username: oldProfile.username,
        legacy_role: oldProfile.role,
        portal_role: oldPortalRole,
        position_title: oldProfile.position_title,
        business_unit_id: oldProfile.business_unit_id,
        default_from_id: oldProfile.default_from_id,
        is_active: oldProfile.is_active
      },
      new: {
        username,
        legacy_role: legacyRole,
        portal_role: requestedRole,
        position_title: positionTitle,
        business_unit_id: businessUnitId,
        default_from_id: defaultFromId,
        is_active: isActive === undefined ? oldProfile.is_active : isActive,
        password_changed: Boolean(password)
      }
    }
  })
  const response: Record<string, unknown> = { id: userId, username, role: legacyRole, portal_role: requestedRole, position_title: positionTitle, is_active: isActive === undefined ? oldProfile.is_active : isActive }
  if (auditError) {
    console.error('admin-update-user: profile saved but audit entry failed:', auditError.message)
    response.warning = `Профиль сохранён, но запись в журнал аудита не добавлена: ${auditError.message}`
  }
  return json(response)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('admin-update-user failed:', message)
    return json({ error: 'Внутренняя ошибка admin-update-user.', details: message }, 500)
  }
})
