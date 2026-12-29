// ════════════════════════════════════════════════════════
// tusdatos — la consulta de antecedentes, hecha por nosotros.
//
// QUÉ HACE
//   1. Lanza la consulta de un documento en TusDatos (/api/launch).
//   2. La consulta es ASÍNCRONA: devuelve un jobid y tarda ~1 minuto. El
//      resultado se recoge por su webhook (individualCompleted) o releyendo
//      /api/results/{jobid}.
//   3. Traduce el resultado a la categoría que usa Lincoin —bajo, medio,
//      alto— y la guarda en el perfil.
//   4. Con el veredicto negativo, Lincoin deja de permitir la transferencia.
//
// POR QUÉ LA HACEMOS NOSOTROS
//   Antes se le pedía el veredicto a Kumplo y Kumplo consultaba TusDatos.
//   Ese camino nunca devolvió el resultado, y desde acá no había forma de
//   saber si el problema era nuestro o suyo. Consultando directo, el
//   resultado es nuestro: lo vemos, lo guardamos y respondemos por él. A
//   Kumplo se le ENVÍA el detalle y el PDF para que su expediente quede
//   completo — al revés de como estaba.
//
// LO QUE TUSDATOS DEVUELVE Y CÓMO SE LEE
//   /api/results/{jobid} → { estado, id, nombre, validado, hallazgo,
//   hallazgos: 'Alto'|'Medio'|'Bajo'|…, error, errores, results }
//   'hallazgos' es la categoría ya calculada según la categorización que la
//   empresa configuró en su panel. Es la que mandamos usar: replicar ese
//   cálculo acá sería mantener dos criterios que se van a separar.
//
// UN VEREDICTO AUSENTE NO ES UN VEREDICTO EN CONTRA
//   Si la consulta falla, queda a medias, o el documento no se pudo validar,
//   NO se bloquea a nadie. Solo corta una categoría explícita. Esta regla ya
//   costó caro una vez: un 'desconocido' convertido en 'no puede operar'
//   rechazó a un cliente legítimo diciéndole que estaba restringido.
//
// LAS CREDENCIALES VIVEN EN LA BÓVEDA
//   TUSDATOS_USER + TUSDATOS_PASSWORD (Basic), o TUSDATOS_TOKEN (Bearer).
//   Nunca se guardan en la base ni se devuelven al panel.
//
// ARRANCA APAGADO.
// ════════════════════════════════════════════════════════

import { CRITERIO as CRITERIO_RISK, consultaSinFiltroJudicial } from '../sarblock/traductor.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { mergeRaw, setRawPath } from '../_shared/raw-data.ts'
import { municipioPorNombre, municipioPorCodigo } from '../_shared/municipios.ts'
import { requireMfaSession, igualSeguro } from '../_shared/admin-auth.ts'
import { traeSecretoDeLaBase } from '../_shared/webhook-auth.ts'
import { esNitEmpresa, normDoc as normDocNit } from '../_shared/cupos.ts'
import { sobraConDv } from '../_shared/ficha-nit.ts'
import { leerPorPaginas } from '../_shared/paginas.ts'
import { equipoPermite } from '../_shared/equipo.ts'
import { aprobacionVigente } from '../_shared/aprobacion-aml.ts'
import { pasaConFuentePendiente } from '../_shared/fuente-pendiente.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const TD_USER = Deno.env.get('TUSDATOS_USER') ?? ''
const TD_PASS = Deno.env.get('TUSDATOS_PASSWORD') ?? ''
const TD_TOKEN = Deno.env.get('TUSDATOS_TOKEN') ?? ''
// Secreto con el que TusDatos firma sus webhooks hacia nosotros (BearerAuth).
const TD_WEBHOOK = Deno.env.get('TUSDATOS_WEBHOOK_SECRET') ?? ''
// Credencial para ENVIARLE el resultado a Kumplo.
const KUMPLO_KEY = Deno.env.get('KUMPLO_API_KEY') ?? ''

const db = createClient(SUPABASE_URL, SERVICE_KEY)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const CONFIG_KEY = 'tusdatos_config'

type Config = {
  activo: boolean
  // Pruebas: http://docs.tusdatos.co — respuestas estáticas, no gasta créditos.
  // Producción: https://dash-board.tusdatos.co — gasta créditos del plan.
  baseUrl: string
  // 'medio' bloquea salvo que esto esté en true.
  soloBloquearAlto: boolean
  bloquear: boolean
  // Ids de cuentas en la prueba. Vacío = todas.
  soloEstosUsuarios: string[]
  // Cada /api/launch en producción GASTA UN CRÉDITO. Con esto se evita
  // relanzar un documento consultado hace poco.
  horasCache: number
  riskActivo: boolean       // usar el padrón Lincoin Risk antes de pagar
  riskDiasVigencia: number  // cuántos días vale un resultado del padrón
  // Enviar el resultado y el PDF a Kumplo cuando la consulta termina.
  enviarAKumplo: boolean
  kumploBaseUrl: string
  kumploRutaResultado: string
  // Consultas PAGADAS por cuenta y por día (las de Lincoin Risk no cuentan).
  topeDiario?: number
}

const CONFIG_POR_DEFECTO: Config = {
  activo: false,
  baseUrl: 'https://dash-board.tusdatos.co',
  soloBloquearAlto: false,
  bloquear: true,
  soloEstosUsuarios: [],
  horasCache: 6,
  // El padrón entra encendido: no usarlo es pagar dos veces por el mismo dato.
  riskActivo: true,
  // 90 días. Un dato de hace un año no sirve para decidir hoy, y el monitoreo
  // de TusDatos solo cubre a quien está inscrito allá.
  riskDiasVigencia: 90,
  enviarAKumplo: false,
  kumploBaseUrl: 'https://tqscdruogiaqpbntfywh.supabase.co/functions/v1/super-handler',
  kumploRutaResultado: '/partner/aml-externo',
}

async function leerConfig(): Promise<Config> {
  try {
    const { data } = await db.from('system_config').select('value').eq('key', CONFIG_KEY).single()
    if (!data?.value) return CONFIG_POR_DEFECTO
    return { ...CONFIG_POR_DEFECTO, ...JSON.parse(data.value) }
  } catch { return CONFIG_POR_DEFECTO }
}

async function guardarConfig(c: Config) {
  await db.from('system_config').upsert({ key: CONFIG_KEY, value: JSON.stringify(c) }, { onConflict: 'key' })
}

function hayCredencial(): boolean {
  return !!TD_TOKEN || (!!TD_USER && !!TD_PASS)
}

// Basic o Bearer, según lo que haya en la Bóveda. TusDatos acepta los dos y
// el token es preferible: no viaja la contraseña en cada petición.
function cabeceraAuth(): string {
  if (TD_TOKEN) return `Bearer ${TD_TOKEN}`
  return `Basic ${btoa(`${TD_USER}:${TD_PASS}`)}`
}

// La dirección base es FIJA. Antes salía de la configuración (editable desde
// el panel) y las credenciales Basic viajan en cada petición: quien cambiara
// la dirección a un servidor suyo recibía el usuario y la contraseña de
// TusDatos en la siguiente consulta.
const TD_BASE = 'https://dash-board.tusdatos.co'
async function llamarTD(c: Config, ruta: string, metodo: 'GET' | 'POST', cuerpo?: unknown) {
  void c
  const destino = new URL(String(ruta ?? '').startsWith('/') ? String(ruta) : `/${ruta ?? ''}`, TD_BASE)
  if (destino.host !== new URL(TD_BASE).host) return { ok: false, status: 0, body: null, texto: 'ruta inválida', url: TD_BASE }
  const url = `${destino.origin}${destino.pathname}${destino.search}`
  try {
    const r = await fetch(url, {
      method: metodo,
      headers: {
        Authorization: cabeceraAuth(),
        ...(cuerpo ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
    })
    const texto = await r.text()
    let body: any = null
    try { body = JSON.parse(texto) } catch { /* puede no ser JSON */ }
    return { ok: r.ok, status: r.status, body, texto: texto.slice(0, 600), url }
  } catch (e) {
    // Status 0 = no se llegó. Se distingue a propósito de un rechazo de ellos.
    return { ok: false, status: 0, body: null, texto: `no se pudo contactar: ${(e as Error)?.message ?? 'error de red'}`, url }
  }
}

async function auditar(action: string, metadata: Record<string, unknown>) {
  try { await db.from('audit_log').insert({ action, metadata }) } catch { /* nunca frena la consulta */ }
}

// ── Identidad de quien llama ──────────────────────────────────────────────
async function quienLlama(req: Request): Promise<{ userId: string | null; esAdmin: boolean; servicio?: boolean; mfaFalta?: string | null }> {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!jwt) return { userId: null, esAdmin: false }
  if (SERVICE_KEY && igualSeguro(jwt, SERVICE_KEY)) return { userId: null, esAdmin: true, servicio: true }
  try {
    const { data: { user } } = await db.auth.getUser(jwt)
    if (!user) return { userId: null, esAdmin: false }
    const { data } = await db.from('users').select('role').eq('id', user.id).single()
    // Ser admin no alcanza: del equipo, solo Cumplimiento (y el dueño) opera
    // acá. Antes un miembro de Tesorería o de "Solo lectura" podía leer los
    // veredictos AML o cambiar su configuración llamando directo.
    const esAdminRol = (data as any)?.role === 'admin'
      && (await equipoPermite(db, user.id, 'cumplimiento', { email: user.email ?? null })).ok
    if (!esAdminRol) return { userId: user.id, esAdmin: false }
    // Admin SOLO con la sesión que pasó el 2FA. Las acciones "de cliente"
    // (estado, verificar, verificar_beneficiario) aceptan a un admin sobre la
    // cuenta de OTRO y no pasaban por exigirAdmin: con solo la contraseña de
    // un miembro de Cumplimiento se leían las fichas AML de cualquier cliente
    // y se lanzaban consultas pagadas sin tope.
    const mfa = await requireMfaSession(db, req, user.id)
    return { userId: user.id, esAdmin: !mfa, mfaFalta: mfa }
  } catch { return { userId: null, esAdmin: false } }
}

// Las acciones de administración (decidir un caso, el registro de riesgo, la
// bandeja de cumplimiento, la configuración) exigen además que la SESIÓN haya
// pasado el segundo factor: la misma regla de admin-data. Con solo la
// contraseña de un admin se podía aprobar un caso frenado por AML.
async function exigirAdmin(req: Request, yo: { userId: string | null; esAdmin: boolean; servicio?: boolean; mfaFalta?: string | null }): Promise<Response | null> {
  if (!yo.esAdmin) return yo.mfaFalta ? json({ error: yo.mfaFalta }, 403) : json({ error: 'No autorizado' }, 401)
  if (yo.servicio) return null
  const mfa = await requireMfaSession(db, req, yo.userId)
  return mfa ? json({ error: mfa }, 403) : null
}

// ── Tope diario de consultas por cuenta ───────────────────────────────────
// Cada consulta nueva gasta un crédito del plan y devuelve datos de un
// tercero. Sin tope, cualquier cuenta podía lanzar cientos (poniendo
// documentos ajenos en su lista de contactos) y vaciar el plan, o usarlo para
// averiguar a quién pertenece un documento. Cuentan los lanzamientos y los
// fallidos (un fallido también llega al proveedor). Los admins no tienen tope.
// El tope era de 30 y contaba también los intentos fallidos: una empresa que
// inscribía una nómina se quedaba con sus beneficiarios "consultando" para
// siempre (y sin poder enviarles, porque sin resultado no sale plata). Ahora
// cuenta solo lo que de verdad se paga, es de 200 por defecto y Cumplimiento
// lo ajusta en la configuración (topeDiario).
const TOPE_CONSULTAS_DIA = 200
async function topeDiarioAgotado(userId: string, c?: Config): Promise<boolean> {
  try {
    const tope = Number(c?.topeDiario) > 0 ? Number(c?.topeDiario) : TOPE_CONSULTAS_DIA
    const desde = new Date(Date.now() - 24 * 3600_000).toISOString()
    const { count, error } = await db.from('audit_log').select('id', { count: 'exact', head: true })
      .eq('action', 'tusdatos.lanzado')
      .eq('metadata->>userId', userId).gte('created_at', desde)
    if (error) return false   // sin poder contar, no se frena una verificación legítima
    return (count ?? 0) >= tope
  } catch { return false }
}
const MSG_TOPE = 'Llegaste al máximo de verificaciones por hoy. Las que faltan quedan en cola y se completan solas.'

// Cuándo se vuelve a intentar una consulta que no terminó (falló el
// lanzamiento, el job expiró o quedó en cola por el tope): cada vez espera
// más, y a los ocho intentos se deja para revisión del equipo.
const MAX_INTENTOS_TD = 8
function proximoIntento(intentos: number): string {
  const min = Math.min(240, 5 * Math.pow(2, Math.max(0, intentos - 1)))
  return new Date(Date.now() + min * 60_000).toISOString()
}
function debeReintentar(f: any): boolean {
  const est = String(f?.estado ?? '')
  if (est === 'procesando' && !f?.jobid) return true
  if (est !== 'error' && est !== 'expirado' && est !== 'en_espera') return false
  if (Number(f?.intentos ?? 0) >= MAX_INTENTOS_TD) return false
  const cuando = Date.parse(String(f?.proximoIntento ?? '')) || ((Date.parse(String(f?.at ?? '')) || 0) + 5 * 60_000)
  return Date.now() >= cuando
}

// ¿Ese documento es de uno de SUS beneficiarios inscritos? Solo de esos se
// puede pedir antecedentes desde la cuenta del cliente.
function docEnContactos(raw: any, documento: string): boolean {
  const d = String(documento ?? '').replace(/\D/g, '')
  if (!d) return false
  const contactos: any[] = Array.isArray(raw?.mouvContacts) ? raw.mouvContacts : []
  return contactos.some((x: any) => {
    const c = String(x?.docNumber ?? '').replace(/\D/g, '')
    // Con o sin dígito de verificación (NIT).
    return !!c && (c === d || c.slice(0, -1) === d || d.slice(0, -1) === c)
  })
}

// ¿Ese reporte es de ESTA cuenta (su propia consulta o la de un beneficiario
// suyo, vigente o archivada)? El id del reporte circula en el registro
// compartido de riesgo: sin esto, cualquiera bajaba el PDF de otro.
function reporteEsDeLaCuenta(raw: any, reportId: string): boolean {
  const td = raw?.tusdatos ?? {}
  const ids = new Set<string>()
  if (td.reportId) ids.add(String(td.reportId))
  for (const grupo of [td.beneficiarios, td.beneficiariosArchivados]) {
    for (const f of Object.values(grupo ?? {})) if ((f as any)?.reportId) ids.add(String((f as any).reportId))
  }
  return ids.has(String(reportId))
}

function enLaPrueba(c: Config, userId: string): boolean {
  return !c.soloEstosUsuarios?.length || c.soloEstosUsuarios.includes(userId)
}

// ── Verificación reforzada para BAJAR una protección ─────────────────────
// Apagar la verificación de antecedentes deja pasar envíos que hoy se
// frenan. Encenderla no le hace daño a nadie; apagarla sí, y por eso solo
// esa dirección pide confirmar la identidad.
//
// Se reutiliza el mismo mecanismo del panel (admin-data): la marca vive en
// system_config bajo stepup_<uid> y la escribe quien verifica el código del
// correo. Un segundo mecanismo paralelo se desincroniza y termina siendo un
// candado que se abre solo.
const STEP_UP_TTL_MS = 30 * 60_000
function sessionIdOf(req: Request): string | null {
  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    const part = jwt.split('.')[1]
    if (!part) return null
    const pad = part.replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(pad + '='.repeat((4 - pad.length % 4) % 4)))?.session_id ?? null
  } catch { return null }
}
const SIN_SESION = '__sin_sesion__'

// Qué factores faltan. El del correo es el piso y se pide siempre; el de la
// app solo si la cuenta TIENE 2FA activo — exigir un código que ninguna app
// está generando sería un candado imposible de abrir.
async function faltaVerificar(req: Request, userId: string): Promise<string[]> {
  const sid = sessionIdOf(req) ?? SIN_SESION
  const vigente = (t: unknown) => !!t && (Date.now() - Number(t) < STEP_UP_TTL_MS)
  let est: any = {}
  let tiene2fa = false
  try {
    const { data } = await db.from('system_config').select('value').eq('key', `stepup_${userId}`).single()
    const todo = data?.value ? JSON.parse(data.value) : {}
    // Solo la marca de ESTA sesión. Antes caía a la clave comodín
    // __sin_sesion__, así que una marca dejada por un token viejo o sin
    // session_id habilitaba el paso reforzado de CUALQUIER otra sesión de la
    // misma cuenta durante media hora — incluida una recién abierta en otro
    // aparato con solo la contraseña. admin-data nunca tuvo ese respaldo;
    // se coló al copiar el bloque acá.
    est = todo[sid] ?? {}
  } catch { /* sin marca: se pide todo */ }
  try {
    const { data } = await db.from('users').select('raw_data').eq('id', userId).single()
    tiene2fa = !!(data as any)?.raw_data?.mfaEnabled
  } catch { /* si no se puede saber, no se exige */ }
  const falta: string[] = []
  if (!vigente(est.email)) falta.push('email')
  if (tiene2fa && !vigente(est.app)) falta.push('app')
  return falta
}

// ── El expediente guardado ───────────────────────────────────────────────
type Ficha = {
  documento?: string
  tipoDocumento?: string
  nombre?: string
  // Lo que devuelve TusDatos
  jobid?: string
  reportId?: string
  validado?: boolean
  hallazgo?: boolean
  categoria?: 'alto' | 'medio' | 'bajo' | 'informativo' | 'ninguno' | 'sin_validar'
  // El veredicto de Lincoin. undefined = todavía no hay.
  operable?: boolean
  estado?: string             // procesando | finalizado | error | expirado | en_espera | sin_documento
  detalle?: string
  // Conteo por severidad, del reporte JSON.
  altos?: number
  medios?: number
  bajos?: number
  // Códigos estables de los hallazgos (no el texto, que puede cambiar).
  codigos?: string[]
  // El detalle de los hallazgos que pesan: nivel, código estable, texto y
  // fuente. Sin esto, "riesgo alto" es una etiqueta sin sustento.
  hallazgos?: { nivel: string; codigo: string; texto: string; fuente: string }[]
  fuentesConError?: string[]
  pdfUrl?: string
  enviadoAKumplo?: boolean
  // ── Identidad ──────────────────────────────────────────────────────────
  // Lo que el titular ESCRIBIÓ al inscribir, y lo que dice el documento.
  nombreInscrito?: string
  nombreReal?: string
  nombreCoincide?: boolean
  // El nombre es el mismo pero le faltan partes ("AGROSERVIS" por
  // "Inversiones Agroservis S.A.S"). No bloquea; se muestra para que se vea.
  nombreIncompleto?: boolean
  // Cómo estuvo inscrito antes de corregirse. Se conserva a propósito: el
  // cliente lo corrige y deja de verlo, cumplimiento sigue viendo que hubo
  // un nombre distinto y cuándo cambió.
  nombresAnteriores?: { nombre: string; coincidia?: boolean; desde?: string; hasta: string }[]
  // Cuántas veces se ha vuelto a lanzar, y si la pidió un admin a mano.
  reintentos?: number
  // Consultas que no terminaron: cuántas veces se lanzó y cuándo se reintenta.
  intentos?: number
  proximoIntento?: string
  lanzadoAt?: string
  revisadoAt?: string
  manual?: boolean
  deLincoinRisk?: boolean   // se reusó del padrón; no gastó crédito
  // Estado del documento en la Registraduría. Una cédula cancelada por
  // muerte o por suplantación no es un detalle: es la señal más fuerte de
  // que quien recibe no es quien dice ser.
  documentoVigente?: boolean
  estadoDocumento?: string
  // Lugar y fecha de expedición de la cédula, como vienen en el reporte
  // (Registraduría). El lugar, convertido a municipio DANE, es la ciudad
  // que va al tercero en Siigo cuando el beneficiario no tiene dirección.
  lugarExpedicion?: string
  lugarExpedicionCodigo?: string
  // De dónde salió: 'registraduria' (lugar de expedición), 'RUI', 'Sisbén'
  // o 'RUES' (municipio de la persona según ese registro).
  lugarFuente?: string
  fechaExpedicionDoc?: string
  lugarBuscado?: boolean
  lugarBuscadoV?: number
  // Por qué quedó bloqueado, en una línea. Vacío = no está bloqueado.
  bloqueo?: string
  at?: string
}

// ── Lugar y fecha de expedición, del reporte completo ─────────────────
// El reporte de TusDatos trae la certificación de la Registraduría con el
// lugar y la fecha de expedición de la cédula. No está documentado bajo qué
// clave exacta, así que se busca en todo el JSON una clave que diga
// "lugar … expedición" (y "fecha … expedición"), en cualquier nivel.
//
// Visto en un reporte real: `registraduria_certificado.lugar_exp =
// «PEREIRA - RISARALDA»` y `fecha_exp` al lado. Esa sección va primero; el
// resto del JSON solo si no está (y sin mirar RUNT ni RUAF, que traen
// "fecha_expedicion" de licencias y afiliaciones, que no es esto).
function extraerExpedicion(obj: unknown): { lugar?: string; fecha?: string; fuente?: string; codigo?: string } {
  const out: { lugar?: string; fecha?: string; fuente?: string; codigo?: string } = {}
  const norm = (k: string) => k.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const esLugar = (k: string) => /lugar.{0,6}exp/.test(norm(k))
  const esFecha = (k: string) => /fecha.{0,6}exp/.test(norm(k))
  const toma = (x: unknown) => {
    if (!x || typeof x !== 'object') return
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (typeof v !== 'string' || !v.trim()) continue
      if (!out.lugar && esLugar(k)) out.lugar = v.trim().slice(0, 120)
      else if (!out.fecha && esFecha(k)) out.fecha = v.trim().slice(0, 40)
    }
  }
  const raiz = obj && typeof obj === 'object' ? (obj as Record<string, unknown>) : {}
  const cert = Object.entries(raiz).find(([k]) => /registrad.*cert|cert.*registrad/.test(norm(k)))?.[1]
  toma(cert)
  if (out.lugar) { out.fuente = 'registraduria'; return out }
  const visitar = (x: unknown, prof: number) => {
    if (!x || typeof x !== 'object' || prof > 8 || (out.lugar && out.fecha)) return
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (/^(runt|ruaf|simit|sisben|adres)/.test(norm(k))) continue
      if (typeof v === 'string' && v.trim()) {
        if (!out.lugar && esLugar(k)) out.lugar = v.trim().slice(0, 120)
        else if (!out.fecha && esFecha(k)) out.fecha = v.trim().slice(0, 40)
      } else if (v && typeof v === 'object') visitar(v, prof + 1)
    }
  }
  visitar(raiz, 0)
  if (out.lugar) { out.fuente = 'registraduria'; return out }
  // Sin certificado de la Registraduría: el municipio de la persona según
  // otros registros que TusDatos consulta. Visto en reportes reales:
  //   rui.codigo_municipio = «66001», rui.municipio = «PEREIRA»
  //   sisben.Municipio = «PEREIRA»
  //   rues.municipio = «PEREIRA / RISARALDA»  (comerciante matriculado)
  // El RUI trae código DANE (sin ambigüedad); los otros, el nombre.
  const seccion = (nombre: string) => { const e = Object.entries(raiz).find(([k]) => norm(k) === nombre); return e && e[1] && typeof e[1] === 'object' ? e[1] as Record<string, unknown> : null }
  const texto = (o: Record<string, unknown> | null, re: RegExp) => { if (!o) return ''; const e = Object.entries(o).find(([k, v]) => re.test(norm(k)) && typeof v === 'string' && (v as string).trim()); return e ? String(e[1]).trim().slice(0, 120) : '' }
  const rui = seccion('rui')
  const codRui = texto(rui, /^cod(igo)?_?municipio$/).replace(/\D/g, '')
  if (/^\d{5}$/.test(codRui)) { out.codigo = codRui; out.lugar = texto(rui, /^municipio$/) || codRui; out.fuente = 'RUI'; return out }
  for (const [nombre, etiqueta] of [['sisben', 'Sisbén'], ['rui', 'RUI'], ['rues', 'RUES']] as const) {
    const s = seccion(nombre)
    const muni = texto(s, /^municipio$/)
    if (muni) {
      const dep = texto(s, /^departamento$/)
      out.lugar = dep && !muni.includes('/') ? `${muni} - ${dep}` : muni.replace(/\s*\/\s*/g, ' - ')
      out.fuente = etiqueta
      return out
    }
  }
  return out
}
function conExpedicion(ficha: Ficha, crudo: unknown): Ficha {
  const e = extraerExpedicion(crudo)
  const m = (e.codigo ? municipioPorCodigo(e.codigo) : null) ?? (e.lugar ? municipioPorNombre(e.lugar) : null)
  return {
    ...ficha,
    ...(e.lugar ? { lugarExpedicion: e.lugar } : {}),
    ...(m ? { lugarExpedicionCodigo: m.codigo } : {}),
    ...(e.fuente ? { lugarFuente: e.fuente } : {}),
    ...(e.fecha ? { fechaExpedicionDoc: e.fecha } : {}),
    lugarBuscado: true,
  }
}
// Fichas cerradas antes de guardar el lugar de expedición: se vuelve a
// pedir el reporte (no gasta crédito) y se completa, de a pocas por vuelta.
async function completarLugares(uid: string, raw: any, c: Config, tope = 4): Promise<number> {
  const benef: Record<string, Ficha> = (raw?.tusdatos ?? {}).beneficiarios ?? {}
  let hechos = 0
  for (const [doc, f] of Object.entries(benef)) {
    if (hechos >= tope) break
    // Las que se buscaron con la clave vieja (que no reconocía "lugar_exp")
    // y quedaron sin lugar se vuelven a mirar.
    if (!f || f.estado !== 'finalizado' || !f.reportId || (f.lugarBuscado && (f.lugarExpedicion || f.lugarBuscadoV === 3))) continue
    const det = await detalle(c, String(f.reportId))
    const parche = conExpedicion({ documento: doc } as Ficha, det?.crudo ?? null)
    await guardarBeneficiario(uid, doc, { lugarBuscado: true, lugarBuscadoV: 3, ...(parche.lugarExpedicion ? { lugarExpedicion: parche.lugarExpedicion } : {}), ...(parche.lugarExpedicionCodigo ? { lugarExpedicionCodigo: parche.lugarExpedicionCodigo } : {}), ...(parche.lugarFuente ? { lugarFuente: parche.lugarFuente } : {}), ...(parche.fechaExpedicionDoc ? { fechaExpedicionDoc: parche.fechaExpedicionDoc } : {}) } as Ficha)
    hechos++
  }
  return hechos
}

// ── ¿El nombre inscrito es el del documento? ─────────────────────────────
// Lo que se busca es detectar OTRA PERSONA, no castigar la ortografía. Un
// bloqueo por escribir "SAS" en vez de "S.A.S", o "Jhon" en vez de "John",
// no protege de nada: frena a un cliente legítimo y enseña a ignorar la
// alerta. Por eso la comparación tolera lo que una persona escribe mal de
// verdad y sigue siendo estricta con lo que importa.
//
// Qué se ignora a propósito:
//   · Tildes, puntos y signos — "S.A.S" y "SAS" son la misma cosa.
//   · Las formas jurídicas (SAS, LTDA, SA…) y las palabras de unión, que
//     aparecen o no según quién escriba y no identifican a nadie.
//   · Una letra de diferencia en palabras de cuatro o más — JHON/JOHN,
//     GONZALES/GONZALEZ.

// Formas jurídicas y palabras de relleno. No identifican a nadie: dos
// empresas distintas pueden ser ambas "SAS".
const RELLENO = new Set([
  'SAS', 'SA', 'SAC', 'LTDA', 'LTD', 'SCA', 'EU', 'BIC', 'ESAL', 'CIA', 'INC', 'CORP',
  'DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'EN', 'SUCESION', 'SUC',
])

function normalizar(s: string): string[] {
  return String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    // Los puntos se BORRAN, no se convierten en espacio: así "S.A.S" queda
    // "SAS" y no tres letras sueltas que el filtro de longitud descartaba —
    // por eso "panorama sas" no coincidía con "Panorama S.A.S".
    .replace(/[.'`´]/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(x => x.length > 1 && !RELLENO.has(x))
}

// Distancia de edición, cortada en 2: más allá no hace falta saber cuánto.
// Cuenta el INTERCAMBIO de dos letras seguidas como UN error, no como dos.
// Es el error de tecleo más común —JHON por JOHN, ORITZ por ORTIZ— y sin
// esto quedaba a distancia 2 y bloqueaba a alguien por escribir rápido.
function distancia(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2
  const m = a.length, n = b.length
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + costo)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      }
    }
    if (Math.min(...d[i]) > 1) return 2
  }
  return d[m][n]
}

// Una parte del nombre "está" si aparece igual, o con una letra de
// diferencia cuando es larga. En palabras cortas no se tolera: con tres
// letras, un error de uno ya es otra palabra.
const estaEn = (t: string, lista: string[]) =>
  lista.includes(t) || (t.length >= 4 && lista.some(x => distancia(t, x) <= 1))

function nombreCoincide(inscrito: string, real: string): boolean | undefined {
  const a = normalizar(inscrito)
  const b = normalizar(real)
  // Sin uno de los dos no hay nada que comparar, y no se inventa un veredicto.
  if (!a.length || !b.length) return undefined
  const sobran = a.filter(t => !estaEn(t, b))
  const comunes = a.filter(t => estaEn(t, b))
  // Lo que delata a OTRA PERSONA es una parte que SOBRA: un apellido que el
  // documento no tiene. Un nombre al que le FALTAN partes —"AGROSERVIS" por
  // "Inversiones Agroservis S.A.S", "JUAN PEREZ" por "JUAN CARLOS PEREZ
  // GOMEZ"— es el mismo nombre escrito corto, y bloquearlo frenaba a
  // clientes legítimos. Antes se exigían dos partes en común y una empresa
  // inscrita con su nombre comercial quedaba bloqueada por eso.
  return sobran.length === 0 && comunes.length >= 1
}

// El nombre coincide pero le faltan partes. Es información, no un bloqueo:
// se muestra el nombre completo del documento al lado del inscrito.
function nombreIncompleto(inscrito: string, real: string): boolean {
  const a = normalizar(inscrito)
  const b = normalizar(real)
  if (!a.length || !b.length) return false
  return b.some(t => !estaEn(t, a))
}

// Clave para saber si el nombre inscrito CAMBIÓ: misma normalización que la
// comparación, así "Agroservis S.A.S" y "AGROSERVIS SAS" son el mismo.
const claveNombre = (s: string) => normalizar(s).join(' ')

// Vuelve a juzgar la identidad de una ficha ya cerrada contra un nombre
// inscrito (el de siempre, o uno nuevo). No gasta crédito: el nombre real ya
// se pagó. Si el inscrito cambió, el anterior pasa al historial.
function rejuzgarNombre(f: Ficha, inscritoNuevo: string, c: Config): Ficha {
  const real = String(f.nombreReal ?? f.nombre ?? '')
  const anterior = String(f.nombreInscrito ?? '')
  const cambio = claveNombre(anterior) !== claveNombre(inscritoNuevo)
  const coincide = nombreCoincide(inscritoNuevo, real)
  const incompleto = coincide === true && nombreIncompleto(inscritoNuevo, real)
  const motivo =
    coincide === false ? `El nombre inscrito no corresponde a ese documento. Según la Registraduría es ${real}.`
      : f.documentoVigente === false ? `El documento no está vigente: ${f.estadoDocumento ?? ''}.`
        : f.categoria === 'alto' ? 'Hallazgos de riesgo alto.'
          : f.categoria === 'medio' && !c.soloBloquearAlto ? 'Hallazgos de riesgo medio, en revisión de cumplimiento.'
            : ''
  const historial = Array.isArray(f.nombresAnteriores) ? [...f.nombresAnteriores] : []
  if (cambio && anterior) {
    historial.push({ nombre: anterior, coincidia: f.nombreCoincide, desde: f.at, hasta: new Date().toISOString() })
  }
  return {
    ...f,
    nombreInscrito: inscritoNuevo || f.nombreInscrito,
    nombreCoincide: coincide, nombreIncompleto: incompleto || undefined,
    nombresAnteriores: historial.length ? historial.slice(-10) : f.nombresAnteriores,
    bloqueo: motivo || undefined,
    operable: (coincide === false || f.documentoVigente === false) ? false : operableDe(f.categoria, c),
  }
}

// ── Sanear los veredictos de nombre de una cuenta ─────────────────────────
// Dos cosas, ninguna gasta crédito porque el nombre real ya se pagó:
//
// 1. EL NOMBRE INSCRITO CAMBIÓ. La ficha vive por documento, así que borrar
//    al beneficiario y volverlo a inscribir con el nombre corregido caía en
//    la misma ficha, con el nombre viejo y el bloqueo viejo: el cliente
//    corregía y la pantalla seguía diciendo lo de antes, como si no hubiera
//    borrado nada. Se detecta que el nombre de la lista ya no es el de la
//    ficha y se vuelve a juzgar. El anterior no se pierde: pasa al
//    historial, para cumplimiento.
//
// 2. LA REGLA CAMBIÓ. Un veredicto de "no coincide" tomado con una regla
//    más estricta se vuelve a tomar con la de hoy. Si ahora coincide, se
//    libera solo.
//
// Devuelve los contactos que hay que RELANZAR: fichas viejas sin nombre real,
// contra las que no hay nada que juzgar.
async function sanearNombres(uid: string, raw: any, c: Config): Promise<{ rejuzgados: number; relanzar: any[] }> {
  const contactos: any[] = Array.isArray(raw?.mouvContacts) ? raw.mouvContacts : []
  const hechos: Record<string, any> = (raw?.tusdatos ?? {}).beneficiarios ?? {}
  const vistos = new Set<string>()
  const relanzar: any[] = []
  let rejuzgados = 0
  for (const x of contactos) {
    const doc = String(x?.docNumber ?? '').replace(/\D/g, '')
    const f = hechos[doc]
    const nombre = String(x?.name ?? '').trim()
    if (!doc || !f || !nombre || vistos.has(doc)) continue
    vistos.add(doc)
    if (String(f.estado ?? '') !== 'finalizado') continue
    const cambioNombre = claveNombre(String(f.nombreInscrito ?? '')) !== claveNombre(nombre)
    if (!cambioNombre && f.nombreCoincide !== false) continue
    const real = String(f.nombreReal ?? f.nombre ?? '')
    if (!real) {
      if (cambioNombre) relanzar.push(x)
      continue
    }
    const nueva = rejuzgarNombre(f as Ficha, nombre, c)
    const cambioVeredicto = nueva.nombreCoincide !== f.nombreCoincide || !!nueva.nombreIncompleto !== !!f.nombreIncompleto
    if (!cambioNombre && !cambioVeredicto) continue
    await guardarBeneficiario(uid, doc, nueva)
    rejuzgados += 1
    await auditar(cambioNombre ? 'tusdatos.nombre_corregido' : 'tusdatos.nombre_rejuzgado', {
      userId: uid, documento: doc, antes: f.nombreInscrito ?? null, ahora: nombre,
      coincidia: f.nombreCoincide ?? null, coincide: nueva.nombreCoincide ?? null,
    })
  }
  return { rejuzgados, relanzar }
}

// Códigos de la Registraduría que significan que la cédula NO está vigente.
// 21 muerte · 22 doble cedulación · 23 suplantación · 24 menor de edad ·
// 25/28 extranjería · 26 mala elaboración · 27 reasignación · 51-56 canceladas.
const ESTADO_DOC: Record<string, string> = {
  '0': 'Vigente', '1': 'Vigente',
  '12': 'Vigente con pérdida o suspensión de derechos políticos',
  '14': 'Vigente con interdicción judicial',
  '21': 'Cancelada por muerte', '22': 'Cancelada por doble cedulación',
  '23': 'Cancelada por suplantación', '24': 'Cancelada por menor de edad',
  '25': 'Cancelada por extranjería', '26': 'Cancelada por mala elaboración',
  '27': 'Cancelada por reasignación o cambio de sexo',
  '28': 'Cancelada por extranjería sin carta de naturaleza',
  '88': 'Pendiente — solicitud en reproceso', '99': 'Pendiente — en proceso de expedición',
}

// Validación exprés de la cédula. Es inmediata (no como la de antecedentes,
// que tarda un minuto) y dice si el documento está vigente. Lo que NO
// devuelve es el nombre real —a propósito, para no exponer datos del
// ciudadano—; ese sale de la consulta de antecedentes.
async function validarCedula(c: Config, documento: string) {
  const r = await llamarTD(c, '/api/v1/identity/validations', 'POST', {
    country: 'CO',
    document_data: { document_number: /^\d+$/.test(documento) ? Number(documento) : documento },
  })
  if (!r.ok || !r.body) return null
  const code = String(r.body?.data?.status_code ?? '')
  return {
    vigente: r.body?.document_status === true,
    estado: String(r.body?.data?.status ?? ESTADO_DOC[code] ?? '') || (code ? `Código ${code}` : ''),
    codigo: code,
  }
}

async function leerRaw(userId: string): Promise<any> {
  const { data } = await db.from('users').select('raw_data').eq('id', userId).single()
  return (data as any)?.raw_data ?? {}
}

async function guardarTitular(userId: string, parche: Ficha): Promise<Ficha> {
  if (!userId) return parche   // consulta del monitoreo: no es de nadie
  // Solo la ficha del titular, sin tocar el resto de raw_data (ni sus
  // beneficiarios): guardar el blob entero borraba lo escrito en el medio.
  const prev = ((await leerRaw(userId))?.tusdatos ?? {}) as any
  const { beneficiarios: _b, ...sinBenef } = (parche ?? {}) as any
  const cambio = { ...sinBenef, at: new Date().toISOString() }
  await setRawPath(db, userId, ['tusdatos'], cambio, true)
  return { ...prev, ...cambio } as Ficha
}

// ¿La ficha tiene una APROBACIÓN MANUAL que sigue valiendo? Cumplimiento
// puede aprobar a alguien que el sistema marcó (un falso positivo de la
// fuente). La aprobación vale contra el veredicto que se tuvo a la vista: si
// una consulta nueva cambia la categoría o la identidad, deja de valer y el
// caso vuelve a la bandeja. La regla está en _shared/aprobacion-aml.ts.

async function guardarBeneficiario(userId: string, documento: string, ficha: Ficha) {
  // El monitoreo cierra consultas SIN cuenta: el resultado va al padrón y de
  // ahí baja a todas. Sin esta guarda se haría un update contra un id vacío.
  if (!userId) return
  // Solo ESTE beneficiario, en su ruta, bajo bloqueo de fila.
  await setRawPath(db, userId, ['tusdatos', 'beneficiarios', documento], ficha as any, true)
}

// ═════════════════════════════════════════════════════════════════════════
// LINCOIN RISK — el padrón central de consultas
// ═════════════════════════════════════════════════════════════════════════
//
// Cada consulta cuesta 1.400 COP. El veredicto vivía dentro de raw_data de
// quien lo pidió, así que dos empresas que inscriben a la misma persona
// pagaban dos veces por el mismo dato.
//
// El padrón guarda UNA fila por documento, compartida. Antes de gastar un
// crédito se mira acá.
//
// Se guardan los ANTECEDENTES —que son de la persona y no cambian según quién
// pregunte— y el nombre REAL del documento. NO se guarda si el nombre que
// escribió el cliente coincide: eso es de cada inscripción y se sigue
// calculando por beneficiario, contra el nombre real de acá.
//
// La vigencia es lo que hace esto defendible: un dato de hace un año no sirve
// para decidir hoy. Pasado el plazo se vuelve a consultar y se paga.

const RISK_TIPO = (t?: string) => String(t ?? 'CC').toUpperCase().trim() || 'CC'
// La llave del padrón. Un NIT llega con sus 10 dígitos (la app lo pide con
// el de verificación) y se guarda por los 9 base: así "901847876" y
// "9018478766" son el mismo documento y no se paga dos veces.
const RISK_DOC = (d?: string, t?: string) => nitSinDv(RISK_TIPO(t), String(d ?? '').replace(/\D/g, ''))

// ── NIT: el dígito de verificación ──────────────────────────────────────
// Módulo 11 de la DIAN. La app pide el NIT COMPLETO (10 dígitos), pero
// TusDatos y el padrón lo quieren SIN el DV. Solo se quita el último dígito
// si de verdad es el DV de los otros nueve: un NIT de 10 que no cuadra se
// manda tal cual, y que el proveedor diga que no lo valida.
const PESOS_NIT = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71]
function dvNit(base: string): number | null {
  const d = String(base ?? '').replace(/\D/g, '')
  if (!d.length || d.length > 15) return null
  let suma = 0
  for (let i = 0; i < d.length; i++) suma += Number(d[d.length - 1 - i]) * PESOS_NIT[i]
  const r = suma % 11
  return r > 1 ? 11 - r : r
}
function nitSinDv(tipo: string, doc: string): string {
  if (tipo !== 'NIT') return doc
  const d = String(doc ?? '').replace(/\D/g, '')
  if (d.length !== 10) return d
  return dvNit(d.slice(0, 9)) === Number(d[9]) ? d.slice(0, 9) : d
}

// Lo que el padrón tiene sobre un documento, si sigue vigente.
async function riskBuscar(tipoDoc: string, documento: string, diasVigencia: number): Promise<any | null> {
  const doc = RISK_DOC(documento, tipoDoc)
  if (!doc) return null
  try {
    const { data } = await db.from('risk_registry')
      .select('*').eq('doc_type', RISK_TIPO(tipoDoc)).eq('doc_number', doc).maybeSingle()
    if (!data) return null
    // Solo sirve un veredicto TERMINADO: una consulta a medias no ahorra nada,
    // hay que esperarla o relanzarla igual.
    if (String((data as any).estado ?? '') !== 'finalizado') return null
    const at = new Date(String((data as any).actualizado_at ?? (data as any).consultado_at ?? 0)).getTime()
    if (!Number.isFinite(at)) return null
    if (Date.now() - at > diasVigencia * 86400_000) return null
    return data
  } catch { return null }   // sin padrón, se consulta como siempre
}

// Guardar lo que costó un crédito, para que no haya que volver a pagarlo.
async function riskGuardar(tipoDoc: string, documento: string, f: Ficha, empresaId: string, fuente = 'tusdatos') {
  const doc = RISK_DOC(documento, tipoDoc)
  if (!doc || f.estado !== 'finalizado') return
  try {
    const { data: previo } = await db.from('risk_registry')
      .select('veces_consultado, veces_reutilizado, empresas')
      .eq('doc_type', RISK_TIPO(tipoDoc)).eq('doc_number', doc).maybeSingle()
    const empresas: string[] = Array.isArray((previo as any)?.empresas) ? (previo as any).empresas : []
    if (empresaId && !empresas.includes(empresaId)) empresas.push(empresaId)
    await db.from('risk_registry').upsert({
      doc_type: RISK_TIPO(tipoDoc), doc_number: doc,
      nombre_real: f.nombre ?? f.nombreReal ?? null,
      documento_vigente: f.documentoVigente ?? null,
      estado_documento: f.estadoDocumento ?? null,
      categoria: f.categoria ?? null,
      operable: f.operable ?? null,
      estado: f.estado ?? null,
      altos: f.altos ?? 0, medios: f.medios ?? 0, bajos: f.bajos ?? 0,
      hallazgos: f.hallazgos ?? [], codigos: f.codigos ?? [],
      fuentes_con_error: f.fuentesConError ?? [],
      report_id: f.reportId ?? null, job_id: f.jobid ?? null,
      consultado_at: new Date().toISOString(),
      actualizado_at: new Date().toISOString(),
      fuente,
      veces_consultado: Number((previo as any)?.veces_consultado ?? 0) + 1,
      veces_reutilizado: Number((previo as any)?.veces_reutilizado ?? 0),
      empresas: empresas.slice(0, 200),
    }, { onConflict: 'doc_type,doc_number' })
  } catch { /* que el padrón falle no puede tumbar la consulta */ }
}

// Anotar que una empresa se AHORRÓ la consulta. Sirve para dos cosas: medir
// cuánto se ahorra de verdad, y saber quién usó cada ficha — un reporte a la
// UIAF tiene que poder nombrar al reportante aunque el dato se haya reusado.
async function riskAnotarUso(tipoDoc: string, documento: string, empresaId: string) {
  const doc = RISK_DOC(documento, tipoDoc)
  if (!doc) return
  try {
    const { data: previo } = await db.from('risk_registry')
      .select('veces_reutilizado, empresas')
      .eq('doc_type', RISK_TIPO(tipoDoc)).eq('doc_number', doc).maybeSingle()
    if (!previo) return
    const empresas: string[] = Array.isArray((previo as any).empresas) ? (previo as any).empresas : []
    if (empresaId && !empresas.includes(empresaId)) empresas.push(empresaId)
    await db.from('risk_registry')
      .update({ veces_reutilizado: Number((previo as any).veces_reutilizado ?? 0) + 1, empresas: empresas.slice(0, 200) })
      .eq('doc_type', RISK_TIPO(tipoDoc)).eq('doc_number', doc)
  } catch { /* contar no es crítico */ }
}

// Una alerta de monitoreo cambia el padrón Y baja a todas las cuentas que
// tengan a esa persona inscrita. Antes cada cuenta se enteraba por su lado, o
// no se enteraba: el veredicto viejo se quedaba ahí diciendo que estaba limpia.
async function riskPropagar(tipoDoc: string, documento: string, cambios: Partial<Ficha>): Promise<number> {
  const doc = RISK_DOC(documento, tipoDoc)
  if (!doc) return 0
  let tocadas = 0
  try {
    await db.from('risk_registry').update({
      categoria: cambios.categoria ?? null,
      operable: cambios.operable ?? null,
      altos: cambios.altos ?? 0, medios: cambios.medios ?? 0, bajos: cambios.bajos ?? 0,
      hallazgos: cambios.hallazgos ?? [],
      report_id: cambios.reportId ?? null,
      actualizado_at: new Date().toISOString(),
      fuente: 'monitoreo',
    }).eq('doc_type', RISK_TIPO(tipoDoc)).eq('doc_number', doc)

    // A todas las cuentas que lo tengan inscrito: se le pregunta a la base
    // quién tiene ESE documento en sus beneficiarios (contención), en vez de
    // leer las primeras 1.000 cuentas y buscarlo ahí — con más cuentas, las
    // demás se quedaban con el veredicto viejo.
    const { filas } = await leerPorPaginas(() => db.from('users')
      .select('id').contains('raw_data', { tusdatos: { beneficiarios: { [doc]: {} } } }))
    for (const u of filas) {
      // Solo la ficha de ese documento: la lectura de arriba puede tener
      // minutos (son muchas cuentas) y guardar el blob pisaba lo nuevo.
      await setRawPath(db, u.id, ['tusdatos', 'beneficiarios', doc], { ...cambios, fuente: 'monitoreo', at: new Date().toISOString() }, true)
      tocadas++
    }
  } catch { /* se registra abajo en auditoría */ }
  return tocadas
}

// ── Traducir el resultado de TusDatos a nuestra categoría ────────────────
// 'hallazgos' ya viene calculado por TusDatos según la categorización que la
// empresa configuró en su panel. Se usa esa y no una propia: dos criterios
// para lo mismo terminan separándose y nadie sabe cuál manda.
function categoriaDe(res: any): Ficha['categoria'] {
  const h = String(res?.hallazgos ?? '').trim().toLowerCase()
  if (h.startsWith('alto')) return 'alto'
  if (h.startsWith('medio')) return 'medio'
  if (h.startsWith('bajo')) return 'bajo'
  if (h.startsWith('info')) return 'informativo'
  // Sin hallazgos: TusDatos manda cadena vacía o 'ninguno'. Que no haya nada
  // que reportar ES un resultado, y favorable.
  if (res?.hallazgo === false) return 'ninguno'
  return undefined
}

// El veredicto. Solo se niega con una categoría explícita — nunca por falta
// de información.
function operableDe(cat: Ficha['categoria'], c: Config): boolean | undefined {
  if (cat === 'alto') return false
  if (cat === 'medio') return c.soloBloquearAlto ? true : false
  if (cat === 'bajo' || cat === 'ninguno' || cat === 'informativo') return true
  return undefined
}

// ── Lanzar la consulta ───────────────────────────────────────────────────
// Cada lanzamiento en producción GASTA UN CRÉDITO, así que no se relanza un
// documento consultado hace poco: TusDatos ya devuelve lo previo sin cobrar
// cuando force es false, pero ni siquiera vale la pena preguntar.
async function lanzar(c: Config, d: { documento: string; tipoDocumento: string; nombre?: string; fechaExpedicion?: string; referencia: string; force?: boolean }) {
  const tipo = (d.tipoDocumento || 'CC').toUpperCase()
  // Un NIT va sin dígito de verificación: así lo pide TusDatos.
  const docProveedor = nitSinDv(tipo, d.documento)
  const cuerpo: Record<string, unknown> = {
    doc: /^\d+$/.test(docProveedor) ? Number(docProveedor) : docProveedor,
    typedoc: tipo,
    // `force` solo en el monitoreo: sin él TusDatos devuelve lo que ya tenía
    // guardado, que es justo lo que NO sirve cuando el aviso es que algo
    // cambió. En el resto de los casos va en false, que no cobra.
    force: d.force === true,
    webhook_reference: d.referencia.slice(0, 250),
  }
  // El nombre es obligatorio para pasaporte e internacional, y para NOMBRE el
  // documento ES el nombre.
  if (d.nombre && (tipo === 'PP' || tipo === 'INT' || tipo === 'NOMBRE')) cuerpo.name = d.nombre
  // La fecha de expedición es obligatoria en CE y PPT; en CC habilita fuentes
  // adicionales y permite validar que coincida con el documento.
  if (d.fechaExpedicion) cuerpo.fechaE = d.fechaExpedicion
  return await llamarTD(c, '/api/launch', 'POST', cuerpo)
}

// ── Recoger el resultado ─────────────────────────────────────────────────
// 200 = finalizado · 207 = procesando · 404 = el job expiró (2 h) · 500 = falló.
async function recoger(c: Config, jobid: string): Promise<{ estado: string; res: any; status: number }> {
  const r = await llamarTD(c, `/api/results/${encodeURIComponent(jobid)}`, 'GET')
  if (r.status === 207) return { estado: 'procesando', res: r.body, status: 207 }
  if (r.status === 404) return { estado: 'expirado', res: r.body, status: 404 }
  if (!r.ok) return { estado: 'error', res: r.body ?? { detalle: r.texto }, status: r.status }
  return { estado: String(r.body?.estado ?? 'finalizado'), res: r.body, status: r.status }
}

// El reporte JSON trae el detalle por severidad y los CÓDIGOS de cada
// hallazgo. Se guardan los códigos y no el texto: TusDatos avisa que el texto
// puede cambiar sin aviso y el código es estable.
async function detalle(c: Config, reportId: string) {
  const r = await llamarTD(c, `/api/report_json/${encodeURIComponent(reportId)}`, 'GET')
  if (!r.ok || !r.body) return null
  const d = r.body?.dict_hallazgos ?? {}
  const codigos = (arr: any): string[] => Array.isArray(arr) ? arr.map((x: any) => String(x?.codigo ?? '')).filter(Boolean) : []

  // El QUÉ, no solo el cuánto. "Riesgo alto" sin el motivo no deja decidir
  // nada: quien revisa el caso necesita leer el hallazgo. Se guarda el
  // CÓDIGO —que TusDatos garantiza estable— junto al texto, porque el texto
  // puede cambiar sin aviso y entonces el código es lo único que permite
  // reconocer el mismo hallazgo más adelante.
  const lista = (arr: any, nivel: string) => (Array.isArray(arr) ? arr : []).map((x: any) => ({
    nivel,
    codigo: String(x?.codigo ?? ''),
    texto: String(x?.hallazgo ?? x?.descripcion ?? '').slice(0, 200),
    fuente: String(x?.fuente ?? x?.codigo_fuente ?? '').slice(0, 60),
  })).filter(x => x.texto || x.codigo)

  // Solo altos y medios: son los que justifican un bloqueo o una revisión.
  // Guardar los bajos de ochenta beneficiarios engorda la fila sin que nadie
  // los lea; el conteo de bajos sí queda.
  //
  // Los ALTOS van completos, sin tope: son la razón del bloqueo y esconder
  // uno es esconder justo lo que hay que leer. Los medios se recortan —con
  // treinta "registra como demandado en proceso penal 007" el detalle deja de
  // informar y empieza a estorbar; el listado entero está en el reporte.
  const altos = lista(d.altos, 'alto')
  const medios = lista(d.medios, 'medio')
  const hallazgos = [...altos.slice(0, 25), ...medios.slice(0, Math.max(0, 30 - Math.min(altos.length, 25)))]

  return {
    altos: Array.isArray(d.altos) ? d.altos.length : 0,
    medios: Array.isArray(d.medios) ? d.medios.length : 0,
    bajos: Array.isArray(d.bajos) ? d.bajos.length : 0,
    codigos: [...codigos(d.altos), ...codigos(d.medios), ...codigos(d.bajos)].slice(0, 60),
    hallazgos,
    fuentesConError: Array.isArray(r.body?.errores) ? r.body.errores.map((x: any) => String(x)).slice(0, 30) : [],
    crudo: r.body,
  }
}

// ── Enviarle a Kumplo el resultado y el PDF ──────────────────────────────
// Al revés de como estaba: la consulta la hacemos nosotros y el expediente de
// Kumplo se alimenta de ella. El PDF va por URL y no incrustado — TusDatos lo
// sirve autenticado y mandar megas en base64 por esta función es pedir un
// tiempo de espera agotado.
async function enviarAKumplo(c: Config, ficha: Ficha, empresaId: string, crudo: unknown) {
  // Kumplo se retiró de Lincoin el 2026-10-30: ya no se le envía nada.
  if (true) return { ok: false, motivo: 'Kumplo fue retirado de Lincoin.' }
  if (!c.enviarAKumplo || !KUMPLO_KEY || !c.kumploBaseUrl || !c.kumploRutaResultado) return { ok: false, motivo: 'envío a Kumplo apagado o sin configurar' }
  const url = `${c.kumploBaseUrl.replace(/\/+$/, '')}${c.kumploRutaResultado.startsWith('/') ? '' : '/'}${c.kumploRutaResultado}`
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KUMPLO_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        empresa: empresaId,
        fuente: 'tusdatos',
        documento: ficha.documento,
        tipoDocumento: ficha.tipoDocumento,
        nombre: ficha.nombre,
        categoria: ficha.categoria,
        operable: ficha.operable,
        validado: ficha.validado,
        hallazgos: { altos: ficha.altos ?? 0, medios: ficha.medios ?? 0, bajos: ficha.bajos ?? 0, codigos: ficha.codigos ?? [] },
        reportId: ficha.reportId,
        pdfUrl: ficha.pdfUrl,
        consultadoEn: ficha.at,
        detalle: crudo,
      }),
    })
    const t = await r.text()
    return { ok: r.ok, status: r.status, respuesta: t.slice(0, 400) }
  } catch (e) {
    return { ok: false, status: 0, respuesta: String((e as Error)?.message ?? e) }
  }
}

// ── Cerrar una consulta: recoger, traducir, guardar, avisar a Kumplo ─────
async function cerrar(c: Config, userId: string, jobid: string, doc: string, esBeneficiario: boolean): Promise<Ficha> {
  const { estado, res } = await recoger(c, jobid)

  if (estado === 'procesando') {
    // TusDatos guarda el job 2 horas. Uno que sigue "procesando" pasadas 3
    // horas no va a terminar: se marca expirado y se relanza solo.
    const previa = esBeneficiario ? ((await leerRaw(userId))?.tusdatos?.beneficiarios ?? {})[doc] : (await leerRaw(userId))?.tusdatos
    const lanzadoAt = Date.parse(String(previa?.lanzadoAt ?? previa?.at ?? '')) || 0
    if (lanzadoAt && Date.now() - lanzadoAt > 3 * 3600_000) {
      const intentos = Number(previa?.intentos ?? 0) + 1
      const exp: Ficha = { documento: doc, jobid, estado: 'expirado', detalle: 'Sin respuesta del proveedor en 3 horas', intentos, proximoIntento: proximoIntento(intentos), at: new Date().toISOString() }
      if (esBeneficiario) await guardarBeneficiario(userId, doc, exp); else await guardarTitular(userId, exp)
      return exp
    }
    const parche: Ficha = { documento: doc, jobid, estado: 'procesando', revisadoAt: new Date().toISOString() } as Ficha
    if (esBeneficiario) await guardarBeneficiario(userId, doc, parche); else await guardarTitular(userId, parche)
    return parche
  }
  if (estado !== 'finalizado') {
    // Un job expirado o fallido NO es un veredicto: se anota y se deja sin
    // operable, para que nadie quede bloqueado por un problema técnico.
    const previa = esBeneficiario ? ((await leerRaw(userId))?.tusdatos?.beneficiarios ?? {})[doc] : (await leerRaw(userId))?.tusdatos
    const intentos = Number(previa?.intentos ?? 0) + 1
    const parche: Ficha = { documento: doc, jobid, estado: estado === 'expirado' ? 'expirado' : 'error', detalle: String(res?.estado ?? ''), intentos, proximoIntento: proximoIntento(intentos), at: new Date().toISOString() }
    if (esBeneficiario) await guardarBeneficiario(userId, doc, parche); else await guardarTitular(userId, parche)
    await auditar('tusdatos.consulta_fallida', { userId, documento: doc, jobid, estado })
    return parche
  }

  const reportId = String(res?.id ?? '')
  const validado = res?.validado === true
  let cat = categoriaDe(res)
  // Un documento que la Registraduría no validó no se puede categorizar: no
  // se sabe de quién son los antecedentes. No bloquea, pero se marca.
  if (!validado && !cat) cat = 'sin_validar'

  const det = reportId ? await detalle(c, reportId) : null

  // ── La identidad, antes que los antecedentes ───────────────────────────
  // De nada sirve saber que "Juan Pérez" está limpio si la cédula que
  // escribieron es de otra persona. Se compara lo inscrito contra el nombre
  // que devuelve la Registraduría, y se mira si el documento está vigente.
  const previa = esBeneficiario
    ? ((await leerRaw(userId))?.tusdatos?.beneficiarios ?? {})[doc]
    : (await leerRaw(userId))?.tusdatos
  const inscrito = String(previa?.nombreInscrito ?? previa?.nombre ?? '')
  const real = res?.nombre ? String(res.nombre) : ''
  const coincide = nombreCoincide(inscrito, real)

  const cedula = String(res?.typedoc ?? 'CC').toUpperCase() === 'CC' ? await validarCedula(c, doc) : null

  // Qué bloquea, y por qué. Se escribe el motivo: "bloqueado" sin razón
  // obliga a adivinar, y quien revisa el caso necesita saber qué mirar.
  const motivo =
    coincide === false ? `El nombre inscrito no corresponde al documento. Según la Registraduría es ${real}.`
      : cedula && cedula.vigente === false ? `El documento no está vigente: ${cedula.estado}.`
        : cat === 'alto' ? 'Hallazgos de riesgo alto.'
          : cat === 'medio' && !c.soloBloquearAlto ? 'Hallazgos de riesgo medio, en revisión de cumplimiento.'
            : ''

  const ficha: Ficha = conExpedicion({
    documento: doc,
    tipoDocumento: String(res?.typedoc ?? 'CC'),
    nombre: real || undefined,
    nombreInscrito: inscrito || undefined,
    nombreReal: real || undefined,
    nombreCoincide: coincide,
    nombreIncompleto: (coincide === true && nombreIncompleto(inscrito, real)) || undefined,
    // Si esta ficha ya tenía historial de nombres, se conserva.
    nombresAnteriores: Array.isArray(previa?.nombresAnteriores) ? previa.nombresAnteriores : undefined,
    documentoVigente: cedula ? cedula.vigente : undefined,
    estadoDocumento: cedula?.estado || undefined,
    bloqueo: motivo || undefined,
    jobid, reportId: reportId || undefined,
    validado,
    hallazgo: res?.hallazgo === true,
    categoria: cat,
    // Un nombre que no corresponde, o un documento cancelado, pesan más que
    // la categoría: no se sabe a quién se le está transfiriendo.
    operable: (coincide === false || cedula?.vigente === false) ? false : operableDe(cat, c),
    estado: 'finalizado',
    altos: det?.altos ?? 0,
    medios: det?.medios ?? 0,
    bajos: det?.bajos ?? 0,
    codigos: det?.codigos ?? [],
    hallazgos: det?.hallazgos ?? [],
    fuentesConError: det?.fuentesConError ?? [],
    pdfUrl: reportId ? `${TD_BASE}/api/v2/report_pdf/${reportId}` : undefined,
    at: new Date().toISOString(),
  }, det?.crudo ?? res)

  if (esBeneficiario) await guardarBeneficiario(userId, doc, ficha); else await guardarTitular(userId, ficha)
  // Al padrón: este crédito ya se pagó, que no lo pague nadie más.
  await riskGuardar(ficha.tipoDocumento ?? 'CC', doc, ficha, userId)
  await auditar('tusdatos.consulta', { userId, documento: doc, categoria: cat, operable: ficha.operable, validado, reportId })

  // Y se le manda a Kumplo, que es lo que se invirtió: el expediente de allá
  // se alimenta de nuestra consulta.
  if (c.enviarAKumplo) {
    const raw = await leerRaw(userId)
    const empresaId = String(raw?.kumplo?.empresaId ?? '')
    if (empresaId) {
      const env = await enviarAKumplo(c, ficha, empresaId, det?.crudo ?? res)
      await auditar('tusdatos.enviado_a_kumplo', { userId, documento: doc, ok: env.ok, status: (env as any).status ?? null, respuesta: (env as any).respuesta ?? env.motivo })
      if (env.ok) {
        if (esBeneficiario) await guardarBeneficiario(userId, doc, { enviadoAKumplo: true })
        else await guardarTitular(userId, { enviadoAKumplo: true })
      }
    }
  }
  return ficha
}

// ── Recoger lo que está "procesando" de UNA cuenta ──────────────────────
async function recogerPendientesDe(c: Config, uid: string): Promise<{ cerrados: number; pendientes: number }> {
  const raw = await leerRaw(uid)
  const td = raw?.tusdatos ?? {}
  let cerrados = 0
  if (td.jobid && td.estado === 'procesando') {
    const f = await cerrar(c, uid, td.jobid, String(td.documento ?? ''), false)
    if (f.estado === 'finalizado') cerrados += 1
  }
  const benefs: Record<string, any> = td.beneficiarios ?? {}
  let revisados = 0
  for (const [doc, f] of Object.entries(benefs)) {
    if ((f as any)?.estado !== 'procesando' || !(f as any)?.jobid) continue
    // 7 dic: una ficha de Sarblock en curso guarda en `jobid` el id del check
    // de Sarblock. Esto se lo preguntaba a TusDatos, que respondía «tarea no
    // valida», y la reescribía como 'expirado' (sin proveedor). El envío la
    // veía como de TusDatos, relanzaba Sarblock, y la siguiente vuelta la
    // volvía a pisar: «AML · sin resultado» para siempre. Las de Sarblock las
    // cierra Sarblock (su aviso o su barrido); TusDatos no las toca.
    if ((f as any)?.proveedor === 'sarblock') continue
    const r = await cerrar(c, uid, String((f as any).jobid), doc, true)
    if (r.estado === 'finalizado') cerrados += 1
    revisados += 1
    if (revisados >= 8) break   // el resto en la siguiente vuelta
  }
  const despues = (await leerRaw(uid))?.tusdatos ?? {}
  const pendientes = Object.values(despues.beneficiarios ?? {}).filter((x: any) => x?.estado === 'procesando').length
    + (despues.estado === 'procesando' ? 1 : 0)
  return { cerrados, pendientes }
}

// ── Lanzar lo que falta de UNA cuenta (sin ficha, reintentos, en cola) ──
// soloReintentos: el barrido programado no lanza beneficiarios nuevos que
// nadie ha mirado — eso lo hace la pantalla —, solo retoma lo que ya estaba
// en curso (fallidos, expirados, en cola).
// ¿Sarblock verifica los beneficiarios de esta cuenta? (la misma regla que la
// compuerta de envíos en mouv-proxy, configAntecedentes).
async function sarblockCubre(uid: string): Promise<boolean> {
  try {
    const { data } = await db.from('system_config').select('value').eq('key', 'sarblock_config').maybeSingle()
    const sb = (data as any)?.value ? JSON.parse((data as any).value) : null
    const solo: string[] = Array.isArray(sb?.soloEstosUsuarios) ? sb.soloEstosUsuarios : []
    return !!sb?.activo && (solo.length === 0 || solo.includes(uid))
  } catch { return false }
}

async function lanzarPendientesDe(c: Config, uid: string, limite: number, esAdmin: boolean, soloReintentos = false):
  Promise<{ lanzados: number; rejuzgados: number; pendientes: number; tope: boolean }> {
  // 7 dic: con Sarblock activo para la cuenta, TusDatos ya no lanza nada
  // solo. Abrir «Enviar» (verificar_pendientes) y el barrido seguían
  // consultando TusDatos: buscaban la ficha de un NIT por el número con DV,
  // y la de Sarblock está por los 9 dígitos base (o la del DV archivada),
  // así que la daban por faltante. Cada vuelta gastaba un crédito y dejaba
  // una ficha de TusDatos más reciente que la de Sarblock; el envío la
  // tomaba, pedía reverificar y frenaba con «estamos actualizando la
  // verificación» en cada intento.
  if (await sarblockCubre(uid)) return { lanzados: 0, rejuzgados: 0, pendientes: 0, tope: false }
  const raw = await leerRaw(uid)
  const contactos: any[] = Array.isArray(raw?.mouvContacts) ? raw.mouvContacts : []
  const hechos: Record<string, any> = (raw?.tusdatos ?? {}).beneficiarios ?? {}

  // Primero los que no tienen ficha; después los que hay que reintentar
  // (falló el lanzamiento, expiró, quedaron en cola, o "procesando" sin
  // jobid). Antes estos últimos no se volvían a lanzar nunca.
  const vistos = new Set<string>()
  const faltan = soloReintentos ? [] as any[] : contactos.filter((x: any) => {
    const doc = String(x?.docNumber ?? '').replace(/\D/g, '')
    // 'archivado' = era de un beneficiario que se borró. Si vuelve a estar
    // inscrito necesita consulta nueva: antes contaba como "ya hecho" y se
    // quedaba "consultando" para siempre.
    const hecho = hechos[doc] && String(hechos[doc]?.estado ?? '') !== 'archivado'
    if (!doc || hecho || vistos.has(doc)) return false
    vistos.add(doc)
    return true
  })
  for (const x of contactos) {
    const doc = String(x?.docNumber ?? '').replace(/\D/g, '')
    if (!doc || vistos.has(doc) || !hechos[doc] || !debeReintentar(hechos[doc])) continue
    vistos.add(doc)
    faltan.push(x)
  }

  let rejuzgados = 0
  if (!soloReintentos) {
    const s = await sanearNombres(uid, raw, c)
    rejuzgados = s.rejuzgados
    for (const x of s.relanzar) faltan.push(x)
  }

  // CADA LANZAMIENTO GASTA UN CRÉDITO del plan. El lote va chico a
  // propósito: si algo está mal configurado, se pierden cuatro consultas,
  // no sesenta.
  const LOTE = Math.min(Math.max(limite, 1), 8)
  let lanzados = 0
  let topado = false
  for (const x of faltan.slice(0, LOTE)) {
    if (!esAdmin && await topeDiarioAgotado(uid, c)) { topado = true; break }
    const r = await consultar(c, uid, {
      documento: String(x?.docNumber ?? ''),
      tipoDocumento: String(x?.docType ?? 'CC'),
      nombre: String(x?.name ?? ''),
    }, true)
    if (r.ok) lanzados += 1
  }
  // Con el tope del día alcanzado, lo que falta queda EN COLA (no
  // "consultando"): se ve que espera y se lanza solo cuando haya cupo.
  if (topado) {
    for (const x of faltan.slice(lanzados)) {
      const doc = String(x?.docNumber ?? '').replace(/\D/g, '')
      if (!doc) continue
      const prev = hechos[doc]
      if (prev && String(prev.estado ?? '') !== 'en_espera' && !debeReintentar(prev)) continue
      await guardarBeneficiario(uid, doc, {
        documento: doc, tipoDocumento: String(x?.docType ?? 'CC').toUpperCase(), nombreInscrito: String(x?.name ?? '') || undefined,
        estado: 'en_espera', detalle: 'Tope diario de verificaciones', intentos: Number(prev?.intentos ?? 0),
        proximoIntento: new Date(Date.now() + 60 * 60_000).toISOString(), at: new Date().toISOString(),
      } as Ficha)
    }
  }
  return { lanzados, rejuzgados, pendientes: Math.max(0, faltan.length - lanzados), tope: topado }
}

// Lanza y, si alcanza, recoge. Si no, queda 'procesando' y lo recoge el
// webhook o la siguiente vuelta.
async function consultar(
  c: Config, userId: string, d: { documento: string; tipoDocumento: string; nombre?: string; fechaExpedicion?: string },
  esBeneficiario: boolean,
): Promise<{ ok: boolean; ficha?: Ficha; error?: string; message?: string }> {
  const doc = String(d.documento ?? '').replace(/[.,\s]/g, '').trim()
  if (!doc) return { ok: false, error: 'sin_documento', message: 'Falta el número de documento.' }

  // Una EMPRESA inscrita con "cédula": como CC, TusDatos no puede validar un
  // NIT y lo marca riesgo alto ("No se pudo determinar la validez del
  // documento"), así que el beneficiario quedaba bloqueado sin motivo real.
  // Si el número tiene forma de NIT de empresa, se consulta como NIT.
  if ((d.tipoDocumento || 'CC').toUpperCase() === 'CC' && esNitEmpresa(doc)) {
    await auditar('tusdatos.tipo_corregido', { userId, documento: doc, de: 'CC', a: 'NIT' })
    d = { ...d, tipoDocumento: 'NIT' }
  }

  // ── LINCOIN RISK primero ────────────────────────────────────────────────
  // Si otra cuenta ya pagó por esta persona y el dato sigue vigente, se reusa.
  // Es el mismo documento: los antecedentes no cambian según quién pregunte.
  //
  // Lo que NO se reusa es la comparación del nombre: esa es de esta
  // inscripción. Se recalcula acá contra el nombre real del padrón, así que
  // si esta cuenta lo escribió mal, se bloquea igual aunque la otra lo
  // hubiera escrito bien.
  if (c.riskActivo !== false) {
    const previo = await riskBuscar(d.tipoDocumento, doc, c.riskDiasVigencia ?? 90)
    if (previo) {
      const nombreReal = (previo as any).nombre_real ?? undefined
      const coincide = d.nombre ? nombreCoincide(String(d.nombre), String(nombreReal ?? '')) : undefined
      const ficha: Ficha = {
        documento: doc, tipoDocumento: RISK_TIPO(d.tipoDocumento),
        nombre: nombreReal, nombreReal, nombreInscrito: d.nombre ? String(d.nombre) : undefined,
        nombreCoincide: coincide,
        nombreIncompleto: (coincide === true && nombreIncompleto(String(d.nombre ?? ''), String(nombreReal ?? ''))) || undefined,
        documentoVigente: (previo as any).documento_vigente ?? undefined,
        estadoDocumento: (previo as any).estado_documento ?? undefined,
        categoria: (previo as any).categoria ?? undefined,
        estado: 'finalizado',
        altos: (previo as any).altos ?? 0, medios: (previo as any).medios ?? 0, bajos: (previo as any).bajos ?? 0,
        hallazgos: (previo as any).hallazgos ?? [], codigos: (previo as any).codigos ?? [],
        reportId: (previo as any).report_id ?? undefined,
        // El veredicto se recalcula con la configuración de HOY y con la
        // identidad de ESTA inscripción — no se copia el `operable` guardado,
        // que se decidió con otra configuración y otro nombre.
        operable: (coincide === false || (previo as any).documento_vigente === false)
          ? false
          : operableDe((previo as any).categoria ?? undefined, c),
        bloqueo: coincide === false
          ? `El nombre inscrito no corresponde al documento. Según la Registraduría es ${nombreReal ?? 'otra persona'}.`
          : ((previo as any).documento_vigente === false
            ? `El documento no está vigente${(previo as any).estado_documento ? `: ${(previo as any).estado_documento}` : ''}.`
            : undefined),
        deLincoinRisk: true,
        at: new Date().toISOString(),
      }
      // UN BLOQUEO SIN EL PORQUÉ NO SE REUSA. Si el padrón guardó "riesgo
      // alto" (o medio) pero no qué se encontró, se trae el detalle del
      // reporte, que ya está pagado. Si ni así aparece, se hace una consulta
      // nueva: antes se copiaba el bloqueo pelado, la pantalla decía "riesgo
      // alto" sin decir por qué, y "Volver a consultar" devolvía lo mismo.
      const bloquea = ficha.categoria === 'alto' || ficha.categoria === 'medio'
      const conPorque = () => Array.isArray(ficha.hallazgos) && ficha.hallazgos.length > 0
      if (bloquea && !conPorque() && ficha.reportId) {
        const det = await detalle(c, String(ficha.reportId)).catch(() => null)
        if (det && det.hallazgos.length) {
          Object.assign(ficha, { hallazgos: det.hallazgos, altos: det.altos, medios: det.medios, bajos: det.bajos, codigos: det.codigos, fuentesConError: det.fuentesConError })
        }
      }
      if (!bloquea || conPorque()) {
        if (esBeneficiario) await guardarBeneficiario(userId, doc, ficha); else await guardarTitular(userId, ficha)
        await riskAnotarUso(d.tipoDocumento, doc, userId)
        await auditar('tusdatos.reutilizado_lincoin_risk', {
          userId, documento: doc, categoria: ficha.categoria ?? null,
          consultadoEl: (previo as any).consultado_at ?? null, ahorroCop: 1400,
        })
        return { ok: true, ficha }
      }
      await auditar('tusdatos.risk_sin_detalle', { userId, documento: doc, categoria: ficha.categoria ?? null })
      // Sigue: consulta nueva, que trae el detalle y actualiza el padrón.
    }
  }

  const r = await lanzar(c, { ...d, documento: doc, referencia: `${userId}:${doc}` })

  // 403 = el titular no autorizó la consulta de su información. No es un
  // fallo nuestro ni un veredicto en contra: es un derecho suyo.
  if (r.status === 403) {
    const ficha: Ficha = { documento: doc, estado: 'sin_autorizacion', detalle: 'El titular no autoriza la consulta de su información.', at: new Date().toISOString() }
    if (esBeneficiario) await guardarBeneficiario(userId, doc, ficha); else await guardarTitular(userId, ficha)
    await auditar('tusdatos.sin_autorizacion', { userId, documento: doc })
    return { ok: true, ficha }
  }
  // Lanzamiento fallido o sin jobid: se GUARDA como "sin resultado" con su
  // próximo intento. Antes no quedaba nada escrito, la pantalla lo mostraba
  // "consultando" para siempre y nadie lo volvía a lanzar.
  const fallo = async (detalle: string) => {
    const previa = esBeneficiario ? ((await leerRaw(userId))?.tusdatos?.beneficiarios ?? {})[doc] : (await leerRaw(userId))?.tusdatos
    const intentos = Number(previa?.intentos ?? 0) + 1
    const ficha: Ficha = {
      documento: doc, tipoDocumento: (d.tipoDocumento || 'CC').toUpperCase(),
      nombreInscrito: d.nombre ? String(d.nombre) : undefined,
      estado: 'error', detalle: detalle.slice(0, 200), intentos, proximoIntento: proximoIntento(intentos), at: new Date().toISOString(),
    } as Ficha
    if (esBeneficiario) await guardarBeneficiario(userId, doc, ficha); else await guardarTitular(userId, ficha)
    return ficha
  }
  if (!r.ok) {
    await auditar('tusdatos.launch_fallido', { userId, documento: doc, status: r.status, detalle: r.texto })
    // El texto crudo del proveedor queda en la auditoría; al cliente le llega
    // un mensaje sin el nombre del aliado.
    await fallo(`La verificación respondió ${r.status}`)
    return { ok: false, error: 'launch_fallido', message: `El servicio de verificación no respondió como esperábamos (${r.status}). Intenta de nuevo en unos minutos.` }
  }

  const jobid = String(r.body?.jobid ?? '')
  // Cuenta para el tope diario de la cuenta (cada lanzamiento gasta crédito).
  await auditar('tusdatos.lanzado', { userId, documento: doc, jobid: jobid || null })
  if (!jobid) {
    await fallo('La verificación no devolvió un identificador')
    return { ok: false, error: 'sin_jobid', message: 'El servicio de verificación no confirmó la consulta. Intenta de nuevo en unos minutos.' }
  }

  const inicial: Ficha = {
    documento: doc, tipoDocumento: (d.tipoDocumento || 'CC').toUpperCase(),
    nombre: r.body?.nombre ? String(r.body.nombre) : d.nombre,
    // Se guarda lo que ESCRIBIÓ el titular, separado de lo que diga el
    // documento. Sin guardarlo, al llegar el resultado ya no hay contra qué
    // comparar: el nombre real habría pisado al inscrito y la validación de
    // identidad se volvería una comparación de algo consigo mismo.
    nombreInscrito: d.nombre ? String(d.nombre) : undefined,
    jobid, validado: r.body?.validado === true, estado: 'procesando', at: new Date().toISOString(), lanzadoAt: new Date().toISOString(),
  } as Ficha
  if (esBeneficiario) await guardarBeneficiario(userId, doc, inicial); else await guardarTitular(userId, inicial)

  return { ok: true, ficha: inicial }
}

// ── Estado del PROVEEDOR (status.tusdatos.co) ────────────────────────────
// Es distinto de nuestro healthcheck: uno dice si NOSOTROS llegamos con
// nuestra credencial; este dice si las fuentes oficiales están arriba. Una
// credencial perfecta y la Registraduría caída dan consultas incompletas, y
// sin esta pantalla eso se ve como "la integración falla".
//
// Se consulta DESDE EL SERVIDOR y se guarda: el navegador no puede por CORS,
// y preguntar en cada carga del panel sería golpearles la página.
const STATUS_KEY = 'tusdatos_status'
const STATUS_TTL_MS = 5 * 60_000

// Las páginas de estado suelen ser Statuspage o Instatus, y cada una expone
// su resumen en una ruta distinta. Se prueban en orden en vez de fijar una:
// si cambian de proveedor, esto sigue funcionando.
const RUTAS_STATUS = [
  'https://status.tusdatos.co/api/v2/summary.json',
  'https://status.tusdatos.co/summary.json',
  'https://status.tusdatos.co/api/v2/status.json',
]

function interpretarStatus(b: any): { global: string; componentes: any[] } | null {
  if (!b || typeof b !== 'object') return null
  // Statuspage: { status: { indicator, description }, components: [...] }
  // Instatus:   { page: {...}, activeIncidents, components: [...] }
  const ind = String(b?.status?.indicator ?? b?.page?.status ?? '').toLowerCase()
  const comps = Array.isArray(b?.components) ? b.components : []
  const norm = (s: string) => {
    const x = String(s ?? '').toLowerCase()
    if (/operational|up|none|operativo/.test(x)) return 'operativo'
    if (/major|critical|outage|down/.test(x)) return 'caido'
    if (/minor|degraded|partial|maintenance/.test(x)) return 'degradado'
    return 'desconocido'
  }
  const componentes = comps.map((c: any) => ({
    nombre: String(c?.name ?? '—'),
    estado: norm(c?.status),
    grupo: c?.group === true,
    padre: c?.group_id ?? null,
    id: String(c?.id ?? ''),
  }))
  let global = norm(ind)
  if (global === 'desconocido' && componentes.length) {
    global = componentes.some((c: any) => c.estado === 'caido') ? 'caido'
      : componentes.some((c: any) => c.estado === 'degradado') ? 'degradado' : 'operativo'
  }
  return { global, componentes }
}

async function leerStatusProveedor(forzar = false) {
  let guardado: any = null
  try {
    const { data } = await db.from('system_config').select('value').eq('key', STATUS_KEY).single()
    if (data?.value) guardado = JSON.parse(data.value)
  } catch { /* primera vez */ }

  const fresco = guardado?.at && (Date.now() - new Date(guardado.at).getTime()) < STATUS_TTL_MS
  if (fresco && !forzar) return { ...guardado, deCache: true }

  for (const url of RUTAS_STATUS) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' } })
      if (!r.ok) continue
      const b = await r.json().catch(() => null)
      const leido = interpretarStatus(b)
      if (!leido) continue
      const nuevo = { ...leido, url, at: new Date().toISOString(), alcanzado: true }
      await db.from('system_config').upsert({ key: STATUS_KEY, value: JSON.stringify(nuevo) }, { onConflict: 'key' })
      return nuevo
    } catch { /* siguiente ruta */ }
  }

  // No se pudo. Se devuelve lo ÚLTIMO QUE SÍ SUPIMOS, marcado como viejo. Un
  // "operativo" inventado sería peor que decir desde cuándo no hay datos.
  if (guardado) return { ...guardado, alcanzado: false, deCache: true }
  return { global: 'desconocido', componentes: [], at: null, alcanzado: false }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  try {
    const url = new URL(req.url)

    // ── Webhook de TusDatos ───────────────────────────────────────────────
    // Nos avisan cuando una consulta individual termina, en vez de tener que
    // preguntar cada pocos segundos. Y el monitoreo continuo —que es lo que
    // de verdad importa a mediano plazo— avisa cuando alguien que salió
    // limpio aparece después en una lista.
    //
    // Se valida el secreto SIEMPRE. Un webhook abierto deja que cualquiera
    // nos escriba un veredicto, que es justo lo contrario del control.
    if (url.pathname.endsWith('/webhook')) {
      const auth = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
      if (!TD_WEBHOOK || !igualSeguro(auth, TD_WEBHOOK)) {
        await auditar('tusdatos.webhook_rechazado', { motivo: 'credencial inválida' })
        return json({ error: 'no autorizado' }, 401)
      }
      const cuerpo = await req.json().catch(() => ({} as any))
      const evento = String(cuerpo?.event_name ?? '')
      await auditar('tusdatos.webhook', { evento, cuerpo: JSON.stringify(cuerpo).slice(0, 900) })

      const c = await leerConfig()

      // La consulta individual terminó. La referencia que mandamos al lanzar
      // —userId:documento— es la que nos dice a quién pertenece.
      if (evento === 'individualCompleted') {
        const ref = String(cuerpo?.webhook_reference ?? '')
        const [uid, doc] = ref.split(':')
        if (uid && doc) {
          const raw = await leerRaw(uid)
          const esBenef = !!raw?.tusdatos?.beneficiarios?.[doc]
          const jobid = String((esBenef ? raw.tusdatos.beneficiarios[doc] : raw?.tusdatos)?.jobid ?? '')
          if (jobid) await cerrar(c, uid, jobid, doc, esBenef)
        }
        return json({ ok: true })
      }

      // Monitoreo continuo: alguien que salió limpio apareció en una lista.
      // ESTA es la única razón para volver a consultar a alguien ya
      // consultado. Sin esto habría dos malos caminos: no volver a mirar
      // nunca —y quedarse con un veredicto viejo— o consultar cada tanto por
      // si acaso, gastando un crédito por persona cada vez.
      //
      // Se relanza para TODA cuenta que tenga a esa persona inscrita: el
      // mismo beneficiario puede estar en varias.
      // El evento se llama 'listAndPepsMonitoring'; se acepta también el
      // nombre corto por si la integración lo manda distinto. Antes solo se
      // comparaba con 'pepsMonitoring', así que la alerta caía en el saco de
      // los ignorados y el veredicto viejo se quedaba diciendo que la persona
      // estaba limpia.
      if (evento === 'listAndPepsMonitoring' || evento === 'pepsMonitoring') {
        const dd = cuerpo?.data?.data ?? {}
        const doc = String(dd?.doc ?? '').replace(/\D/g, '')
        await auditar('tusdatos.monitoreo_alerta', {
          documento: doc, nombre: String(dd?.nombre ?? ''),
          hallazgos: JSON.stringify(dd?.hallazgos ?? []).slice(0, 600),
        })
        // UNA consulta forzada, y de ahí baja a todas las cuentas.
        //
        // Antes esto relanzaba hasta DIEZ consultas, una por cada cuenta que
        // tuviera a la persona inscrita — diez créditos por la misma alerta —
        // y encima ninguna traía datos nuevos, porque se lanzaban sin `force`
        // y TusDatos devolvía el resultado viejo. Se pagaba diez veces por no
        // enterarse.
        //
        // Ahora se paga UNA, con `force`, se guarda en el padrón, y desde el
        // padrón se actualiza a todas las cuentas. Sin tope de diez: si diez
        // empresas le pagan a la misma persona, las diez tienen que enterarse.
        if (doc && c.activo) {
          const tipoDoc = String(dd?.typedoc ?? 'CC')
          const r = await lanzar(c, { documento: doc, tipoDocumento: tipoDoc, referencia: `monitoreo:${doc}`, force: true })
          const jobid = String(r.body?.jobid ?? '')
          let propagadas = 0
          if (r.ok && jobid) {
            // Se espera el resultado: la consulta tarda cerca de un minuto y
            // el webhook puede aguantarlo. Si no vuelve a tiempo, el job queda
            // lanzado y lo recoge la cola de pendientes.
            const nueva = await cerrar(c, '', jobid, doc, true)
            if (nueva.estado === 'finalizado') {
              await riskGuardar(tipoDoc, doc, nueva, '', 'monitoreo')
              propagadas = await riskPropagar(tipoDoc, doc, {
                categoria: nueva.categoria, operable: nueva.operable,
                altos: nueva.altos, medios: nueva.medios, bajos: nueva.bajos,
                hallazgos: nueva.hallazgos, reportId: nueva.reportId,
              })
            }
          }
          await auditar('tusdatos.monitoreo_actualizado', {
            documento: doc, creditos: 1, cuentasActualizadas: propagadas,
            lanzado: r.ok, jobid: jobid || null,
          })
        }
        return json({ ok: true })
      }

      return json({ ok: true, ignorado: evento })
    }

    const body = await req.json().catch(() => ({} as any))
    const accion = String(body.action ?? '')
    const yo = await quienLlama(req)

    // ── Configuración (solo admin) ───────────────────────────────────────
    if (accion === 'config_get') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      return json({ ok: true, config: await leerConfig(), credencial: hayCredencial() ? 'configurada' : 'falta', webhook: TD_WEBHOOK ? 'configurado' : 'falta' })
    }

    if (accion === 'config_set') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const previa = await leerConfig()
      // La dirección base no se toma del panel (ver TD_BASE).
      const { baseUrl: _ignorada, ...pedida } = (body.config ?? {}) as Record<string, unknown>
      void _ignorada
      const c = { ...previa, ...pedida, baseUrl: TD_BASE } as Config
      if (c.activo && (!c.baseUrl || !hayCredencial())) {
        return json({ error: 'Faltan datos para encender: la dirección base y las credenciales en la Bóveda.' }, 400)
      }

      // BAJAR una protección pide confirmar la identidad; subirla no. Cuentan
      // como bajarla: apagar la verificación, dejar de frenar los envíos, o
      // pasar a bloquear solo el riesgo alto — las tres dejan pasar cosas que
      // antes se frenaban. Un panel abierto un minuto en un escritorio ajeno
      // alcanza para apagar el control de lavado de activos.
      const aflojando =
        (previa.activo && c.activo === false) ||
        (previa.bloquear !== false && c.bloquear === false) ||
        (!previa.soloBloquearAlto && c.soloBloquearAlto === true)

      if (aflojando && yo.userId) {
        const falta = await faltaVerificar(req, yo.userId)
        if (falta.length) {
          await auditar('tusdatos.config_bloqueada', { por: yo.userId, falta })
          return json({
            error: 'verificacion_requerida', falta,
            message: falta.includes('email') && falta.includes('app')
              ? 'Para bajar esta protección hay que confirmar el código del correo y el de la app.'
              : falta.includes('app')
                ? 'Para bajar esta protección hay que confirmar el código de la app.'
                : 'Para bajar esta protección hay que confirmar el código que llega al correo.',
          }, 403)
        }
      }

      await guardarConfig(c)
      await auditar('tusdatos.config', {
        activo: c.activo, bloquear: c.bloquear, soloBloquearAlto: c.soloBloquearAlto,
        aflojando, baseUrl: c.baseUrl, por: yo.userId,
      })
      return json({ ok: true, config: c, credencial: hayCredencial() ? 'configurada' : 'falta' })
    }

    // Probar: consulta el plan. Es la llamada más barata que confirma que la
    // credencial pasa y que se llega — no gasta créditos de consulta.
    if (accion === 'probar') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const c = await leerConfig()
      if (!hayCredencial()) return json({ ok: false, motivo: 'Faltan las credenciales de TusDatos en la Bóveda.' })
      const r = await llamarTD(c, '/api/plans?exclude=checks', 'GET')
      if (r.status === 0) return json({ ok: false, status: 0, url: r.url, motivo: `No se pudo contactar a TusDatos. Revisa la dirección base. (${r.texto})` })
      if (r.status === 401 || r.status === 403) return json({ ok: false, status: r.status, url: r.url, motivo: `TusDatos rechazó la credencial (${r.status}). Revisa el usuario y la contraseña, o el token, en la Bóveda.` })
      if (r.ok) {
        const saldo = r.body?.amount
        return json({ ok: true, status: r.status, url: r.url, motivo: `Conexión y credencial correctas.${typeof saldo === 'number' ? ` Consultas disponibles en el plan: ${saldo}.` : ''}`, plan: r.body })
      }
      return json({ ok: false, status: r.status, url: r.url, motivo: `TusDatos respondió ${r.status}: ${r.texto}` })
    }

    // ── Consultar al TITULAR ─────────────────────────────────────────────
    if (accion === 'verificar') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      if (!c.activo) return json({ ok: true, omitido: 'la integración está apagada' })
      if (!enLaPrueba(c, uid)) return json({ ok: true, omitido: 'esta cuenta no está en la prueba' })

      if (!yo.esAdmin && await topeDiarioAgotado(uid, c)) return json({ ok: false, error: 'tope_diario', message: MSG_TOPE })
      const raw = await leerRaw(uid)
      // El cliente consulta SU documento: el que venga en el pedido solo se
      // acepta si es el suyo (antes servía para consultar a cualquiera).
      const propio = String(raw?.documentNumber ?? raw?.cedula ?? '').replace(/\D/g, '')
      const pedido = String(body.documento ?? '').replace(/\D/g, '')
      const doc = yo.esAdmin ? (pedido || propio) : propio
      if (!doc) {
        const { data: u } = await db.from('users').select('document_number, name').eq('id', uid).single()
        const doc2 = String((u as any)?.document_number ?? '').replace(/\D/g, '')
        if (!doc2) return json({ ok: true, estado: await guardarTitular(uid, { estado: 'sin_documento', detalle: 'La cuenta no tiene número de documento.' }) })
        const r = await consultar(c, uid, { documento: doc2, tipoDocumento: String(raw?.documentType ?? 'CC'), nombre: String((u as any)?.name ?? ''), fechaExpedicion: body.fechaExpedicion }, false)
        return json(r.ok ? { ok: true, ficha: r.ficha } : r, r.ok ? 200 : 200)
      }
      const r = await consultar(c, uid, { documento: doc, tipoDocumento: String((yo.esAdmin ? body.tipoDocumento : null) ?? raw?.documentType ?? 'CC'), nombre: body.nombre, fechaExpedicion: body.fechaExpedicion }, false)
      return json(r.ok ? { ok: true, ficha: r.ficha } : r)
    }

    // ── Consultar un BENEFICIARIO ────────────────────────────────────────
    if (accion === 'verificar_beneficiario') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      if (!c.activo) return json({ ok: true, omitido: 'la integración está apagada' })
      if (!enLaPrueba(c, uid)) return json({ ok: true, omitido: 'esta cuenta no está en la prueba' })
      // Solo documentos de SUS beneficiarios inscritos, y con tope diario: si
      // no, esta acción era un buscador de antecedentes de cualquier persona
      // pagado con el plan de Lincoin.
      if (!yo.esAdmin) {
        if (!docEnContactos(await leerRaw(uid), String(body.documento ?? ''))) {
          return json({ ok: false, error: 'no_inscrito', message: 'Ese documento no es de ninguno de tus beneficiarios inscritos.' }, 403)
        }
        if (await topeDiarioAgotado(uid, c)) return json({ ok: false, error: 'tope_diario', message: MSG_TOPE })
      }
      const r = await consultar(c, uid, {
        documento: String(body.documento ?? ''),
        tipoDocumento: String(body.tipoDocumento ?? 'CC'),
        nombre: body.nombre ? String(body.nombre) : undefined,
        fechaExpedicion: body.fechaExpedicion ? String(body.fechaExpedicion) : undefined,
      }, true)
      return json(r.ok ? { ok: true, beneficiario: r.ficha } : r)
    }

    // ── Archivar la consulta de un beneficiario que el cliente borra ─────
    // Caso real: se inscribió con cédula cuando era NIT, la consulta dio
    // riesgo alto por eso, y el beneficiario no se podía borrar. Ahora se
    // puede: la consulta NO se pierde — pasa a beneficiariosArchivados con
    // fecha y quién la archivó (y queda en audit_log) — y en su lugar queda
    // una marca 'archivado' sin veredicto. Así:
    //  - una inscripción nueva arranca limpia (la ficha se guarda fusionando
    //    y arrastraba hallazgos y bloqueos de la consulta vieja);
    //  - mientras no haya consulta nueva no sale plata a ese documento: el
    //    control de envíos exige una consulta 'finalizado';
    //  - si se vuelve a inscribir con el MISMO documento, Lincoin Risk
    //    devuelve el mismo veredicto: borrar no sirve para saltarse un bloqueo.
    if (accion === 'archivar_beneficiario') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const doc = String(body.documento ?? '').replace(/\D/g, '')
      if (!doc) return json({ ok: false, error: 'sin_documento', message: 'Falta el número de documento.' })
      const raw = await leerRaw(uid)
      const ahora = new Date().toISOString()
      const previa = ((raw?.tusdatos ?? {}).beneficiarios ?? {})[doc]
      const previaKumplo = ((raw?.kumplo ?? {}).beneficiarios ?? {})[doc]
      // Se puede archivar aunque la ficha sea de riesgo alto (un beneficiario
      // inscrito con el tipo de documento equivocado tiene que poder
      // corregirse), pero archivar deja borrar el contacto: si la ficha era
      // sensible, sus datos bancarios van copiados al archivo, para que
      // Cumplimiento no los pierda.
      const sensible = !!previa && (previa.categoria === 'alto' || previa.documentoVigente === false || previa.operable === false)
      const contactosDelDoc = sensible
        ? (Array.isArray(raw?.mouvContacts) ? raw.mouvContacts : []).filter((x: any) => {
            const c2 = String(x?.docNumber ?? '').replace(/\D/g, '')
            return !!c2 && (c2 === doc || c2.slice(0, -1) === doc || doc.slice(0, -1) === c2)
          }).slice(0, 5)
        : []
      if (previa && String(previa.estado ?? '') !== 'archivado') {
        const e1 = await setRawPath(db, uid, ['tusdatos', 'beneficiariosArchivados', `${doc}_${Date.now()}`], { ...previa, archivadoAt: ahora, archivadoPor: yo.userId ?? 'admin', motivo: String(body.motivo ?? 'beneficiario eliminado por el cliente').slice(0, 200), ...(contactosDelDoc.length ? { contactosArchivados: contactosDelDoc } : {}) }, false)
        if (e1) return json({ ok: false, error: 'no_archivado', message: 'No se pudo archivar la consulta. Reintenta.' })
        const e2 = await setRawPath(db, uid, ['tusdatos', 'beneficiarios', doc], { estado: 'archivado', archivadoAt: ahora }, false)
        if (e2) return json({ ok: false, error: 'no_archivado', message: 'No se pudo archivar la consulta. Reintenta.' })
      }
      if (previaKumplo && String(previaKumplo.estado ?? '') !== 'archivado') {
        await setRawPath(db, uid, ['kumplo', 'beneficiariosArchivados', `${doc}_${Date.now()}`], { ...previaKumplo, archivadoAt: ahora }, false)
        await setRawPath(db, uid, ['kumplo', 'beneficiarios', doc], { estado: 'archivado', riesgo: 'desconocido', archivadoAt: ahora }, false)
      }
      await auditar('tusdatos.beneficiario_archivado', {
        userId: uid, por: yo.userId ?? 'admin', documento: doc,
        categoria: previa?.categoria ?? null, operable: previa?.operable ?? null,
        motivo: body.motivo ?? null,
      })
      return json({ ok: true })
    }

    // ── Recoger resultados que quedaron procesando ───────────────────────
    // El webhook es el camino principal; esto es el respaldo, por si un envío
    // se pierde. Sin respaldo, una consulta perdida deja a alguien en
    // «verificando» para siempre.
    if (accion === 'recoger_pendientes') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      if (!c.activo) return json({ ok: true, omitido: 'la integración está apagada', pendientes: 0 })
      return json({ ok: true, ...(await recogerPendientesDe(c, uid)) })
    }

    // ── Lanzar las que FALTAN, por lotes ─────────────────────────────────
    if (accion === 'verificar_pendientes') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      if (!c.activo) return json({ ok: true, omitido: 'la integración está apagada', pendientes: 0 })
      if (!enLaPrueba(c, uid)) return json({ ok: true, omitido: 'esta cuenta no está en la prueba', pendientes: 0 })
      const r = await lanzarPendientesDe(c, uid, Number(body.limite ?? 4) || 4, yo.esAdmin)
      return json({ ok: true, ...r, ...(r.tope ? { message: MSG_TOPE } : {}) })
    }

    // ── Barrido programado (cada 5 minutos, lo llama la base) ────────────
    // Antes el resultado solo se recogía con el aviso de TusDatos o mientras
    // alguien tenía abierta la pantalla de Beneficiarios: si el aviso no
    // llegaba y nadie miraba, la consulta quedaba "procesando" para siempre
    // (y sin poder enviarle plata a esa persona). Ahora el servidor recoge y
    // relanza solo, para las cuentas con consultas recientes.
    if (accion === 'barrido') {
      if (!yo.servicio && !(await traeSecretoDeLaBase(req, db))) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      if (!c.activo) return json({ ok: true, omitido: 'la integración está apagada' })
      const desde = new Date(Date.now() - 24 * 3600_000).toISOString()
      const { data: filas } = await db.from('audit_log').select('metadata')
        .in('action', ['tusdatos.lanzado', 'tusdatos.launch_fallido', 'tusdatos.consulta_fallida'])
        .gte('created_at', desde).order('created_at', { ascending: false }).limit(1000)
      const cuentas = [...new Set(((filas ?? []) as any[]).map(f => String(f?.metadata?.userId ?? '')).filter(Boolean))].slice(0, 25)
      const inicio = Date.now()
      let cerrados = 0, lanzados = 0, revisadas = 0
      for (const uid of cuentas) {
        if (Date.now() - inicio > 110_000) break   // margen antes del límite de la función
        try {
          const r = await recogerPendientesDe(c, uid)
          cerrados += r.cerrados
          if (enLaPrueba(c, uid)) lanzados += (await lanzarPendientesDe(c, uid, 4, false, true)).lanzados
          revisadas += 1
        } catch (e) { console.warn('[tusdatos] barrido', uid, String((e as any)?.message ?? e)) }
      }
      return json({ ok: true, cuentas: cuentas.length, revisadas, cerrados, lanzados })
    }

    // ── Lo guardado ──────────────────────────────────────────────────────
    // ── Lugar de expedición de UN beneficiario, a pedido ─────────────────
    // Lo llama la facturación cuando necesita la ciudad del tercero y la
    // ficha no la trae. Vuelve a pedir el reporte (no gasta crédito) y, si
    // no encuentra el lugar, devuelve qué claves del reporte se parecen,
    // para poder ajustar la búsqueda sin adivinar.
    if (accion === 'lugar_expedicion') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const doc = String(body.documento ?? '').replace(/\D/g, '')
      if (!doc) return json({ ok: false, motivo: 'Falta el documento.' }, 400)
      const c = await leerConfig()
      const benef: Record<string, Ficha> = ((await leerRaw(uid))?.tusdatos ?? {}).beneficiarios ?? {}
      const clave = Object.keys(benef).find(k => k.replace(/\D/g, '') === doc || k.replace(/\D/g, '').slice(0, -1) === doc)
      const f = clave ? benef[clave] : null
      if (!f) return json({ ok: false, motivo: 'Este documento no tiene consulta de antecedentes en esta cuenta.' })
      if (f.estado !== 'finalizado' || !f.reportId) return json({ ok: false, motivo: `La consulta de antecedentes está en «${f.estado ?? 'sin estado'}»${f.reportId ? '' : ' y no tiene reporte'}.` })
      const det = await detalle(c, String(f.reportId))
      if (!det) return json({ ok: false, motivo: 'El servicio de verificación no devolvió el reporte.' })
      const e = extraerExpedicion(det.crudo)
      const m = (e.codigo ? municipioPorCodigo(e.codigo) : null) ?? (e.lugar ? municipioPorNombre(e.lugar) : null)
      // Claves del reporte que suenan a lugar/expedición/Registraduría, con
      // su ruta, para ver dónde viene el dato si no se encontró.
      // Para una empresa (NIT) lo que sirve es el domicilio de la Cámara de
      // Comercio (RUES): se miran también claves y valores que suenen a
      // domicilio, dirección, departamento, sede.
      const esEmpresa = /^(31|NIT)$/i.test(String(f.tipoDocumento ?? '')) || doc.length === 9
      const patronClave = esEmpresa
        ? /exped|lugar|registrad|ciudad|municip|rues|camara|domicil|direcc|dpto|depart|mpio|city|address|ubicac|sede|matric/i
        : /exped|lugar|registrad|cedul|ciudad|municip/i
      const claves: string[] = []
      const recorrer = (x: unknown, ruta: string, prof: number) => {
        if (!x || typeof x !== 'object' || prof > 8 || claves.length >= 80) return
        for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
          const r = ruta ? `${ruta}.${k}` : k
          const valorSuena = typeof v === 'string' && esEmpresa && /domicil|direcc|municip|ciudad/i.test(v)
          if (patronClave.test(k) || valorSuena) claves.push(`${r}${typeof v === 'string' ? ` = «${v.slice(0, 80)}»` : Array.isArray(v) ? ` [${v.length}]` : typeof v === 'object' && v ? ` {${Object.keys(v as object).slice(0, 12).join(',')}}` : ''}`)
          if (v && typeof v === 'object') recorrer(v, r, prof + 1)
        }
      }
      if (!e.lugar) recorrer(det.crudo, '', 0)
      // Empresa: las secciones donde puede estar el domicilio, tal cual
      // (recortadas), para ver de una vez qué traen. RUES = Cámara de
      // Comercio; RUT = la DIAN, que nombra la "dirección seccional"
      // (Impuestos de Pereira…), de la que sale la ciudad.
      const secciones: Record<string, string> = {}
      if (esEmpresa && det.crudo && typeof det.crudo === 'object') {
        for (const k of ['rues', 'rut', 'rut_estado', 'supersociedades', 'contaduria_data']) {
          const v = (det.crudo as Record<string, unknown>)[k]
          if (v === undefined) continue
          secciones[k] = (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 1500)
        }
      }
      await guardarBeneficiario(uid, clave!, { lugarBuscado: true, lugarBuscadoV: 3, ...(e.lugar ? { lugarExpedicion: e.lugar } : {}), ...(m ? { lugarExpedicionCodigo: m.codigo } : {}), ...(e.fuente ? { lugarFuente: e.fuente } : {}), ...(e.fecha ? { fechaExpedicionDoc: e.fecha } : {}) } as Ficha)
      return json({ ok: true, lugarExpedicion: e.lugar ?? null, lugarExpedicionCodigo: m?.codigo ?? null, lugarFuente: e.fuente ?? null, municipio: m ? `${m.nombre}, ${m.deptoNombre}` : null, fechaExpedicion: e.fecha ?? null, claves, esEmpresa, secciones, seccionesReporte: det.crudo && typeof det.crudo === 'object' ? Object.keys(det.crudo as object) : [] })
    }

    if (accion === 'estado') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      let raw = await leerRaw(uid)
      // Antes de mostrar, se sanea lo que no cuesta nada: nombres corregidos
      // y veredictos de nombre tomados con la regla vieja. Así la pantalla
      // dice lo cierto desde la primera carga, sin esperar al reloj.
      try {
        const s = await sanearNombres(uid, raw, c)
        if (s.rejuzgados > 0) raw = await leerRaw(uid)
      } catch (e) { console.warn('[tusdatos] sanear nombres', String((e as any)?.message ?? e)) }
      // Y el lugar de expedición de las fichas viejas, para la ciudad del
      // tercero en Siigo.
      try {
        if (await completarLugares(uid, raw, c) > 0) raw = await leerRaw(uid)
      } catch (e) { console.warn('[tusdatos] lugares de expedición', String((e as any)?.message ?? e)) }
      const td = raw?.tusdatos ?? {}
      // La aprobación de cumplimiento va resuelta (aprobadoManual) para que la
      // pantalla no frene lo que el servidor deja pasar. El motivo y quién
      // decidió son notas internas: al cliente no le llegan.
      // «Bloquear solo riesgo alto» de Sarblock (el proveedor actual): con él,
      // un medio con fuente pendiente puede pasar (_shared/fuente-pendiente.ts).
      const sbaSarblock = await (async () => {
        try {
          const { data } = await db.from('system_config').select('value').eq('key', 'sarblock_config').maybeSingle()
          return data?.value ? JSON.parse(data.value)?.soloBloquearAlto === true : false
        } catch { return false }
      })()
      const verFicha = (f: any) => {
        if (!f || typeof f !== 'object') return f
        const { decisionManual, historialDecisiones, ...resto } = f
        return { ...resto, aprobadoManual: aprobacionVigente(f), pasaParcial: pasaConFuentePendiente(f, { soloBloquearAlto: sbaSarblock }), ...(yo.esAdmin ? { decisionManual, historialDecisiones } : {}) }
      }
      const benefs: Record<string, any> = {}
      for (const [k, f] of Object.entries(td.beneficiarios ?? {})) benefs[k] = verFicha(f)
      return json({
        ok: true, activo: c.activo, enLaPrueba: enLaPrueba(c, uid),
        titular: verFicha({ ...td, beneficiarios: undefined }),
        beneficiarios: benefs,
      })
    }

    // ── El PDF del reporte ───────────────────────────────────────────────
    // Se devuelve en base64 porque TusDatos lo sirve autenticado: un enlace
    // directo no abriría desde el navegador sin la credencial, y la
    // credencial no sale de acá.
    if (accion === 'pdf') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const reportId = String(body.reportId ?? '').trim()
      if (!reportId) return json({ error: 'Falta el id del reporte.' }, 400)
      if (!yo.esAdmin && !reporteEsDeLaCuenta(await leerRaw(uid), reportId)) {
        return json({ ok: false, motivo: 'Ese reporte no es de tu cuenta.' }, 403)
      }
      const c = await leerConfig()
      const r = await fetch(`${c.baseUrl.replace(/\/+$/, '')}/api/v2/report_pdf/${encodeURIComponent(reportId)}`, {
        headers: { Authorization: cabeceraAuth() },
      })
      // 202 = todavía se está armando. Ellos piden reintentar a los 10 s.
      if (r.status === 202) return json({ ok: false, enProceso: true, motivo: 'El PDF todavía se está generando. Vuelve a intentar en unos segundos.' })
      // Lo ve el cliente: sin el nombre del aliado.
      // 410/404: el reporte ya no existe del lado del proveedor (vencen). Se
      // dice así, no "intenta en unos minutos": reintentar no lo trae.
      if (r.status === 410 || r.status === 404) return json({ ok: false, vencido: true, motivo: 'El reporte original de esa consulta ya no está disponible (venció).' })
      if (!r.ok) return json({ ok: false, motivo: `No se pudo obtener el PDF del reporte (${r.status}). Intenta de nuevo en unos minutos.` })
      const buf = new Uint8Array(await r.arrayBuffer())
      let bin = ''
      for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192))
      return json({ ok: true, pdf: btoa(bin), nombre: `antecedentes-${reportId}.pdf` })
    }

    // ── Reenviar a Kumplo a mano ─────────────────────────────────────────
    if (accion === 'enviar_kumplo') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      const raw = await leerRaw(uid)
      const empresaId = String(raw?.kumplo?.empresaId ?? '')
      if (!empresaId) return json({ ok: false, motivo: 'Esta cuenta no tiene conectada su empresa de Kumplo.' })
      const doc = String(body.documento ?? '').replace(/\D/g, '')
      const ficha: Ficha = doc ? (raw?.tusdatos?.beneficiarios ?? {})[doc] : raw?.tusdatos
      if (!ficha?.reportId) return json({ ok: false, motivo: 'Todavía no hay un reporte para enviar.' })
      const env = await enviarAKumplo(c, ficha, empresaId, null)
      await auditar('tusdatos.enviado_a_kumplo', { userId: uid, documento: doc || ficha.documento, ok: env.ok, manual: true })
      return json(env)
    }

    // ── Compliance: los casos que hay que mirar ──────────────────────────
    // Un veredicto guardado en el perfil de cada usuario no sirve de nada si
    // nadie lo ve. Acá se juntan TODOS los beneficiarios de TODAS las
    // cuentas y se separan los que piden atención de los que están en orden.
    //
    // El orden importa: primero lo que ya está bloqueando una operación,
    // después lo que está a la espera. Una bandeja donde lo urgente aparece
    // mezclado con lo rutinario se deja de revisar en una semana.
    // ── LINCOIN RISK: el padrón ──────────────────────────────────────────
    // ── Borrar del padrón: una consulta, o todas ─────────────────────────
    // Borra la FICHA COMPARTIDA, no los veredictos que ya quedaron guardados
    // en cada cuenta (esos deciden si un envío sale). Sirve para forzar una
    // consulta nueva: la próxima inscripción o «Reintentar consulta» de esa
    // persona vuelve a preguntarle a TusDatos (y se paga) en vez de reusar
    // lo guardado acá.
    if (accion === 'risk_borrar') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      if (body.todos === true) {
        if (String(body.confirmacion ?? '') !== 'ELIMINAR') return json({ error: 'Para borrar todo el padrón escribe ELIMINAR.' }, 400)
        const { count } = await db.from('risk_registry').select('*', { count: 'exact', head: true })
        const { error } = await db.from('risk_registry').delete().neq('doc_number', '')
        if (error) return json({ error: error.message }, 500)
        await auditar('tusdatos.risk_borrado', { adminId: yo.userId, todos: true, filas: count ?? null })
        return json({ ok: true, borradas: count ?? null })
      }
      const tipo = RISK_TIPO(String(body.tipoDocumento ?? 'CC'))
      const doc = String(body.documento ?? '').trim()
      if (!doc) return json({ error: 'Falta el documento.' }, 400)
      const { data: fuera, error } = await db.from('risk_registry').delete().eq('doc_type', tipo).eq('doc_number', doc).select('doc_number')
      if (error) return json({ error: error.message }, 500)
      await auditar('tusdatos.risk_borrado', { adminId: yo.userId, tipo, documento: doc, filas: (fuera ?? []).length })
      return json({ ok: true, borradas: (fuera ?? []).length })
    }

    if (accion === 'risk') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      // Búsqueda por DOCUMENTO o por NOMBRE. Antes solo por dígitos: un nombre
      // escrito no buscaba nada, y un NIT con su dígito de verificación (10
      // dígitos) no aparecía porque el padrón lo guarda por los 9 base.
      const qCrudo = String(body.q ?? '').trim().slice(0, 80)
      const qDig = qCrudo.replace(/\D/g, '')
      const qTexto = qCrudo.replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
      let sel = db.from('risk_registry').select('*').order('actualizado_at', { ascending: false }).limit(300)
      if (qDig.length >= 3) {
        const ors = [`doc_number.ilike.%${qDig}%`]
        if (qDig.length === 10) ors.push(`doc_number.eq.${qDig.slice(0, 9)}`)
        sel = sel.or(ors.join(','))
      } else if (qTexto.length >= 2) {
        sel = sel.ilike('nombre_real', `%${qTexto}%`)
      }
      const { data: filas, error } = await sel
      if (error) {
        // Cuando el padrón no responde hay DOS causas que se leen igual: la
        // tabla no existe, o existe en OTRA base. Perseguimos la caché de
        // PostgREST un buen rato antes de caer en que el servidor podía estar
        // mirando un proyecto distinto de aquel donde se corrió la migración
        // — y eso no se podía ver desde ninguna pantalla.
        //
        // Se devuelven las CUATRO primeras letras del proyecto, nada más: es
        // lo justo para comparar contra el que se tiene abierto en el editor
        // de SQL, y no dice nada que no esté ya en el JavaScript que descarga
        // cualquiera.
        const base = (SUPABASE_URL.match(/^https:\/\/([^.]+)\./)?.[1] ?? '').slice(0, 4)
        return json({ error: error.message, base }, 500)
      }

      const lista = (filas ?? []) as any[]
      // QUIÉN la consultó o la inscribió. El padrón ya guardaba los ids
      // (`empresas`, en orden: la primera es la que pagó la consulta que creó
      // la ficha), pero la pantalla solo mostraba cuántas eran. Se leen nombre
      // y NIT con el mismo criterio que el PDF de Sarblock (columnas primero y,
      // si están vacías, lo que dejó el registro), sin traer el raw_data entero.
      const idsEmp = [...new Set(lista.flatMap(r => Array.isArray(r.empresas) ? r.empresas.map((x: unknown) => String(x)) : []))].filter(Boolean)
      const fichaEmp: Record<string, { nombre: string; nit: string; tipo: string }> = {}
      for (let i = 0; i < idsEmp.length; i += 200) {
        const { data: us } = await db.from('users')
          .select('id, role, company_name, full_name, name, email, tax_id, rdEmpresa:raw_data->>companyName, rdNit:raw_data->>taxId')
          .in('id', idsEmp.slice(i, i + 200))
        for (const u of (us ?? []) as any[]) {
          fichaEmp[String(u.id)] = {
            nombre: String(u.company_name || u.rdEmpresa || u.full_name || u.name || u.email || '—'),
            nit: String(u.tax_id || u.rdNit || ''),
            tipo: u.role === 'business' ? 'Empresa' : 'Operador',
          }
        }
      }
      // Los totales se calculan sobre TODO el padrón, no sobre la página.
      const { count: total } = await db.from('risk_registry').select('*', { count: 'exact', head: true })
      const { data: sumas } = await db.from('risk_registry').select('veces_consultado, veces_reutilizado, categoria').limit(20000)
      const todo = (sumas ?? []) as any[]
      const reutilizadas = todo.reduce((a, r) => a + Number(r.veces_reutilizado ?? 0), 0)
      const pagadas = todo.reduce((a, r) => a + Number(r.veces_consultado ?? 0), 0)
      // El costo de una consulta es el de SARBLOCK (lo escribe el dueño en
      // Lincoin Risk → configuración). Antes estaba fijo en 1.400, el precio
      // de TusDatos, que ya no se usa. Sin costo definido, solo conteos.
      let COSTO: number | null = null
      try {
        const { data: cr } = await db.from('system_config').select('value').eq('key', 'risk_venta_config').maybeSingle()
        const n = Number(JSON.parse(String((cr as any)?.value ?? '{}'))?.costoPorConsulta)
        if (Number.isFinite(n) && n > 0) COSTO = n
      } catch { COSTO = null }

      return json({
        ok: true,
        // Las consultas las hace Sarblock y su padrón vale 90 días.
        config: { activo: true, dias: 90, proveedor: 'sarblock' },
        // La versión vigente de la matriz: la pantalla recalcula al abrir una
        // ficha juzgada con otra.
        criterioVigente: CRITERIO_RISK,
        resumen: {
          personas: total ?? lista.length,
          consultasPagadas: pagadas,
          consultasAhorradas: reutilizadas,
          ahorroCop: COSTO != null ? reutilizadas * COSTO : null,
          gastoCop: COSTO != null ? pagadas * COSTO : null,
          costoUnitario: COSTO,
          alto: todo.filter(r => r.categoria === 'alto').length,
          medio: todo.filter(r => r.categoria === 'medio').length,
          limpios: todo.filter(r => r.categoria === 'bajo' || r.categoria === 'ninguno' || r.categoria === 'informativo').length,
        },
        personas: lista.map(r => ({
          tipoDocumento: r.doc_type, documento: r.doc_number,
          nombreReal: r.nombre_real, documentoVigente: r.documento_vigente,
          estadoDocumento: r.estado_documento,
          categoria: r.categoria, operable: r.operable, estado: r.estado,
          altos: r.altos, medios: r.medios, bajos: r.bajos,
          hallazgos: Array.isArray(r.hallazgos) ? r.hallazgos : [],
          // Matriz v4: lo que Cumplimiento ya revisó de sus procesos penales.
          penalesVerificados: Array.isArray(r.ficha?.penalesVerificados) ? r.ficha.penalesVerificados : [],
          procesosInformativos: Array.isArray(r.ficha?.procesosInformativos) ? r.ficha.procesosInformativos : [],
          revisionesPenales: r.ficha?.revisionesPenales ?? {},
          criterio: r.criterio ?? r.ficha?.criterio ?? null,
          reportId: r.report_id,
          consultadoAt: r.consultado_at, actualizadoAt: r.actualizado_at, fuente: r.fuente,
          vecesConsultado: r.veces_consultado, vecesReutilizado: r.veces_reutilizado,
          empresas: Array.isArray(r.empresas) ? r.empresas.length : 0,
          consultantes: (Array.isArray(r.empresas) ? r.empresas : []).map((id: unknown) => String(id)).filter(Boolean)
            .map((id: string) => ({ id, ...(fichaEmp[id] ?? { nombre: 'Cuenta eliminada', nit: '', tipo: '' }) })),
          // De dónde sale el PDF: el reporte con marca Lincoin se arma con la
          // ficha de Sarblock (trae el catálogo); el de TusDatos lo dan ellos
          // por el id del reporte. Sin ninguno de los dos, no hay PDF.
          // Sin catálogo (fichas de la época de TusDatos, que ya no se usa) el
          // PDF es el resumen de lo guardado: ya no se le pide nada a TusDatos.
          pdf: r.ficha?.sarblock?.catalog ? 'lincoin' : (r.categoria || r.estado === 'finalizado') ? 'resumen' : null,
          deSarblock: !!r.ficha?.sarblock?.catalog,
          // Consulta anterior al filtro de homónimos de la Rama Judicial (18
          // nov) con procesos: se puede volver a consultar (se paga).
          sinFiltroJudicial: !!r.ficha?.sarblock?.catalog && consultaSinFiltroJudicial({ ...r.ficha, proveedor: 'sarblock', estado: 'finalizado', at: r.ficha?.lanzadoAt ?? r.ficha?.at ?? r.consultado_at }),
        })),
      })
    }

    // La ficha guardada de UNA persona del padrón, para armar su PDF con
    // marca Lincoin en el panel (el mismo reporte que ve la cuenta que la
    // consultó). Va aparte del listado: el catálogo de cada ficha pesa y el
    // listado trae hasta 300. "Consultado por" es la cuenta que pagó la
    // consulta (la primera de `empresas`).
    if (accion === 'risk_ficha') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const tipo = RISK_TIPO(String(body.tipoDocumento ?? 'CC'))
      const doc = String(body.documento ?? '').trim()
      if (!doc) return json({ error: 'Falta el documento.' }, 400)
      const { data: fila, error } = await db.from('risk_registry').select('doc_type, doc_number, ficha, empresas, consultado_at, report_id, nombre_real, categoria, operable, altos, medios, bajos, hallazgos, documento_vigente, estado_documento, job_id')
        .eq('doc_type', tipo).eq('doc_number', doc).maybeSingle()
      if (error) return json({ error: error.message }, 500)
      if (!fila) return json({ ok: false, error: 'Esa persona ya no está en el padrón.' }, 404)
      const primera = Array.isArray((fila as any).empresas) ? String((fila as any).empresas[0] ?? '') : ''
      let empresa: { nombre: string; nit: string } | null = null
      if (primera) {
        const { data: u } = await db.from('users').select('company_name, full_name, name, tax_id, rdEmpresa:raw_data->>companyName, rdNit:raw_data->>taxId').eq('id', primera).maybeSingle()
        if (u) empresa = { nombre: String((u as any).company_name || (u as any).rdEmpresa || (u as any).full_name || (u as any).name || ''), nit: String((u as any).tax_id || (u as any).rdNit || '') }
      }
      await auditar('tusdatos.risk_ficha_pdf', { adminId: yo.userId, tipo, documento: doc })
      // Sin ficha completa (consultas de TusDatos), lo guardado en las columnas
      // alcanza para el reporte resumen: el PDF de ellos vence (410) y sin esto
      // no quedaba ningún soporte de la consulta.
      const fx = fila as any
      const resumen = fx.ficha ? null : {
        documento: fx.doc_number, tipoDocumento: fx.doc_type, nombreReal: fx.nombre_real ?? null,
        categoria: fx.categoria ?? null, operable: fx.operable ?? null,
        altos: fx.altos ?? 0, medios: fx.medios ?? 0, bajos: fx.bajos ?? 0,
        hallazgos: Array.isArray(fx.hallazgos) ? fx.hallazgos : [],
        documentoVigente: fx.documento_vigente ?? null, estadoDocumento: fx.estado_documento ?? null,
        jobid: fx.job_id ?? fx.report_id ?? null,
      }
      return json({ ok: true, ficha: fx.ficha ?? null, resumen, reportId: fx.report_id ?? null, empresa, consultadoAt: fx.consultado_at ?? null })
    }

    if (accion === 'compliance') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      // Se traen los datos que IDENTIFICAN a la empresa que consultó, no solo
      // su nombre: un reporte a la UIAF necesita la razón social, el NIT y el
      // tipo de cuenta de quien reporta, no un id interno.
      //
      // Se leen TODAS las cuentas con consultas, por páginas (antes eran las
      // primeras 1.000 y el resto de la bandeja no existía), y cada página se
      // pliega en los contadores y se suelta: con decenas de miles de
      // consultas no caben todas a la vez en la memoria de la función.
      const peso: Record<string, number> = {
        nombre_no_coincide: 0, documento_no_vigente: 1, riesgo_alto: 2, riesgo_medio: 3,
        sin_validar: 4, consulta_fallida: 5, sin_autorizacion: 6, en_curso: 7, aprobado_manual: 8,
      }
      const ordenAlerta = (a: any, b: any) => (peso[a.alerta] ?? 9) - (peso[b.alerta] ?? 9) || String(b.at ?? '').localeCompare(String(a.at ?? ''))
      let conAlerta: any[] = []
      const enOrden: any[] = []
      // BÚSQUEDA Y FILTRO EN EL SERVIDOR (9 nov). La bandeja devuelve solo 300
      // casos y el buscador de la pantalla buscaba dentro de esos: con 667 de
      // riesgo medio, un beneficiario real "no existía". Ahora el
      // texto y el filtro se aplican sobre TODOS los casos antes de recortar,
      // y la búsqueda también encuentra los que están en orden.
      const qBusca = String(body.q ?? '').trim().toLowerCase().slice(0, 80)
      const alertaPedida = typeof body.alerta === 'string' && body.alerta ? String(body.alerta) : null
      const buscando = qBusca.length >= 3 || !!alertaPedida
      let seleccion: any[] = []
      const coincideQ = (c: any) => qBusca.length < 3 || [c.nombreInscrito, c.nombreReal, c.documento, c.cliente?.nombre, c.cliente?.email, c.cliente?.documento]
        .some(v => String(v ?? '').toLowerCase().includes(qBusca))
      const pasaFiltro = (c: any) => !alertaPedida || c.alerta === alertaPedida
      const resumen = { total: 0, bloqueados: 0, nombreNoCoincide: 0, documentoNoVigente: 0, alto: 0, medio: 0, aprobados: 0, enCurso: 0, fuentePendiente: 0, enOrden: 0 }
      const porClienteTop: any[] = []
      let casos: any[] = []
      const plegar = () => {
        const porCli = new Map<string, any>()
        for (const c of casos) {
          resumen.total++
          const vigente = c.alerta !== 'aprobado_manual'
          if (vigente && c.operable === false) resumen.bloqueados++
          if (vigente && c.nombreCoincide === false) resumen.nombreNoCoincide++
          if (vigente && c.documentoVigente === false) resumen.documentoNoVigente++
          if (vigente && c.categoria === 'alto') resumen.alto++
          if (vigente && c.categoria === 'medio') resumen.medio++
          if (c.alerta === 'aprobado_manual') resumen.aprobados++
          if (c.estado === 'procesando') resumen.enCurso++
          if (c.alerta === 'fuente_pendiente') resumen.fuentePendiente++
          if (c.alerta) conAlerta.push(c)
          else { resumen.enOrden++; if (enOrden.length < 120) enOrden.push(c) }
          if (buscando && pasaFiltro(c) && coincideQ(c) && (c.alerta || qBusca.length >= 3)) seleccion.push(c)
          const k = c.cliente.id
          const e = porCli.get(k) ?? { ...c.cliente, inscritos: 0, altos: 0, bloqueados: 0, nombreNoCoincide: 0 }
          e.inscritos++
          if (c.categoria === 'alto') e.altos++
          if (c.operable === false) e.bloqueados++
          if (c.nombreCoincide === false) e.nombreNoCoincide++
          porCli.set(k, e)
        }
        for (const e of porCli.values()) if (e.altos > 0 || e.bloqueados > 0) porClienteTop.push(e)
        // Solo se devuelven las 300 primeras: alcanza con guardar las 3.000
        // mejores en el mismo orden.
        if (conAlerta.length > 6000) conAlerta = conAlerta.sort(ordenAlerta).slice(0, 3000)
        if (seleccion.length > 6000) seleccion = seleccion.sort(ordenAlerta).slice(0, 3000)
        if (porClienteTop.length > 2000) { porClienteTop.sort((a, b) => (b.altos - a.altos) || (b.bloqueados - a.bloqueados)); porClienteTop.length = 500 }
        casos = []
      }
      const { truncado } = await leerPorPaginas(() => db
        .from('users')
        .select('id, name, email, company_name, role, country, created_at, documentNumber:raw_data->documentNumber, nit:raw_data->nit, taxId:raw_data->taxId, documentType:raw_data->documentType, paisRaw:raw_data->country, tusdatos:raw_data->tusdatos')
        .not('raw_data->tusdatos', 'is', null), { alLote: (lote) => {
      for (const u0 of lote) {
        const u = { ...u0, raw_data: { documentNumber: u0.documentNumber, nit: u0.nit, taxId: u0.taxId, documentType: u0.documentType, country: u0.paisRaw, tusdatos: u0.tusdatos } }
        const td = u.raw_data?.tusdatos ?? {}
        const benefs: Record<string, any> = td.beneficiarios ?? {}
        // El titular también se revisa: no solo a quien recibe.
        const todos: [string, any][] = [
          ...(td.documento ? [[String(td.documento), { ...td, beneficiarios: undefined, esTitular: true }] as [string, any]] : []),
          ...Object.entries(benefs),
        ]
        for (const [doc, f] of todos) {
          if (!f || typeof f !== 'object') continue
          // La ficha de un NIT con DV que sobra (ya está la de Sarblock por
          // la base) no es otro caso: la misma empresa salía dos veces
          // (_shared/ficha-nit.ts, 11 dic).
          { const base = normDocNit(doc); if (base !== doc && sobraConDv(f, benefs[base])) continue }
          const cat = String(f.categoria ?? '')
          const est = String(f.estado ?? '')
          // Qué merece la atención de un humano.
          // Aprobado por cumplimiento contra este mismo veredicto: sale de la
          // bandeja de pendientes y queda archivado en "Aprobados".
          const alerta = aprobacionVigente(f) ? 'aprobado_manual'
            : f.nombreCoincide === false ? 'nombre_no_coincide'
              : f.documentoVigente === false ? 'documento_no_vigente'
                : cat === 'alto' ? 'riesgo_alto'
                  // Un medio que no retiene (retiene: false, solo BDME, 25
                  // nov) no pide decisión: el envío ya sale. Queda en la ficha.
                  : cat === 'medio' && f.retiene !== false ? 'riesgo_medio'
                    // Cerrada sin una fuente (casi siempre la Rama Judicial):
                    // los envíos esperan; si no vuelve, decide Cumplimiento.
                    // Si el resultado parcial deja pasar el envío (23 dic), no pide decisión.
                    : est === 'finalizado' && (Number(f.fuentesEnCurso ?? 0) > 0 || f.incompleta === true || f.sarblock?.aggregateOutcome === 'PARTIAL') && !pasaConFuentePendiente(f) ? 'fuente_pendiente'
                    : cat === 'sin_validar' ? 'sin_validar'
                      : est === 'sin_autorizacion' ? 'sin_autorizacion'
                        : est === 'procesando' ? 'en_curso'
                          : est !== 'finalizado' && est ? 'consulta_fallida'
                            : null
          casos.push({
            userId: u.id, titular: u.name ?? u.email ?? u.id, esTitular: !!f.esTitular,
            // ── QUIÉN CONSULTÓ ─────────────────────────────────────────
            // La consulta la dispara la cuenta que inscribe al beneficiario,
            // y los veredictos viven bajo esa cuenta. Para un ROS hay que
            // poder nombrarla: razón social, NIT y correo, no un uuid.
            cliente: {
              id: u.id,
              nombre: u.company_name ?? u.name ?? u.email ?? u.id,
              email: u.email ?? null,
              tipo: u.role === 'business' ? 'empresa' : 'personal',
              documento: u.raw_data?.documentNumber ?? u.raw_data?.nit ?? u.raw_data?.taxId ?? null,
              tipoDocumento: u.raw_data?.documentType ?? (u.role === 'business' ? 'NIT' : 'CC'),
              pais: u.country ?? u.raw_data?.country ?? null,
              desde: u.created_at ?? null,
            },
            documento: doc, tipoDocumento: f.tipoDocumento ?? 'CC', proveedor: f.proveedor ?? null,
            nombreInscrito: f.nombreInscrito ?? null, nombreReal: f.nombreReal ?? f.nombre ?? null,
            nombreCoincide: f.nombreCoincide ?? null,
            nombreIncompleto: f.nombreIncompleto === true,
            nombresAnteriores: Array.isArray(f.nombresAnteriores) ? f.nombresAnteriores : [],
            documentoVigente: f.documentoVigente ?? null, estadoDocumento: f.estadoDocumento ?? null,
            categoria: cat || null, estado: est || null, operable: f.operable ?? null,
            ...(f.retiene === false ? { retiene: false } : {}),
            bloqueo: f.bloqueo ?? null,
            altos: f.altos ?? 0, medios: f.medios ?? 0, bajos: f.bajos ?? 0,
            hallazgos: Array.isArray(f.hallazgos) ? f.hallazgos : [],
            // La decisión de Sarblock tal cual (nivel, acción, si pide
            // bloquear): con una fuente caída la consulta queda PARTIAL, pero
            // Sarblock indica decidir por esto (respuesta del 11 dic).
            sarblockResumen: f.sarblock?.summary ? {
              riskLevel: f.sarblock.summary.riskLevel ?? null,
              action: f.sarblock.summary.action ?? null,
              shouldBlock: typeof f.sarblock.summary.shouldBlock === 'boolean' ? f.sarblock.summary.shouldBlock : null,
              resultado: f.sarblock.aggregateOutcome ?? null,
            } : null,
            reportId: f.reportId ?? null, enviadoAKumplo: !!f.enviadoAKumplo,
            at: f.at ?? null, alerta,
            decisionManual: f.decisionManual ?? null,
            // En qué va la consulta (Sarblock): la bandeja lo muestra para que
            // "Reintentar" no sea un botón a ciegas. Sin esto no se sabía si
            // ya se estaba reintentando, cuántas veces ni qué fuente faltaba.
            consulta: {
              lanzadoAt: f.lanzadoAt ?? null,
              reintentoFuenteAt: f.reintentoFuenteAt ?? null,
              reintentosFuente: Number(f.reintentosFuente ?? 0),
              relanzamientosFuente: Number(f.relanzamientosFuente ?? 0),
              intentos: Number(f.intentos ?? 0),
              fuentesConError: Array.isArray(f.fuentesConError) ? f.fuentesConError.slice(0, 8).map((x: unknown) => String(x)) : [],
              detalle: est === 'error' ? String(f.detalle ?? '').slice(0, 200) || null : null,
            },
          })
        }
      }
      plegar()
      } })
      conAlerta.sort(ordenAlerta)

      const cfgReglas = await leerConfig()
      return json({
        ok: true,
        // Con qué reglas está corriendo la bandeja. Se muestran, no se
        // cambian desde acá: bajarlas exige código al correo y eso vive en
        // Admin → TusDatos.
        reglas: {
          activo: cfgReglas.activo, bloquear: cfgReglas.bloquear,
          soloBloquearAlto: cfgReglas.soloBloquearAlto,
        },
        // Los aprobados por cumplimiento ya no cuentan como pendientes.
        resumen,
        truncado,
        casos: buscando ? seleccion.sort(ordenAlerta).slice(0, 300) : conAlerta.slice(0, 300),
        ...(buscando ? { busqueda: { q: qBusca || null, alerta: alertaPedida, encontrados: seleccion.length } } : {}),
        // Los que están en orden van aparte y recortados: la bandeja es para
        // lo que hay que mirar, no para el archivo.
        enOrden: enOrden.slice(0, 120),
        // Concentración por cliente. Una empresa que inscribe a varias
        // personas de riesgo alto no es mala suerte: es el patrón que se
        // reporta. Se cuenta sobre TODOS los casos, no sobre la página.
        porCliente: porClienteTop
          .sort((a, b) => (b.altos - a.altos) || (b.bloqueados - a.bloqueados))
          .slice(0, 50),
      })
    }

    // ── Todo lo que el panel necesita, en UNA llamada ────────────────────
    // Repartido en seis peticiones, el panel se dibuja por pedazos y cada
    // tarjeta aparece cuando le toca. Una sola respuesta se pinta entera.
    if (accion === 'panel') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const c = await leerConfig()

      // Ping propio, con la latencia medida. Es NUESTRO healthcheck: dice si
      // llegamos con nuestra credencial, no si las fuentes están arriba.
      let conexion: any = { ok: false, latencia: null, motivo: 'Sin credenciales en la Bóveda.' }
      if (hayCredencial() && c.baseUrl) {
        const t0 = Date.now()
        const r = await llamarTD(c, '/api/plans?exclude=checks', 'GET')
        conexion = {
          ok: r.ok, status: r.status, latencia: Date.now() - t0,
          plan: r.body ?? null,
          motivo: r.ok ? 'Operativa'
            : r.status === 0 ? 'No se pudo contactar a TusDatos.'
              : r.status === 401 || r.status === 403 ? 'Credencial rechazada.'
                : `Respondió ${r.status}.`,
        }
      }

      const proveedor = await leerStatusProveedor(body.forzarProveedor === true)

      // Las consultas guardadas, de todas las cuentas. Es la materia prima de
      // la cola, del historial y de las cifras del mes.
      // TODAS las cuentas, por páginas, y cada página se pliega en la cola,
      // las últimas y las cifras: de una vez eran las primeras 1.000 cuentas
      // y con miles de consultas no caben juntas en memoria.
      const hoy = new Date(); hoy.setHours(0, 0, 0, 0)
      const desde30 = Date.now() - 30 * 24 * 3600_000
      const porFecha = (a: any, b: any) => String(b.at ?? '').localeCompare(String(a.at ?? ''))
      let cola: any[] = []
      let ultimas: any[] = []
      const cifras = { deHoy: 0, delMes: 0, finalizadas30: 0, bajo30: 0, enRevision: 0, bloqueadas: 0 }
      let consultas: any[] = []
      const plegar = () => {
        for (const x of consultas) {
          const t = x.at ? new Date(x.at).getTime() : NaN
          if (x.estado === 'procesando' || (x.estado === 'finalizado' && x.fuentesConError.length > 0)) cola.push(x)
          ultimas.push(x)
          if (t >= hoy.getTime()) cifras.deHoy++
          if (t >= desde30) {
            cifras.delMes++
            if (x.estado === 'finalizado') {
              cifras.finalizadas30++
              if (x.categoria === 'bajo' || x.categoria === 'ninguno' || x.categoria === 'informativo') cifras.bajo30++
            }
            if (x.categoria === 'medio' || x.nombreCoincide === false) cifras.enRevision++
            if (x.operable === false) cifras.bloqueadas++
          }
        }
        if (cola.length > 400) cola = cola.sort(porFecha).slice(0, 200)
        if (ultimas.length > 200) ultimas = ultimas.sort(porFecha).slice(0, 50)
        consultas = []
      }
      await leerPorPaginas(() => db
        .from('users').select('id, name, email, tusdatos:raw_data->tusdatos')
        .not('raw_data->tusdatos', 'is', null), { alLote: (lote) => {
      for (const u of lote) {
        const td = u.tusdatos ?? {}
        const benefs: Record<string, any> = td.beneficiarios ?? {}
        const entradas: [string, any][] = [
          ...(td.documento ? [[String(td.documento), { ...td, beneficiarios: undefined, esTitular: true }] as [string, any]] : []),
          ...Object.entries(benefs),
        ]
        for (const [doc, f] of entradas) {
          if (!f || typeof f !== 'object') continue
          consultas.push({
            userId: u.id, titular: u.name ?? u.email ?? u.id, esTitular: !!f.esTitular,
            documento: doc, tipoDocumento: f.tipoDocumento ?? 'CC',
            nombre: f.nombreInscrito ?? f.nombreReal ?? f.nombre ?? null,
            categoria: f.categoria ?? null, estado: f.estado ?? null,
            operable: f.operable ?? null, nombreCoincide: f.nombreCoincide ?? null,
            documentoVigente: f.documentoVigente ?? null,
            fuentesConError: Array.isArray(f.fuentesConError) ? f.fuentesConError : [],
            reintentos: Number(f.reintentos ?? 0),
            reportId: f.reportId ?? null, jobid: f.jobid ?? null,
            manual: !!f.manual, at: f.at ?? null,
          })
        }
      }
      plegar()
      } })
      // La cola: lo que está esperando. Dos casos distintos y ambos cuentan —
      // la consulta que sigue corriendo, y la que terminó pero con fuentes
      // caídas, o sea con el resultado incompleto. Aprobar o rechazar con
      // datos parciales es peor que esperar.
      cola.sort(porFecha)
      ultimas.sort(porFecha)

      return json({
        ok: true,
        conexion,
        credencial: hayCredencial() ? (TD_TOKEN ? 'token' : 'usuario') : 'falta',
        webhook: TD_WEBHOOK ? 'configurado' : 'falta',
        entorno: String(c.baseUrl ?? '').includes('docs.tusdatos') ? 'pruebas' : 'produccion',
        config: c,
        proveedor,
        consultasHoy: cifras.deHoy,
        cupo: typeof conexion?.plan?.amount === 'number' ? conexion.plan.amount : null,
        cola: cola.slice(0, 40),
        ultimas: ultimas.slice(0, 12),
        mes: {
          consultas: cifras.delMes,
          bajoPct: cifras.finalizadas30 ? Math.round((cifras.bajo30 / cifras.finalizadas30) * 1000) / 10 : null,
          enRevision: cifras.enRevision,
          bloqueadas: cifras.bloqueadas,
        },
      })
    }

    // ── Volver a juzgar lo YA CONSULTADO, sin consultar de nuevo ─────────
    // La regla que compara el nombre inscrito con el del documento se hizo
    // más tolerante: ahora perdona tildes, la forma jurídica (S.A.S vs SAS),
    // una letra de más o de menos y dos letras intercambiadas. Pero los
    // veredictos ya guardados se calcularon con la regla vieja y siguen
    // bloqueando a gente que solo escribió distinto.
    //
    // Esto los vuelve a juzgar con los datos que YA ESTÁN guardados. No llama
    // a TusDatos y no gasta un solo crédito: el nombre real ya lo tenemos.
    if (accion === 'recalcular_nombres') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const c = await leerConfig()
      // Todas las cuentas con consultas, por páginas (antes, las primeras
      // 1.000), leyendo solo la ficha de TusDatos.
      let revisados = 0, liberados = 0
      await leerPorPaginas(() => db
        .from('users').select('id, tusdatos:raw_data->tusdatos').not('raw_data->tusdatos', 'is', null), { alLote: async (lote) => {
      for (const u of lote) {
        const td = { ...(u.tusdatos ?? {}) }
        const benefs = { ...(td.beneficiarios ?? {}) }
        let cambio = false

        const rejuzgar = (f: any) => {
          if (!f || f.estado !== 'finalizado') return f
          const inscrito = String(f.nombreInscrito ?? '')
          const real = String(f.nombreReal ?? f.nombre ?? '')
          if (!inscrito || !real) return f
          revisados += 1
          const nuevo = rejuzgarNombre(f, inscrito, c)
          if (nuevo.nombreCoincide === f.nombreCoincide && !!nuevo.nombreIncompleto === !!f.nombreIncompleto) return f
          cambio = true
          if (nuevo.nombreCoincide !== false && f.nombreCoincide === false) liberados += 1
          return nuevo
        }

        for (const [doc, f] of Object.entries(benefs)) benefs[doc] = rejuzgar(f)
        const titular = rejuzgar({ ...td, beneficiarios: undefined })
        if (cambio) {
          await setRawPath(db, u.id, ['tusdatos'], { ...titular, beneficiarios: benefs }, true)
        }
      }
      } })
      await auditar('tusdatos.recalculo_nombres', { por: yo.userId, revisados, liberados })
      return json({ ok: true, revisados, liberados })
    }

    // ── Traer el detalle de los hallazgos de un reporte YA HECHO ─────────
    // Leer un reporte que ya existe NO gasta un crédito: el crédito se gastó
    // al lanzar la consulta. Por eso las fichas viejas —consultadas antes de
    // que se empezara a guardar el detalle— pueden completarse sin volver a
    // consultarle nada a nadie.
    //
    // Se guarda lo traído, así la próxima vez sale de la ficha y no hace
    // falta volver a pedirlo.
    if (accion === 'hallazgos') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const doc = String(body.documento ?? '').replace(/\D/g, '')
      const raw = await leerRaw(uid)
      const td = raw?.tusdatos ?? {}
      const esBenef = !!(td.beneficiarios ?? {})[doc]
      const f = esBenef ? td.beneficiarios[doc] : (String(td.documento ?? '') === doc ? td : null)
      if (!f) return json({ ok: false, motivo: 'No hay consulta guardada para ese documento.' })
      if (Array.isArray(f.hallazgos) && f.hallazgos.length) return json({ ok: true, hallazgos: f.hallazgos, deCache: true })
      if (!f.reportId) return json({ ok: false, sinReporte: true, motivo: 'Esta consulta no dejó un reporte del que leer el detalle. Vuelve a consultar para traerlo.' })

      const c = await leerConfig()
      const det = await detalle(c, String(f.reportId))
      if (!det) return json({ ok: false, motivo: 'No se pudo leer el reporte en este momento.' })
      if (!det.hallazgos.length && (f.categoria === 'alto' || f.categoria === 'medio')) {
        return json({ ok: false, sinReporte: true, motivo: 'El reporte no trae el detalle de los hallazgos. Vuelve a consultar para traerlo.' })
      }
      const parche = {
        hallazgos: det.hallazgos, altos: det.altos, medios: det.medios, bajos: det.bajos,
        codigos: det.codigos, fuentesConError: det.fuentesConError,
      } as any
      if (esBenef) await guardarBeneficiario(uid, doc, parche); else await guardarTitular(uid, parche)
      return json({ ok: true, hallazgos: det.hallazgos, altos: det.altos, medios: det.medios, bajos: det.bajos })
    }

    // ── Consulta manual ──────────────────────────────────────────────────
    // Un documento suelto, sin inscribir beneficiario. Queda marcada como
    // manual y con quién la hizo: una consulta a una persona gasta un crédito
    // y toca datos suyos, así que tiene que quedar claro quién la pidió.
    if (accion === 'consulta_manual') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const c = await leerConfig()
      if (!c.activo) return json({ ok: false, motivo: 'La integración está apagada.' })
      if (!hayCredencial()) return json({ ok: false, motivo: 'Faltan las credenciales en la Bóveda.' })
      const uid = String(body.userId ?? yo.userId ?? '')
      const r = await consultar(c, uid, {
        documento: String(body.documento ?? ''),
        tipoDocumento: String(body.tipoDocumento ?? 'CC'),
        nombre: body.nombre ? String(body.nombre) : undefined,
        fechaExpedicion: body.fechaExpedicion ? String(body.fechaExpedicion) : undefined,
      }, true)
      if (!r.ok) return json({ ok: false, motivo: r.message ?? 'No se pudo lanzar la consulta.' })
      const doc = String(body.documento ?? '').replace(/\D/g, '')
      await guardarBeneficiario(uid, doc, { manual: true } as any)
      await auditar('tusdatos.consulta_manual', { por: yo.userId, documento: doc })
      // Se espera un poco y se recoge: para una consulta a mano vale la pena,
      // porque hay alguien mirando la pantalla.
      await new Promise(res => setTimeout(res, 8000))
      const fin = await cerrar(c, uid, String(r.ficha?.jobid ?? ''), doc, true)
      return json({ ok: true, ficha: fin })
    }

    // ── Reintentar una consulta ──────────────────────────────────────────
    // ── Decisión humana sobre un caso ──────────────────────────────────
    // Aprobar o mantener bloqueado a alguien que el sistema marcó. Queda
    // guardado EN LA FICHA (quién, cuándo, por qué) y en auditoría: una
    // decisión de cumplimiento sin autor no sirve para responderle a nadie.
    if (accion === 'decidir') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const uid = String(body.userId ?? '')
      const doc = String(body.documento ?? '').replace(/\D/g, '')
      const fallo = String(body.decision ?? '')   // 'aprobar' | 'mantener'
      const motivo = String(body.motivo ?? '').slice(0, 500)
      if (!uid || !String(body.documento ?? '').trim() || !['aprobar', 'mantener'].includes(fallo)) {
        return json({ error: 'Faltan datos de la decisión.' }, 400)
      }
      if (!motivo.trim()) return json({ error: 'Escribe por qué tomas esta decisión.' }, 400)

      const raw = await leerRaw(uid)
      const td = raw.tusdatos ?? {}
      const benefs: Record<string, any> = td.beneficiarios ?? {}
      // La ficha puede ser de un BENEFICIARIO (bajo beneficiarios, con la
      // llave tal como se guardó) o del TITULAR de la cuenta. Antes solo se
      // buscaba entre los beneficiarios y por dígitos: la decisión sobre el
      // titular, o sobre una llave guardada con guion, fallaba con un 404 que
      // la pantalla mostraba fuera de la ventana — parecía que no guardaba.
      const llaveCruda = String(body.documento ?? '').trim()
      const llave = [llaveCruda, doc].find(k => k && benefs[k] && typeof benefs[k] === 'object')
        ?? Object.keys(benefs).find(k => k.replace(/\D/g, '') === doc)
      const esTitular = !llave && String(td.documento ?? '').replace(/\D/g, '') === doc
      const previa = llave ? benefs[llave] : esTitular ? td : null
      if (!previa) return json({ error: 'No hay una consulta guardada para ese documento.' }, 404)
      // Aprobar con la consulta EN CURSO (22 dic, pedido del dueño): Sarblock
      // a veces tarda horas y Cumplimiento ya verificó por otro lado. Antes
      // se rechazaba porque la aprobación, amarrada a una categoría que
      // todavía no existía, dejaba de valer apenas llegaba el resultado (14
      // nov, Suanny Ospina). Ahora queda marcada enCurso y vale si el
      // resultado sale limpio o medio; con riesgo alto o identidad mal el
      // caso vuelve a Cumplimiento (_shared/aprobacion-aml.ts).
      const estPrevia = String(previa.estado ?? '')
      if (fallo === 'aprobar' && estPrevia === 'documento_invalido') {
        return json({ error: 'El documento de este beneficiario no es válido: hay que inscribirlo con el número correcto, no aprobarlo.' }, 409)
      }
      const enCurso = fallo === 'aprobar' && estPrevia !== 'finalizado'

      const decision = {
        por: yo.userId ?? null, decision: fallo, motivo,
        at: new Date().toISOString(),
        ...(enCurso ? { enCurso: true } : {}),
        // Se guarda CONTRA QUÉ se decidió: si mañana el veredicto cambia, la
        // aprobación deja de valer (aprobacionVigente) y el caso vuelve.
        categoriaEntonces: previa.categoria ?? null,
        nombreCoincideEntonces: previa.nombreCoincide ?? null,
        documentoVigenteEntonces: previa.documentoVigente ?? null,
        operableEntonces: previa.operable ?? null,
      }
      const cambio = {
        operable: fallo === 'aprobar',
        decisionManual: decision,
        historialDecisiones: [...(Array.isArray(previa.historialDecisiones) ? previa.historialDecisiones : []), decision].slice(-20),
      }
      // Solo ESA ficha, en su ruta y bajo bloqueo de fila: reescribir raw_data
      // entero pisaba lo que otro proceso hubiera guardado en el medio.
      const err = await setRawPath(db, uid, llave ? ['tusdatos', 'beneficiarios', llave] : ['tusdatos'], cambio, true)
      if (err) return json({ error: err }, 500)

      await auditar('tusdatos.decision_cumplimiento', {
        adminId: yo.userId, clienteId: uid, documento: doc,
        decision: fallo, motivo, ...(enCurso ? { enCurso: true, estado: estPrevia || null } : {}),
        categoria: previa.categoria ?? null, nombreCoincide: previa.nombreCoincide ?? null,
        reportId: previa.reportId ?? null,
      })
      return json({ ok: true, decision })
    }

    if (accion === 'reintentar') {
      { const no = await exigirAdmin(req, yo); if (no) return no }
      const c = await leerConfig()
      const uid = String(body.userId ?? '')
      const doc = String(body.documento ?? '').replace(/\D/g, '')
      if (!uid || !doc) return json({ error: 'Falta el cliente o el documento.' }, 400)
      const raw = await leerRaw(uid)
      const f = (raw?.tusdatos?.beneficiarios ?? {})[doc] ?? (String(raw?.tusdatos?.documento ?? '') === doc ? raw.tusdatos : null)
      const esBenef = !!(raw?.tusdatos?.beneficiarios ?? {})[doc]

      // Si todavía hay un job vivo, se relee en vez de relanzar: relanzar
      // gasta un crédito y no adelanta nada.
      if (f?.jobid && f?.estado === 'procesando') {
        const fin = await cerrar(c, uid, String(f.jobid), doc, esBenef)
        return json({ ok: true, ficha: fin, releido: true })
      }
      const r = await consultar(c, uid, {
        documento: doc, tipoDocumento: String(f?.tipoDocumento ?? 'CC'),
        nombre: f?.nombreInscrito ?? f?.nombre ?? undefined,
      }, esBenef)
      if (r.ok) {
        const previos = Number(f?.reintentos ?? 0) + 1
        if (esBenef) await guardarBeneficiario(uid, doc, { reintentos: previos } as any)
        await auditar('tusdatos.reintento', { por: yo.userId, userId: uid, documento: doc, intento: previos })
      }
      return json(r.ok ? { ok: true, ficha: r.ficha } : { ok: false, motivo: r.message })
    }

    // ── Diagnóstico ──────────────────────────────────────────────────────
    if (accion === 'diagnostico') {
      const uid = String(body.userId ?? yo.userId ?? '')
      if (!uid || (!yo.esAdmin && yo.userId !== uid)) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      const raw = await leerRaw(uid)
      const contactos: any[] = Array.isArray(raw.mouvContacts) ? raw.mouvContacts : []
      const hechos = (raw.tusdatos ?? {}).beneficiarios ?? {}
      const pasos = [
        { paso: 'Credenciales en la Bóveda', ok: hayCredencial(), detalle: hayCredencial() ? (TD_TOKEN ? 'Token puesto.' : 'Usuario y contraseña puestos.') : 'FALTAN. Sin ellas no se puede consultar.' },
        { paso: 'Dirección base', ok: !!c.baseUrl, detalle: `${c.baseUrl || '—'} ${c.baseUrl.includes('docs.tusdatos') ? '(ambiente de PRUEBAS: respuestas estáticas, no gasta créditos)' : '(producción: gasta créditos)'}` },
        { paso: 'Integración encendida', ok: !!c.activo, detalle: c.activo ? 'Encendida.' : 'APAGADA. No se consulta a nadie.' },
        { paso: 'Cuenta dentro de la prueba', ok: enLaPrueba(c, uid), detalle: enLaPrueba(c, uid) ? 'Incluida.' : 'FUERA. La lista de cuentas no la incluye.' },
        { paso: 'Webhook configurado', ok: !!TD_WEBHOOK, detalle: TD_WEBHOOK ? 'Secreto puesto. Los resultados llegan solos.' : 'Sin secreto: los resultados hay que ir a buscarlos.' },
        { paso: 'Beneficiarios', ok: contactos.length > 0, detalle: `${contactos.length} inscritos · ${Object.keys(hechos).length} con resultado.` },
      ]
      const corte = pasos.find(p => !p.ok)
      let plan: any = null
      if (hayCredencial() && c.baseUrl) {
        const r = await llamarTD(c, '/api/plans?exclude=checks', 'GET')
        plan = { status: r.status, ok: r.ok, respuesta: JSON.stringify(r.body ?? r.texto).slice(0, 400) }
      }
      return json({ ok: true, pasos, corte: corte ? `${corte.paso}: ${corte.detalle}` : null, plan })
    }

    return json({ error: `Acción desconocida: ${accion}` }, 400)
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
