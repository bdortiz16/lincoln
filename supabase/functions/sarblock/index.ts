// ════════════════════════════════════════════════════════
// sarblock — verificación de antecedentes de beneficiarios con Sarblock.
//
// QUÉ HACE
//   Reemplaza, de forma progresiva, a la función `tusdatos`. Responde las
//   MISMAS acciones que la pantalla de Beneficiarios le pide a TusDatos
//   (estado, verificar_beneficiario, verificar_pendientes,
//   recoger_pendientes, hallazgos, archivar_beneficiario) y escribe la ficha
//   con la MISMA forma y en el MISMO lugar:
//   raw_data.tusdatos.beneficiarios[documento]. Así el bloqueo del envío
//   (mouv-proxy), la insignia, el detalle, el modal KYC y Siigo siguen
//   funcionando sin cambios. La ficha lleva `proveedor: 'sarblock'` y el
//   catálogo completo de la consulta, del que sale el PDF con marca Lincoin.
//
// EL VEREDICTO
//   Sarblock solo bloquea por listas restrictivas. Encima de su resultado se
//   aplica la matriz de riesgo de Lincoin (traductor.ts → reglasLincoin):
//   proceso penal como parte pasiva, antecedentes de Policía/Procuraduría/
//   Contraloría o prensa grave también bloquean. Gana el más estricto.
//
// TRANSICIÓN
//   Arranca APAGADA (system_config.sarblock_config). Mientras esté apagada,
//   o la cuenta no esté en `soloEstosUsuarios`, la pantalla sigue usando
//   TusDatos. Las fichas que ya hizo TusDatos se siguen leyendo; no se
//   vuelve a consultar a nadie (cada consulta cuesta un crédito).
//
// LA CREDENCIAL
//   SARBLOCK_ORG_API_KEY (sb_org_…) en los secrets. Nunca sale de acá.
//
// Lo que cobra: crear un check. Leerlo, reintentar fuentes caídas y releer
// las que quedaron "en curso" es gratis.
// ════════════════════════════════════════════════════════
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { setRawPath } from '../_shared/raw-data.ts'
import { requireMfaSession, igualSeguro } from '../_shared/admin-auth.ts'
import { traeSecretoDeLaBase } from '../_shared/webhook-auth.ts'
import { ClienteSarblock, ErrorSarblock, sujetoDe, saldoScreening, claveIdempotencia, documentoInvalido } from './cliente.ts'
import { traducir, fichaLanzada, terminado, hayQueReintentar, pasoFuentePendiente, fichaIncompleta, rejuzgar, CRITERIO, consultaSinFiltroJudicial, soloTrasladoRues, PASIVA, type RuesTraslado, type Revisiones } from './traductor.ts'
import { buscar as padronBuscar, guardar as padronGuardar, anotarUso, fichaParaCuenta, docPadron, tipoPadron } from './padron.ts'
import * as R from './risk.ts'
import { normDoc } from '../_shared/cupos.ts'
import { equipoPermite } from '../_shared/equipo.ts'
import { razonSocialPorNit, matriculaVigentePorNit } from '../_shared/rues.ts'
import { reclamarCandado, soltarCandado } from '../_shared/candado.ts'
import * as K from './cartera.ts'
import { aprobacionEnCursoCaida, aprobacionVigente } from '../_shared/aprobacion-aml.ts'
import { pasaConFuentePendiente } from '../_shared/fuente-pendiente.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const SB_KEY = Deno.env.get('SARBLOCK_ORG_API_KEY') ?? ''
const db = createClient(SUPABASE_URL, SERVICE_KEY)

// ── Callback de Sarblock ────────────────────────────────────────────────
// Recomendación de Sarblock (12 nov): en vez de sondear cada check, que
// ellos avisen cuando termina (docs: guides/callbacks). Solo se pide si el
// secreto de firma está configurado (Sarblock → Organización → API →
// Signing secret, y aquí SARBLOCK_CALLBACK_SECRET). El barrido sigue de
// respaldo: un aviso se puede perder.
const CB_SECRETO = Deno.env.get('SARBLOCK_CALLBACK_SECRET') ?? ''
const CB_SECRETO_ANTERIOR = Deno.env.get('SARBLOCK_CALLBACK_SECRET_ANTERIOR') ?? ''
// Umbral de Rama Judicial que se le pide a Sarblock (ver cliente.crearCheck).
// SARBLOCK_MIN_JUDICIAL_SCORE lo cambia sin tocar código; sin ella, 0.7.
const MIN_JUDICIAL_SCORE = (() => {
  const v = Number(Deno.env.get('SARBLOCK_MIN_JUDICIAL_SCORE') ?? '0.7')
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.7
})()
const callbackUrl = (): string | undefined => CB_SECRETO && SUPABASE_URL ? `${SUPABASE_URL}/functions/v1/sarblock` : undefined

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-secret',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

// ── Configuración ───────────────────────────────────────────────────────
const CONFIG_KEY = 'sarblock_config'
type Config = {
  activo: boolean
  // Ids de cuentas en la prueba. Vacío = todas.
  soloEstosUsuarios: string[]
  // Las mismas perillas que lee mouv-proxy para el riesgo medio.
  bloquear: boolean
  soloBloquearAlto: boolean
  // Consultas PAGADAS por cuenta y por día.
  topeDiario: number
}
const POR_DEFECTO: Config = { activo: false, soloEstosUsuarios: [], bloquear: true, soloBloquearAlto: false, topeDiario: 200 }

async function leerConfig(): Promise<Config> {
  try {
    const { data } = await db.from('system_config').select('value').eq('key', CONFIG_KEY).maybeSingle()
    return data?.value ? { ...POR_DEFECTO, ...JSON.parse(data.value) } : POR_DEFECTO
  } catch { return POR_DEFECTO }
}
const enLaPrueba = (c: Config, uid: string) => !c.soloEstosUsuarios?.length || c.soloEstosUsuarios.includes(uid)

async function auditar(action: string, metadata: Record<string, unknown>) {
  try { await db.from('audit_log').insert({ action, metadata }) } catch { /* nunca frena la consulta */ }
}

// ── Quién llama ─────────────────────────────────────────────────────────
type Yo = { userId: string | null; esAdmin: boolean; servicio?: boolean; mfaFalta?: string | null }
async function quienLlama(req: Request): Promise<Yo> {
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
    // Admin solo con la sesión que pasó el 2FA. Sin esto, en su propia cuenta
    // un admin con solo la contraseña se saltaba el "solo beneficiarios
    // inscritos" y el tope diario (consultas pagadas por Lincoin).
    const mfa = await requireMfaSession(db, req, user.id)
    return { userId: user.id, esAdmin: !mfa, mfaFalta: mfa }
  } catch { return { userId: null, esAdmin: false } }
}
// Las acciones de administración exigen la sesión con segundo factor, igual
// que admin-data y tusdatos.
async function exigirAdmin(req: Request, yo: Yo): Promise<Response | null> {
  if (!yo.esAdmin) return yo.mfaFalta ? json({ error: yo.mfaFalta }, 403) : json({ error: 'No autorizado' }, 401)
  if (yo.servicio) return null
  const mfa = await requireMfaSession(db, req, yo.userId)
  return mfa ? json({ error: mfa }, 403) : null
}

// Actuar sobre la cuenta `uid`. La propia, sin más. La de OTRO, solo un admin
// de Cumplimiento con la sesión que pasó el 2FA (o el servidor). Antes bastaba
// ser admin: con solo la contraseña de un miembro de Cumplimiento se leían las
// fichas AML de cualquier cliente, se lanzaban consultas pagadas a su nombre
// y se le gastaban sus consultas de Risk.
async function sobreCuenta(req: Request, yo: Yo, uid: string): Promise<Response | null> {
  if (!uid) return json({ error: 'No autorizado' }, 401)
  if (yo.userId && yo.userId === uid) return null
  return await exigirAdmin(req, yo)
}

// Las consultas de Risk se idempotentan por día (la clave del check lleva la
// fecha UTC): un "en curso" de HOY es el mismo check, por viejo que sea.
const inicioDelDiaUtc = () => `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`

// ── La ficha ────────────────────────────────────────────────────────────
async function leerRaw(uid: string): Promise<any> {
  const { data } = await db.from('users').select('raw_data').eq('id', uid).single()
  return (data as any)?.raw_data ?? {}
}
// Solo ESTE beneficiario, en su ruta y bajo bloqueo de fila.
async function guardarFicha(uid: string, doc: string, ficha: Record<string, unknown>) {
  if (!uid || !doc) return
  await setRawPath(db, uid, ['tusdatos', 'beneficiarios', doc], ficha, false)
}
const soloDigitos = (s: unknown) => String(s ?? '').replace(/\D/g, '')
// De dos fichas del MISMO documento (un NIT: la de TusDatos quedó por el
// número con DV, la de Sarblock va por los 9 dígitos base), la que manda:
// la vigente; si las dos lo están, la más reciente. Antes mandaba siempre la
// del número exacto, y una ficha vieja tapaba a la nueva.
const vigenteF = (f: any) => !!f && f.estado !== 'archivado'
const fichaQueManda = (a: any, b: any) =>
  vigenteF(a) && vigenteF(b) ? ((Date.parse(String(b.at ?? '')) || 0) > (Date.parse(String(a.at ?? '')) || 0) ? b : a)
    : vigenteF(a) ? a : vigenteF(b) ? b : (a ?? b)
// ¿Es el mismo nombre escrito? (sin tildes, mayúsculas ni signos). Ojo: esto
// no decide si el nombre corresponde al documento —eso es compararNombres—,
// solo si el cliente escribió lo mismo que la ficha ya tiene.
// La sigla societaria tampoco cuenta: "CONSTRUCTORA X" y "CONSTRUCTORA X
// S.A.S" son el mismo nombre escrito. Con dos contactos del mismo NIT, uno
// con sigla y otro sin ella, cada llamada rejuzgaba la ficha con el otro
// nombre: el 12 nov se reescribió cada 15 s durante horas.
const SIGLA_FINAL = /(?:\s+(?:S\s?A\s?S|S\s?A|LTDA|S\s?EN\s?C(?:\s?S)?|E\s?S\s?P|BIC|Y\s?CIA))+$/
const claveNombre = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().replace(SIGLA_FINAL, '').trim()
const mismoNombre = (a: unknown, b: unknown) => claveNombre(a) === claveNombre(b)

// Solo de SUS beneficiarios inscritos se pueden pedir antecedentes desde la
// cuenta del cliente: sin esto, cualquiera averiguaba de quién es un
// documento (y gastaba créditos) con solo escribirlo.
function docEnContactos(raw: any, documento: string): boolean {
  const d = soloDigitos(documento)
  if (!d) return false
  const contactos: any[] = Array.isArray(raw?.mouvContacts) ? raw.mouvContacts : []
  return contactos.some((x: any) => {
    const c = soloDigitos(x?.docNumber)
    return !!c && (c === d || c.slice(0, -1) === d || d.slice(0, -1) === c)
  })
}

// Lo que ve el cliente: la decisión de cumplimiento resuelta, sin las notas
// internas de quién decidió y por qué.
function verFicha(f: any, esAdmin: boolean, soloBloquearAlto = false) {
  if (!f || typeof f !== 'object') return f
  const { decisionManual, historialDecisiones, ...resto } = f
  return { ...resto, aprobadoManual: aprobacionVigente(f), pasaParcial: pasaConFuentePendiente(f, { soloBloquearAlto }), ...(esAdmin ? { decisionManual, historialDecisiones } : {}) }
}
// Una consulta NUEVA conserva la decisión de cumplimiento anterior: si el
// veredicto no cambió, la aprobación sigue valiendo (aprobacionVigente).
// Lo que Cumplimiento ya decidió de los procesos penales de un documento
// (matriz v4). Vive en el padrón: es sobre la persona, no sobre una cuenta.
async function revisionesDelPadron(tipo: unknown, doc: unknown): Promise<Revisiones | null> {
  try {
    const t = tipoPadron(String(tipo ?? 'CC'))
    const d = docPadron(String(doc ?? ''), t)
    if (!d) return null
    const { data } = await db.from('risk_registry').select('revisiones:ficha->revisionesPenales').eq('doc_type', t).eq('doc_number', d).maybeSingle()
    const r = (data as any)?.revisiones
    return r && typeof r === 'object' && Object.keys(r).length ? r as Revisiones : null
  } catch { return null }
}

// Vuelve a juzgar con la matriz vigente (y las revisiones del padrón) TODO
// lo guardado de un documento: el padrón, las consultas de Lincoin Risk y la
// ficha de beneficiario de cada cuenta que lo tiene. La ficha del
// beneficiario es la que lee mouv-proxy para dejar salir o frenar un envío:
// sin esto, un cambio de matriz o de revisión no llegaba a los envíos.
async function rejuzgarDocumento(tipo: string, doc: string, revisiones?: Revisiones | null): Promise<{ categoria: string | null; operable: boolean | null; cuentas: number } | null> {
  const { data: fila } = await db.from('risk_registry').select('ficha, empresas').eq('doc_type', tipo).eq('doc_number', doc).maybeSingle()
  const f = (fila as any)?.ficha
  if (!f?.sarblock?.catalog) return null
  const revs = revisiones === undefined ? (f.revisionesPenales ?? null) : revisiones
  const nueva = rejuzgar({ ...f, revisionesPenales: revs }, { documento: doc, tipoDocumento: tipo })
  if (!nueva) return null
  const ahora = new Date().toISOString()
  const { nombreInscrito: _n, decisionManual: _d, historialDecisiones: _h, ...fichaPadron } = nueva as any
  if (!revs || !Object.keys(revs).length) delete fichaPadron.revisionesPenales
  await db.from('risk_registry').update({
    ficha: fichaPadron, categoria: nueva.categoria ?? null, operable: nueva.operable ?? null,
    altos: nueva.altos ?? 0, medios: nueva.medios ?? 0, bajos: nueva.bajos ?? 0,
    hallazgos: nueva.hallazgos ?? [], codigos: nueva.codigos ?? [], criterio: nueva.criterio ?? null, actualizado_at: ahora,
  }).eq('doc_type', tipo).eq('doc_number', doc)
  // Consultas de Lincoin Risk de ese documento (cada una con el nombre que
  // escribió su cuenta).
  const { data: cons } = await db.from('risk_consultas').select('id, documento, tipo_documento, nombre_escrito, ficha')
    .eq('tipo_documento', tipo).eq('estado', 'lista').in('documento', Array.from(new Set([doc, String(f.documento ?? doc)])))
  for (const c of (cons ?? []) as any[]) {
    if (!c.ficha?.sarblock?.catalog) continue
    const nc = rejuzgar({ ...c.ficha, revisionesPenales: revs }, { documento: c.documento, tipoDocumento: c.tipo_documento, nombre: c.nombre_escrito ?? undefined })
    if (!nc) continue
    await db.from('risk_consultas').update({ ficha: nc, categoria: nc.categoria ?? null, operable: nc.operable ?? null, riesgos: R.tiposDeRiesgo(nc), despachos: R.despachos(nc), actualizado_at: ahora }).eq('id', c.id)
  }
  // Fichas de beneficiario de cada cuenta que usó el padrón para ese documento.
  let cuentas = 0
  for (const uid of (Array.isArray((fila as any).empresas) ? (fila as any).empresas : []).map((x: unknown) => String(x)).filter(Boolean)) {
    const benefs: Record<string, any> = (await leerRaw(uid))?.tusdatos?.beneficiarios ?? {}
    for (const [k, fb] of Object.entries(benefs)) {
      if (docPadron(k, tipo) !== doc || fb?.proveedor !== 'sarblock' || fb.estado !== 'finalizado' || !fb.sarblock?.catalog) continue
      const nb = rejuzgar({ ...fb, revisionesPenales: revs }, { documento: k, tipoDocumento: fb.tipoDocumento ?? tipo, nombre: fb.nombreInscrito })
      if (!nb) continue
      await guardarFicha(uid, k, conDecision(nb, fb))
      cuentas++
    }
  }
  return { categoria: nueva.categoria ?? null, operable: nueva.operable ?? null, cuentas }
}

const conDecision = (nueva: Record<string, unknown>, previa: any) =>
  previa?.decisionManual ? { ...nueva, decisionManual: previa.decisionManual, historialDecisiones: previa.historialDecisiones } : nueva

// ── Tope diario ─────────────────────────────────────────────────────────
async function topeAgotado(uid: string, c: Config): Promise<boolean> {
  try {
    const desde = new Date(Date.now() - 24 * 3600_000).toISOString()
    const { count, error } = await db.from('audit_log').select('id', { count: 'exact', head: true })
      .eq('action', 'sarblock.lanzado').eq('metadata->>userId', uid).gte('created_at', desde)
    if (error) return false
    return (count ?? 0) >= (Number(c.topeDiario) > 0 ? Number(c.topeDiario) : 200)
  } catch { return false }
}

// ── El cupo de Sarblock ────────────────────────────────────────────────
// Sarblock deja 60 llamadas por minuto para TODA la organización (producción
// y pruebas comparten la llave). El 2026-10-29 los sondeos automáticos de
// beneficiarios lo agotaron y las consultas que pagaba un cliente en Lincoin
// Risk fallaban con 429. Ahora:
//   · cada llamada a Sarblock queda en el log con la acción que la pidió,
//     para saber quién gasta el cupo;
//   · un 429 deja una pausa (system_config.sarblock_pausa) durante la cual
//     lo automático (sondeos, barrido, lecturas de resultado) no llama a
//     Sarblock, y el cupo queda para lo que pide una persona;
//   · la consulta de Risk espera lo que pide Sarblock y reintenta una vez.
let accionEnCurso = ''
const PAUSA_KEY = 'sarblock_pausa'
let pausa = { hasta: 0, leido: 0 }
async function pausadoHasta(): Promise<number> {
  if (Date.now() - pausa.leido < 5000) return pausa.hasta
  try {
    const { data } = await db.from('system_config').select('value').eq('key', PAUSA_KEY).maybeSingle()
    pausa = { hasta: Number(JSON.parse(String((data as any)?.value ?? '{}'))?.hasta ?? 0) || 0, leido: Date.now() }
  } catch { pausa = { ...pausa, leido: Date.now() } }
  return pausa.hasta
}
const enPausa = async () => (await pausadoHasta()) > Date.now()
async function marcarPausa(segundos: number) {
  const hasta = Date.now() + Math.min(Math.max(segundos, 5), 120) * 1000
  if (hasta <= pausa.hasta) return
  pausa = { hasta, leido: Date.now() }
  try { await db.from('system_config').upsert({ key: PAUSA_KEY, value: JSON.stringify({ hasta, por: accionEnCurso }) }, { onConflict: 'key' }) } catch { /* la pausa en memoria igual vale */ }
}
const esLimite = (e: unknown) => e instanceof ErrorSarblock && e.status === 429
const esperar = (ms: number) => new Promise(r => setTimeout(r, ms))

async function fetchContado(url: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(url, init)
  let ruta = url
  try { ruta = new URL(url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id') } catch { /* tal cual */ }
  console.log(`[sarblock] api ${init?.method ?? 'GET'} ${ruta} ${r.status} accion=${accionEnCurso}`)
  if (r.status === 429) {
    const ra = Number(r.headers.get('retry-after'))
    await marcarPausa(Number.isFinite(ra) && ra > 0 ? ra : 60)
  }
  return r
}

function cliente(): ClienteSarblock {
  if (!SB_KEY) throw new Error('Falta SARBLOCK_ORG_API_KEY en los secrets.')
  return new ClienteSarblock(SB_KEY, fetchContado)
}

// El saldo se lee antes de cada consulta de Risk. Leerlo es gratis en
// créditos pero no en cupo: se guarda un minuto (solo si alcanza).
let saldoVisto = { valor: 0, at: 0 }
async function saldoParaConsultar(sb: ClienteSarblock): Promise<number> {
  if (saldoVisto.valor > 0 && Date.now() - saldoVisto.at < 60_000) return saldoVisto.valor
  saldoVisto = { valor: saldoScreening(await sb.consumo()), at: Date.now() }
  return saldoVisto.valor
}
// Lo que pide una persona: si Sarblock está al tope, espera lo que indique
// (hasta 10 s) y reintenta una vez.
async function conCupo<T>(fn: () => Promise<T>): Promise<T> {
  const falta = (await pausadoHasta()) - Date.now()
  if (falta > 0 && falta <= 10_000) await esperar(falta)
  try { return await fn() } catch (e) {
    if (!esLimite(e)) throw e
    await esperar(Math.min(Math.max(Number((e as ErrorSarblock).retryAfter ?? 5), 1), 10) * 1000)
    return await fn()
  }
}

// ── Lanzar ──────────────────────────────────────────────────────────────
async function lanzar(uid: string, d: { documento: string; tipoDocumento: string; nombre?: string }, c: Config, esAdmin: boolean, forzar = false) {
  const sujeto = sujetoDe(d.tipoDocumento, d.documento, d.nombre)
  if (!sujeto) return { ok: false, motivo: 'Tipo de documento no soportado, o empresa sin razón social.' }
  const doc = sujeto.idNumber
  const raw = await leerRaw(uid)
  const previa = raw?.tusdatos?.beneficiarios?.[doc]
  // RECONSULTA FORZADA (solo Cumplimiento, solo identidad sin validar).
  // 9 nov: Sarblock devolvió NOT_FOUND con el nombre oficial lleno. Para
  // volver a preguntar no había camino: la ficha terminada, el padrón (90
  // días) y la clave de idempotencia del día devolvían siempre el mismo
  // resultado. Se limita a 'sin_validar' porque cada una se paga y es el
  // único caso en que otra consulta puede dar algo distinto (la fuente de
  // identidad pudo fallar esa vez).
  // 18 nov: también una ficha terminada de la época de TusDatos. Su reporte
  // vence y solo guardó el resumen (sin el detalle fuente por fuente), así
  // que Cumplimiento no tenía cómo sustentar el veredicto. La pide un admin
  // desde Lincoin Risk, sabiendo que se paga una consulta.
  // 26 nov: también una consulta de Sarblock anterior al filtro de homónimos
  // de la Rama Judicial que trae procesos (consultaSinFiltroJudicial): la
  // nueva sale con minJudicialScore y los procesos de otras personas ya no
  // aparecen. Se paga, y solo la pide un admin.
  const tusdatosVieja = previa?.estado === 'finalizado' && previa?.proveedor !== 'sarblock'
  const sinFiltroJudicial = consultaSinFiltroJudicial(previa)
  const forzada = forzar && esAdmin && previa?.estado === 'finalizado' && (previa?.categoria === 'sin_validar' || tusdatosVieja || sinFiltroJudicial)
  if (forzar && !forzada) return { ok: false, motivo: 'Solo se puede volver a consultar un beneficiario con la identidad sin validar, con una consulta vieja sin detalle, o con una consulta anterior al 18 nov que trae procesos de la Rama Judicial.' }
  if (forzada) await auditar('sarblock.reconsulta_forzada', { userId: uid, documento: doc, identidadAnterior: previa?.sarblock?.identity ?? null, motivo: previa?.categoria === 'sin_validar' ? 'sin_validar' : tusdatosVieja ? 'tusdatos' : 'sin_filtro_judicial', categoriaAnterior: previa?.categoria ?? null })
  // Documento que Sarblock rechaza seguro (una cédula de 11 dígitos): no se
  // llama. La ficha queda en 'documento_invalido', que el envío sigue
  // frenando ("sin resultado no sale plata") pero que ya no se reintenta, y
  // la pantalla dice qué corregir en vez de "se está reintentando".
  const deTusdatos = !!previa && previa.proveedor !== 'sarblock' && previa.estado !== 'archivado'
  const invalido = documentoInvalido(d.tipoDocumento, doc)
  if (invalido && (previa?.estado !== 'finalizado' || deTusdatos)) {
    if (previa?.estado !== 'documento_invalido') {
      await guardarFicha(uid, doc, conDecision({ proveedor: 'sarblock', documento: doc, tipoDocumento: d.tipoDocumento, estado: 'documento_invalido', nombreInscrito: d.nombre, detalle: invalido, at: new Date().toISOString() }, previa))
      await auditar('sarblock.documento_invalido', { userId: uid, documento: doc, motivo: invalido })
    }
    return { ok: false, documentoInvalido: true, motivo: invalido }
  }
  // Ya consultado por Sarblock y no archivado: no se paga otra vez.
  // 'documento_invalido' se vuelve a mirar: si el rechazo fue por otra regla
  // de Sarblock, se intenta otra vez cuando alguien lo pide.
  // Una ficha de la época de TusDatos YA NO cuenta como consultada (23 nov):
  // solo Sarblock habilita envíos, así que quien la pide (el primer envío a
  // ese beneficiario, "Volver a consultar", Cumplimiento) la reverifica. Las
  // que bloquean no llegan aquí desde el envío: mouv-proxy las deja como
  // están para que el bloqueo no se pierda.
  // Un NIT: la ficha nueva va por los 9 dígitos base; la de la época de
  // TusDatos quedó por el número con DV y, si no se archiva, la pantalla, el
  // envío y la bandeja siguen leyendo el veredicto viejo.
  // `respetarBloqueo`: al REUTILIZAR la de Sarblock (sin consulta nueva) no
  // se archiva una con DV que bloquea; eso lo resuelve Cumplimiento.
  const archivarLaConDv = async (respetarBloqueo = false) => {
    const conDv = soloDigitos(d.documento)
    const vieja = conDv && conDv !== doc ? raw?.tusdatos?.beneficiarios?.[conDv] : null
    if (!vigenteF(vieja) || vieja?.proveedor === 'sarblock') return
    const bloquea = vieja.estado === 'finalizado' && (String(vieja.categoria ?? '') === 'alto' || vieja.operable === false || vieja.nombreCoincide === false || vieja.documentoVigente === false)
    if (respetarBloqueo && bloquea) return
    await guardarFicha(uid, conDv, { ...vieja, estado: 'archivado', archivadoAt: new Date().toISOString(), motivoArchivo: `reemplazada por la consulta de Sarblock del NIT ${doc}` })
    await auditar('sarblock.ficha_con_dv_archivada', { userId: uid, documento: conDv, nit: doc })
  }
  if (deTusdatos && !forzada) await auditar('sarblock.reverifica_tusdatos', { userId: uid, documento: doc, categoriaAnterior: previa?.categoria ?? null, estadoAnterior: previa?.estado ?? null })
  // El mismo número con OTRO tipo de documento es otra persona (28 dic, caso
  // Omar Castellano: quedó inscrito como cédula 4717783, que la Registraduría
  // da a otro señor, y su documento era de extranjero con ese número). La
  // ficha va por número, así que al corregir el tipo se reutilizaba la de la
  // cédula y el bloqueo con el nombre ajeno seguía. Se consulta el documento
  // nuevo (del padrón si otra cuenta ya lo consultó). Una ficha sin tipo
  // guardado (de las primeras) no cuenta como otro tipo.
  const otroTipo = !forzada && !!previa?.tipoDocumento && previa?.estado !== 'archivado' && tipoPadron(previa.tipoDocumento) !== tipoPadron(d.tipoDocumento)
  if (otroTipo) await auditar('sarblock.reconsulta_por_tipo', { userId: uid, documento: doc, antes: tipoPadron(previa.tipoDocumento), ahora: tipoPadron(d.tipoDocumento), nombreCoincideAntes: previa?.nombreCoincide ?? null })
  // 'expirado' en una ficha de Sarblock: la dejó así TusDatos, que le
  // preguntaba por el check de Sarblock y lo daba por vencido (7 dic). No es
  // un resultado: se relanza como un error. Antes se tomaba por «vigente»,
  // nada la volvía a lanzar y el envío esperaba para siempre.
  if (!forzada && !deTusdatos && !otroTipo && previa && previa.estado !== 'error' && previa.estado !== 'expirado' && previa.estado !== 'archivado' && previa.estado !== 'documento_invalido') {
    // 7 dic: un NIT con la ficha de Sarblock ya hecha (9 dígitos) y otra de
    // la época de TusDatos con el DV pegado, más reciente. El envío tomaba la
    // más reciente (la de TusDatos), pedía reverificar, aquí se reutilizaba la
    // de Sarblock sin tocar la otra, y el envío volvía a frenar: «estamos
    // actualizando la verificación» en cada intento, para siempre. Al
    // reutilizar se archiva la del DV, igual que con una consulta nueva.
    if (previa.proveedor === 'sarblock' && previa.estado === 'finalizado') await archivarLaConDv(true)
    // Se volvió a inscribir con OTRO nombre (p. ej. para corregirlo): el
    // nombre se compara otra vez contra el oficial desde la consulta ya
    // pagada, sin llamar a Sarblock. Antes la ficha quedaba con el nombre
    // viejo y el bloqueo por identidad seguía (caso Arnu, 2026-10-28).
    const nuevo = String(d.nombre ?? '').trim()
    if (nuevo && previa.proveedor === 'sarblock' && previa.estado === 'finalizado' && !mismoNombre(nuevo, previa.nombreInscrito)) {
      const r = rejuzgar(previa, { documento: doc, tipoDocumento: d.tipoDocumento, nombre: nuevo })
      if (r) {
        const ficha = { ...r, nombreInscrito: nuevo }
        await guardarFicha(uid, doc, conDecision(ficha, previa))
        await auditar('sarblock.nombre_rejuzgado', { userId: uid, documento: doc, antes: previa.nombreInscrito ?? null, ahora: nuevo, nombreCoincide: ficha.nombreCoincide ?? null, categoria: ficha.categoria, operable: ficha.operable })
        return { ok: true, documento: doc, yaExistia: true, rejuzgado: true }
      }
    }
    // Una ficha que NO se puede rejuzgar gratis —la de la época de TusDatos,
    // o una de Sarblock sin el resultado guardado— con OTRO nombre: TusDatos
    // ya no corre, así que nadie la volvía a juzgar y el bloqueo por nombre
    // quedaba para siempre aunque el cliente corrigiera el nombre (caso
    // Mexite, 2026-10-30). Se consulta de nuevo: del padrón si está, si no
    // una consulta nueva. Solo si se sabe con qué nombre se juzgó: una ficha
    // vieja sin ese dato no dispara consultas en masa.
    const reconsultar = !!nuevo && previa.estado === 'finalizado' && !!previa.nombreInscrito && !mismoNombre(nuevo, previa.nombreInscrito)
    if (!reconsultar) return { ok: true, documento: doc, yaExistia: true }
    await auditar('sarblock.reconsulta_por_nombre', { userId: uid, documento: doc, antes: previa.nombreInscrito ?? null, ahora: nuevo, proveedorAnterior: previa.proveedor ?? 'tusdatos' })
  }
  // Lincoin Risk: otra cuenta ya consultó a esta persona en los últimos 90
  // días. Se reutiliza sin costo (y no cuenta para el tope); el nombre se
  // compara contra el oficial con lo que escribió ESTA cuenta.
  const enPadron = forzada ? null : await padronBuscar(db, d.tipoDocumento, doc)
  if (enPadron) {
    const ficha = fichaParaCuenta(enPadron.ficha, d.nombre, { documento: doc, tipoDocumento: d.tipoDocumento, dePadron: true, padronAt: enPadron.consultado_at })
    await guardarFicha(uid, doc, conDecision(ficha, previa))
    await archivarLaConDv()
    await anotarUso(db, d.tipoDocumento, doc, uid)
    await auditar('sarblock.reutilizado', { userId: uid, documento: doc, categoria: ficha.categoria })
    await alCerrarAml(uid, doc, ficha)
    return { ok: true, documento: doc, reutilizado: true }
  }
  if (!esAdmin && await topeAgotado(uid, c)) return { ok: false, tope: true, motivo: 'Llegaste al máximo de verificaciones por hoy. Las que faltan se completan mañana.' }
  try {
    // La clave es por día: forzada, con la del día Sarblock devolvería el
    // mismo check de esta mañana. Se le agrega el momento.
    const clave = claveIdempotencia(uid, doc, new Date(), d.tipoDocumento)
    const idem = forzada ? `${clave}-f${Date.now().toString(36)}` : clave
    // 30 dic: con el cupo lleno, el lanzamiento chocaba con el 429 y la ficha
    // quedaba en error («sin resultado») 5 min. conCupo espera hasta 10 s y
    // reintenta una vez, como lo que pide una persona.
    const r = await conCupo(() => cliente().crearCheck({ purpose: 'beneficiary', subject: sujeto, idempotencia: idem, callbackUrl: callbackUrl(), minJudicialScore: MIN_JUDICIAL_SCORE }))
    await guardarFicha(uid, doc, conDecision({ ...fichaLanzada({ documento: doc, tipoDocumento: d.tipoDocumento, nombre: d.nombre, checkId: r.id }) }, previa))
    await archivarLaConDv()
    await auditar('sarblock.lanzado', { userId: uid, documento: doc, checkId: r.id })
    return { ok: true, documento: doc, checkId: r.id }
  } catch (e) {
    const motivo = e instanceof ErrorSarblock ? `${e.tipo}: ${e.message}` : String((e as Error)?.message ?? e)
    // INVALID_INPUT es un dato mal inscrito: no se arregla esperando. Antes
    // quedaba en 'error' y se reintentaba ocho veces, todas iguales.
    if (e instanceof ErrorSarblock && e.tipo === 'INVALID_INPUT') {
      const texto = `${e.message}. Borra el beneficiario e inscríbelo con los datos correctos.`
      await guardarFicha(uid, doc, conDecision({ proveedor: 'sarblock', documento: doc, tipoDocumento: d.tipoDocumento, estado: 'documento_invalido', nombreInscrito: d.nombre, detalle: texto.slice(0, 300), at: new Date().toISOString() }, previa))
      await auditar('sarblock.lanzamiento_fallido', { userId: uid, documento: doc, motivo: motivo.slice(0, 300) })
      return { ok: false, documentoInvalido: true, motivo: texto }
    }
    // La ficha queda en error: "sin resultado no sale plata" la sigue
    // frenando en mouv-proxy, y el siguiente barrido la puede relanzar.
    // Se cuentan los intentos: verificar_pendientes la relanza con espera
    // creciente, y desde el octavo la pantalla dice "en revisión".
    // Un 429 no es culpa del beneficiario: no cuenta como intento y se
    // relanza a los 30 s (ver errorVencido en verificar_pendientes).
    const limite = esLimite(e)
    const intentos = (previa?.estado === 'error' ? Number(previa.intentos ?? 0) : 0) + (limite ? 0 : 1)
    await guardarFicha(uid, doc, conDecision({ proveedor: 'sarblock', documento: doc, tipoDocumento: d.tipoDocumento, estado: 'error', nombreInscrito: d.nombre, detalle: motivo.slice(0, 300), intentos, ...(limite ? { porLimite: true } : {}), at: new Date().toISOString() }, previa))
    await auditar('sarblock.lanzamiento_fallido', { userId: uid, documento: doc, motivo: motivo.slice(0, 300) })
    return { ok: false, motivo }
  }
}

// Reintento de una ficha con fuentes pendientes. Primero el retry GRATIS del
// mismo check; si Sarblock no lo permite (409: nada reintentable o los tres
// lotes gastados), una consulta NUEVA, que gasta un crédito (autorizado por
// Lincoin el 12 nov), hasta `maxRelanzar` por ficha. Lo usan el barrido y el
// botón "Reintentar" de la bandeja.
async function reintentarFuente(uid: string, doc: string, f: any, maxRelanzar: number, por: string | null = null): Promise<'limite' | 'reintento' | 'relanzada' | 'sin_cambio'> {
  const ahora = new Date().toISOString()
  const n = Number(f.reintentosFuente ?? 0) + 1
  let error: string | null = null
  let noElegible = false
  try { await cliente().reintentarFuentes(f.jobid) } catch (e) {
    if (e instanceof ErrorSarblock && e.status === 429) return 'limite'
    error = String((e as Error)?.message ?? e).slice(0, 300)
    noElegible = (e instanceof ErrorSarblock && e.status === 409) || /no hay fuentes elegibles/i.test(error)
  }
  const relanzadas = Number(f.relanzamientosFuente ?? 0)
  if (noElegible && relanzadas < maxRelanzar) {
    const sujeto = sujetoDe(f.tipoDocumento, doc, f.nombreInscrito)
    if (sujeto) {
      try {
        // Con la clave del día Sarblock devolvería el mismo check.
        const r = await cliente().crearCheck({ purpose: 'beneficiary', subject: sujeto, idempotencia: `${claveIdempotencia(uid, doc, new Date(), f.tipoDocumento)}-r${Date.now().toString(36)}`, callbackUrl: callbackUrl(), minJudicialScore: MIN_JUDICIAL_SCORE })
        await guardarFicha(uid, doc, conDecision({ ...fichaLanzada({ documento: doc, tipoDocumento: f.tipoDocumento, nombre: f.nombreInscrito, checkId: r.id }), relanzamientosFuente: relanzadas + 1 }, f))
        await auditar('sarblock.relanzado_por_fuente', { userId: uid, documento: doc, checkAnterior: f.jobid, checkId: r.id, relanzamiento: relanzadas + 1, por })
        return 'relanzada'
      } catch (e) {
        if (e instanceof ErrorSarblock && e.status === 429) return 'limite'
        await auditar('sarblock.relanzado_por_fuente_fallido', { userId: uid, documento: doc, checkAnterior: f.jobid, motivo: String((e as Error)?.message ?? e).slice(0, 300), por })
      }
    }
  }
  await guardarFicha(uid, doc, { ...f, reintentoFuenteAt: ahora, reintentosFuente: n })
  await auditar('sarblock.reintento_fuente', { userId: uid, documento: doc, checkId: f.jobid, intento: n, error, por })
  return error ? 'sin_cambio' : 'reintento'
}

// ── Volver al resultado anterior ────────────────────────────────────────
// 23 nov: una ficha cerrada con solo la Contraloría pendiente se relanzó
// desde Cumplimiento (consulta nueva, un crédito) y Sarblock tardó más de
// media hora en cerrarla. Mientras tanto la ficha estaba «en curso» y no se
// podía aprobar, aunque el resultado anterior ya estaba completo salvo esa
// fuente y Cumplimiento la había verificado a mano.
// Esto trae ESE resultado anterior desde Sarblock (no lo escribe nadie a
// mano), lo deja como el vigente y deja el registro. La consulta nueva se
// abandona: su aviso ya no coincide con la ficha y no la pisa.
async function checkAnteriorDe(uid: string, doc: string, checkActual: string): Promise<string | null> {
  const { data } = await db.from('audit_log').select('metadata').eq('action', 'sarblock.relanzado_por_fuente')
    .eq('metadata->>userId', uid).eq('metadata->>documento', doc).eq('metadata->>checkId', checkActual)
    .order('created_at', { ascending: false }).limit(1)
  const anterior = String((data?.[0] as any)?.metadata?.checkAnterior ?? '')
  return anterior || null
}
async function usarCheckAnterior(uid: string, doc: string, f: any, por: string | null): Promise<{ ok: boolean; motivo?: string }> {
  const anterior = await checkAnteriorDe(uid, doc, String(f.jobid ?? ''))
  if (!anterior) return { ok: false, motivo: 'Esta consulta no reemplazó a otra: no hay resultado anterior al cual volver.' }
  let check: any
  try { check = await cliente().leerCheck(anterior) } catch (e) {
    if (e instanceof ErrorSarblock && e.status === 429) return { ok: false, motivo: 'Sarblock está al límite de consultas. Intenta en un minuto.' }
    return { ok: false, motivo: 'No se pudo leer el resultado anterior en Sarblock.' }
  }
  if (!terminado(check) || String(check?.status ?? '') !== 'COMPLETED') return { ok: false, motivo: 'El resultado anterior no está completo en Sarblock.' }
  const ruesTraslado = await trasladoVigente(check, f.tipoDocumento, doc)
  const revisionesPenales = f.revisionesPenales ?? await revisionesDelPadron(f.tipoDocumento, doc)
  const nueva = { ...traducir(check, { documento: doc, tipoDocumento: f.tipoDocumento, nombre: f.nombreInscrito, ruesTraslado, revisionesPenales }),
    lanzadoAt: f.lanzadoAt,
    // Con el tope de consultas nuevas lleno: el barrido sigue pidiendo gratis
    // la fuente que falta, pero no vuelve a relanzar (y a dejarla en curso).
    relanzamientosFuente: Math.max(Number(f.relanzamientosFuente ?? 0), MAX_RELANZAMIENTOS_FUENTE),
    checkDescartado: String(f.jobid ?? ''), restauradoAt: new Date().toISOString(), restauradoPor: por }
  await guardarFicha(uid, doc, conDecision(nueva, f))
  await auditar('sarblock.check_anterior_restaurado', { por, userId: uid, documento: doc, checkId: anterior, checkDescartado: f.jobid ?? null, categoria: nueva.categoria, operable: nueva.operable })
  return { ok: true }
}

// ── Recoger ─────────────────────────────────────────────────────────────
const MAX_REINTENTOS = 3
const MAX_RELANZAMIENTOS_FUENTE = 2
// Reintentos AUTOMÁTICOS de una fuente pendiente por ficha (uno cada 20 min:
// unas 2 h). Antes no tenían tope: el 22 dic, 102 reintentos en 3 h de fichas
// del día anterior gastaban el cupo de llamadas de Sarblock y las consultas
// nuevas no se alcanzaban a leer. Pasado el tope queda «FUENTE PENDIENTE» en
// la bandeja y decide Cumplimiento (a mano sí se puede seguir reintentando).
const MAX_REINTENTOS_FUENTE_AUTO = 6
// ¿Al check todavía le falta alguna fuente? La misma regla de fichaIncompleta,
// sobre lo que Sarblock acaba de devolver.
const checkIncompleto = (check: any) =>
  fichaIncompleta({ proveedor: 'sarblock', estado: 'finalizado', sarblock: { catalog: check?.catalog, aggregateOutcome: check?.aggregateOutcome } })
// JSON con las llaves en orden, para comparar sin que importe el orden.
const estable = (v: unknown): string => JSON.stringify(v, (_k, x) =>
  x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : x)
// soloCheck: lo pide el callback de Sarblock para UN check — se lee ya,
// aunque le tocara esperar, y no se recorre nada más (Sarblock corta a 8 s).
// manual: lo pide una persona (el botón «Revisar si ya terminó») o el aviso
// de Sarblock por ese check. No espera la pausa: la pausa existe justo para
// guardarle el cupo a lo que pide una persona. Antes la respetaba y la
// pantalla decía «Sarblock todavía está consultando» sin haber leído nada
// (22 dic, NIT 901629491: el check terminó a los 65 s y ocho intentos a
// mano en una hora no lo cerraron).
async function recoger(uid: string, soloCheck?: string, manual = false) {
  // En pausa por el cupo, lo automático espera a la próxima vuelta.
  if (!manual && await enPausa()) return { ok: true, cerrados: 0, reintentados: 0, pausado: true }
  const raw = await leerRaw(uid)
  const fichas: Record<string, any> = raw?.tusdatos?.beneficiarios ?? {}
  let cerrados = 0, reintentados = 0, limitado = false
  const limite429 = async (doc: string, f: any) => {
    limitado = true
    await auditar('sarblock.limite_429', { userId: uid, documento: doc, checkId: f?.jobid ?? null, accion: accionEnCurso || null, manual })
  }
  // Primero las consultas EN CURSO (lo que el cliente está esperando para
  // enviar), después las cerradas con una fuente pendiente. Antes iban en el
  // orden de la ficha: las viejas primero gastaban el cupo con reintentos y,
  // al llegar a las nuevas, Sarblock respondía 429 y no se leían (22 dic).
  const orden = (f: any) => String(f?.estado ?? '') === 'procesando' ? 0 : 1
  for (const [doc, f] of Object.entries(fichas).sort(([, a], [, b]) => orden(a) - orden(b))) {
    if (soloCheck && String(f?.jobid ?? '') !== soloCheck) continue
    // Una ficha juzgada con una versión anterior de la matriz se vuelve a
    // juzgar con la vigente, desde lo que ya se pagó: gratis y sin esperar.
    if (f?.proveedor === 'sarblock' && f.estado === 'finalizado' && f.criterio !== CRITERIO && f.sarblock?.catalog) {
      const nueva = rejuzgar(f, { documento: doc, tipoDocumento: f.tipoDocumento, nombre: f.nombreInscrito })
      if (nueva) {
        await guardarFicha(uid, doc, conDecision(nueva, f))
        await auditar('sarblock.rejuzgado', { userId: uid, documento: doc, de: f.criterio ?? null, a: CRITERIO, categoria: nueva.categoria, operable: nueva.operable })
        cerrados++
      }
      continue
    }
    // Lo que sigue procesando, y lo que se cerró con fuentes que Sarblock
    // todavía esperaba (el mismo check se completa solo; leerlo es gratis).
    const paso0 = pasoFuentePendiente(f)
    const paso = soloCheck && paso0 ? 'leer' : paso0
    const enCursoAun = paso !== null
    if (f?.proveedor !== 'sarblock' || !f.jobid || (f.estado !== 'procesando' && !enCursoAun)) continue
    if (paso === 'esperar') continue
    // Antes de pedir otra vez una fuente, se LEE el check: casi siempre la
    // fuente ya respondió sola (Sarblock, 22 dic: «con volver a consultarlos
    // por GET verán el resultado actualizado, sin relanzarlos»). Si ya está
    // completo se cierra con eso; solo si sigue faltando se reintenta.
    let leido: any = null
    if (paso === 'reintentar') {
      try { leido = await cliente().leerCheck(f.jobid) } catch (e) {
        if (esLimite(e)) { await limite429(doc, f); break }
      }
      if (!(leido && terminado(leido) && !checkIncompleto(leido))) {
        if (Number(f.reintentosFuente ?? 0) >= MAX_REINTENTOS_FUENTE_AUTO) continue
        const r = await reintentarFuente(uid, doc, f, MAX_RELANZAMIENTOS_FUENTE)
        if (r === 'limite') { await limite429(doc, f); break }
        reintentados++
        continue
      }
    }
    try {
      const sb = cliente()
      const check = leido ?? await sb.leerCheck(f.jobid)
      if (!terminado(check)) continue
      const n = Number(f.sarblockReintentos ?? 0)
      if (!enCursoAun && hayQueReintentar(check) && n < MAX_REINTENTOS) {
        await sb.reintentarFuentes(f.jobid)
        await guardarFicha(uid, doc, { ...f, sarblockReintentos: n + 1 })
        reintentados++
        continue
      }
      // Se compara con llaves ordenadas: la ficha guardada vuelve de la base
      // (jsonb) con las llaves de cada objeto reordenadas, y comparando el
      // texto tal cual nunca daba igual. Cada lectura reescribía la ficha y
      // el padrón (visto el 2026-10-28: 555 escrituras en 6 h, dos fichas).
      if (enCursoAun && check.aggregateOutcome === f.sarblock?.aggregateOutcome && estable(check.catalog) === estable(f.sarblock?.catalog)) continue
      const ruesTraslado = terminado(check) ? await trasladoVigente(check, f.tipoDocumento, doc) : null
      // Las revisiones de Cumplimiento de sus procesos penales (matriz v4)
      // siguen valiendo con el resultado nuevo: son sobre el radicado.
      const revisionesPenales = f.revisionesPenales ?? await revisionesDelPadron(f.tipoDocumento, doc)
      const nueva = { ...traducir(check, { documento: doc, tipoDocumento: f.tipoDocumento, nombre: f.nombreInscrito, ruesTraslado, revisionesPenales }), lanzadoAt: f.lanzadoAt, ...(n ? { sarblockReintentos: n } : {}),
        // Se conserva cuántas consultas pagas se lanzaron por la fuente: sin
        // esto el tope se borraba al cerrar y se relanzaba sin fin.
        ...(f.relanzamientosFuente ? { relanzamientosFuente: f.relanzamientosFuente } : {}) }
      const conDec = conDecision(nueva, f)
      await guardarFicha(uid, doc, conDec)
      // Aprobada con la consulta en curso y el resultado la tumbó (riesgo
      // alto o identidad): queda en auditoría y el caso vuelve a la bandeja.
      if (aprobacionEnCursoCaida(conDec)) {
        await auditar('sarblock.aprobacion_en_curso_caida', { userId: uid, documento: doc, checkId: f.jobid, categoria: nueva.categoria ?? null, nombreCoincide: (nueva as any).nombreCoincide ?? null, aprobadoPor: f.decisionManual?.por ?? null })
      }
      // Al padrón: este crédito ya se pagó, que no lo pague nadie más.
      await padronGuardar(db, f.tipoDocumento, doc, nueva, uid, 'sarblock')
      await auditar('sarblock.consulta', { userId: uid, documento: doc, checkId: f.jobid, categoria: nueva.categoria, operable: nueva.operable, criterio: nueva.criterio })
      await alCerrarAml(uid, doc, nueva)
      cerrados++
    } catch (e) {
      // Sarblock limitó las llamadas (429): la próxima vuelta. Queda en
      // auditoría: antes se cortaba sin rastro y no se sabía cuántas veces
      // el límite frenaba la lectura de resultados.
      if (esLimite(e)) { await limite429(doc, f); break }
      await auditar('sarblock.lectura_fallida', { userId: uid, documento: doc, motivo: String((e as Error)?.message ?? e).slice(0, 300) })
    }
  }
  return { ok: true, cerrados, reintentados, ...(limitado ? { limitado: true } : {}) }
}

// ── Cartera en Sarblock (cartera.ts) ────────────────────────────────────
// Empresas como clientes y sus beneficiarios bajo cada una. Nada de esto
// frena la AML: si falla, queda anotado y la próxima vuelta lo reintenta.
let cfgCartera = { valor: K.POR_DEFECTO_CARTERA, leido: 0 }
async function configCartera(): Promise<K.ConfigCartera> {
  if (Date.now() - cfgCartera.leido < 30_000) return cfgCartera.valor
  cfgCartera = { valor: await K.leerConfigCartera(db), leido: Date.now() }
  return cfgCartera.valor
}
async function cuentaCartera(uid: string): Promise<any> {
  const { data } = await db.from('users').select(K.COLS_CUENTA).eq('id', uid).maybeSingle()
  return data
}
// Una AML terminada: si la empresa ya es cliente en Sarblock, el
// beneficiario queda bajo ella.
async function alCerrarAml(uid: string, doc: string, ficha: any) {
  try {
    const c = await configCartera()
    if (!c.activo || !c.beneficiarios || await enPausa()) return
    const u = await cuentaCartera(uid)
    const k = u?.sb?.kyc
    if (!K.clienteListo(k)) return
    const reg = await K.registrarBeneficiario(cliente(), db, uid, k.customerId, doc, ficha, u?.sb?.beneficiarios?.[doc])
    if (reg) await auditar(reg.id ? 'sarblock.cartera_beneficiario' : 'sarblock.cartera_beneficiario_fallido', { userId: uid, documento: doc, beneficiarioId: reg.id ?? null, error: reg.error ?? null })
  } catch (e) { console.warn('[sarblock] cartera beneficiario', String((e as Error)?.message ?? e)) }
}
// Una consulta de Risk terminada: el consultado queda como cliente en
// Sarblock. Nunca frena la consulta ni lanza otro screening.
async function alCerrarRisk(fila: any, ficha: any) {
  try {
    const c = await configCartera()
    if (!c.activo || !c.risk || !fila || await enPausa()) return
    const reg = await K.registrarClienteRisk(cliente(), db, fila, ficha)
    if (reg) await auditar(reg.id ? 'sarblock.cartera_risk' : 'sarblock.cartera_risk_fallido', { userId: fila.user_id, consultaId: fila.id, documento: fila.documento, clienteId: reg.id ?? null, existia: reg.existia ?? false, error: reg.error ?? null })
  } catch (e) { console.warn('[sarblock] cartera risk', String((e as Error)?.message ?? e)) }
}
// Una cuenta: avanza su alta (y la paga si `pagar`) y registra sus
// beneficiarios pendientes, hasta `maxBenef`.
async function carteraCuenta(uid: string, pagar: boolean, maxBenef = 25) {
  const sb = cliente()
  const u = await cuentaCartera(uid)
  if (!u) return { ok: false, motivo: 'No existe la cuenta.' }
  const tenia = !!(u.sb?.kyc?.checkId || u.sb?.kyc?.customerId)
  const k: any = await K.altaCliente(sb, db, uid, u, pagar)
  if ('motivo' in k) return { ok: false, motivo: k.motivo }
  if (!tenia) await auditar('sarblock.cartera_alta', { userId: uid, checkId: k.checkId ?? null, fase: k.fase })
  let registrados = 0, fallidos = 0
  if (K.clienteListo(k)) {
    const raw = await leerRaw(uid)
    const fichas = raw?.tusdatos?.beneficiarios ?? {}
    const regs = raw?.sarblock?.beneficiarios ?? {}
    for (const doc of K.beneficiariosPendientes(fichas, regs).slice(0, maxBenef)) {
      const r = await K.registrarBeneficiario(sb, db, uid, k.customerId, doc, fichas[doc], regs[doc])
      if (r?.id) registrados++; else if (r) fallidos++
    }
    if (registrados || fallidos) await auditar('sarblock.cartera_beneficiarios', { userId: uid, registrados, fallidos })
  }
  return { ok: true, fase: k.fase, customerId: k.customerId ?? null, error: k.error ?? null, registrados, fallidos }
}
// En el barrido: avanza lo que está en curso (gratis), da de alta las
// cuentas nuevas si la alta automática está encendida (paga) y registra
// beneficiarios pendientes. Con tope de tiempo y de cuentas.
async function carteraVuelta(hastaMs: number) {
  const c = await configCartera()
  if (!c.activo || await enPausa()) return { omitido: true }
  let avanzadas = 0, altas = 0
  // Solo las que esperan su screening (o cuya alta falló después de
  // pagarlo): el resto ya es cliente y sus beneficiarios nuevos entran al
  // cerrar su AML (alCerrarAml). Sarblock deja 60 llamadas por minuto para
  // toda la organización: no se relee la cartera entera en cada vuelta.
  const { data: enCurso } = await db.from('users').select('id')
    .in('raw_data->sarblock->kyc->>fase', ['screening', 'error']).is('raw_data->sarblock->kyc->>customerId', null)
    .in('role', K.ROLES_CLIENTE).limit(10)
  for (const u of (enCurso ?? []) as any[]) {
    if (Date.now() > hastaMs) break
    try { await carteraCuenta(u.id, false, c.beneficiarios ? 10 : 0); avanzadas++ } catch (e) { if (esLimite(e)) break }
  }
  if (c.altaAutomatica && c.altaDesde) {
    const { data: nuevas } = await db.from('users').select('id').in('role', K.ROLES_CLIENTE).in('kyc_status', K.KYC_VERIFICADO)
      .gte('created_at', c.altaDesde).is('raw_data->sarblock->kyc', null).limit(5)
    for (const u of (nuevas ?? []) as any[]) {
      if (Date.now() > hastaMs) break
      try { if ((await carteraCuenta(u.id, true)).ok) altas++ } catch (e) { if (esLimite(e)) break }
    }
  }
  return { avanzadas, altas }
}

// ── Lincoin Risk prepago ────────────────────────────────────────────────
// La empresa consulta a una persona o empresa sin inscribirla. Cada consulta
// usa 1 de su bolsillo, salga del padrón o de Sarblock. Si ya la consultó y
// sigue vigente, se le muestra la suya sin gastar. Todo queda en su
// historial (risk_consultas, risk_busquedas), que no se borra.
async function nombreDe(id: string | null): Promise<string | null> {
  if (!id) return null
  const { data } = await db.from('users').select('full_name, name, email').eq('id', id).maybeSingle()
  return (data as any)?.full_name || (data as any)?.name || (data as any)?.email || null
}
// Nombre y NIT para el PDF ("Consultado por …"). Mismo criterio que
// facturación: columnas primero y, si están vacías, lo que dejó el registro
// en raw_data.
async function empresaDe(uid: string) {
  // Solo esas dos llaves de raw_data: el objeto entero pesa y no hace falta.
  const { data } = await db.from('users').select('company_name, full_name, name, tax_id, rdEmpresa:raw_data->>companyName, rdNit:raw_data->>taxId').eq('id', uid).maybeSingle()
  const u = (data ?? {}) as any
  return { nombre: String(u.company_name || u.rdEmpresa || u.full_name || u.name || ''), nit: String(u.tax_id || u.rdNit || '') }
}
const vista = (r: any, cfg: R.ConfigRisk, empresa?: { nombre: string; nit: string }) =>
  ({ ...R.fila(r), grupo: R.grupoDe(r), vence: R.vencimiento(cfg, r.at), ...(empresa ? { empresa } : {}) })

// Si lo único que encontró Sarblock es una matrícula cancelada por traslado
// de domicilio, se busca en el RUES la matrícula nueva. Con ella vigente, el
// traductor no cuenta ese hallazgo (9 nov: empresa trasladada de
// Dosquebradas a Pereira, marcada riesgo alto). Sin respuesta del RUES: null,
// y el hallazgo cuenta como siempre.
async function trasladoVigente(check: any, tipo: string, doc: string): Promise<RuesTraslado | null> {
  if (String(tipo).toUpperCase() !== 'NIT' || !soloTrasladoRues(check?.catalog ?? [])) return null
  const m = await matriculaVigentePorNit(doc).catch(() => null)
  if (!m) { await auditar('sarblock.traslado_no_confirmado', { documento: doc }); return null }
  await auditar('sarblock.traslado_confirmado', { documento: doc, camara: m.camara, matricula: m.matricula, renovado: m.renovado })
  return { ...m, verificadoAt: new Date().toISOString() }
}

// La razón social de un NIT en el RUES, con 30 min de memoria: la pantalla
// la pide mientras se escribe y el servidor otra vez al consultar.
const razonesVistas = new Map<string, { r: Awaited<ReturnType<typeof razonSocialPorNit>>; at: number }>()
async function razonSocialRues(documento: string) {
  const d = String(documento ?? '').replace(/\D/g, '')
  const nit = d.length === 10 ? d.slice(0, 9) : d
  const v = razonesVistas.get(nit)
  if (v && Date.now() - v.at < 30 * 60_000) return v.r
  const r = await razonSocialPorNit(nit)
  razonesVistas.set(nit, { r, at: Date.now() })
  return r
}

// Cierra UNA consulta de Risk con el resultado de su check: lista, no
// verificada (se devuelve) o fallida (se devuelve). La usan la pantalla
// (risk_resultado) y el barrido. Solo cierra quien la pasa de "consultando":
// dos cierres al tiempo no devuelven dos veces.
async function cerrarConsultaRisk(cq: any, check: any) {
  const ruesTraslado = terminado(check) ? await trasladoVigente(check, cq.tipo_documento, cq.documento) : null
  const ficha = traducir(check, { documento: cq.documento, tipoDocumento: cq.tipo_documento, nombre: cq.nombre_escrito ?? undefined, ruesTraslado,
    revisionesPenales: await revisionesDelPadron(cq.tipo_documento, cq.documento) })
  // Una persona cuyo documento la Registraduría no encontró, sin ninguna
  // coincidencia: no hubo revisión real (no se sabe de quién serían los
  // antecedentes). Queda "no verificado" y se le devuelve la consulta.
  const noVerificado = ficha.estado === 'finalizado' && cq.tipo_persona === 'natural' && ficha.documentoNoEncontrado === true && !ficha.hallazgo
  let cambio: Record<string, unknown>
  if (ficha.estado !== 'finalizado') {
    cambio = { estado: 'fallida', actualizado_at: new Date().toISOString() }
  } else if (noVerificado) {
    cambio = { estado: 'no_verificado', ficha, categoria: ficha.categoria ?? null, operable: ficha.operable ?? null, riesgos: [], despachos: [], actualizado_at: new Date().toISOString() }
  } else {
    cambio = { estado: 'lista', ficha, nombre_oficial: ficha.nombreReal ?? null, categoria: ficha.categoria ?? null, operable: ficha.operable ?? null,
      riesgos: R.tiposDeRiesgo(ficha), despachos: R.despachos(ficha), actualizado_at: new Date().toISOString() }
  }
  // Solo quien la pasa de "consultando" la cierra: dos lecturas al tiempo
  // no devuelven dos veces.
  const { data: upd } = await db.from('risk_consultas').update(cambio).eq('id', cq.id).eq('estado', 'consultando').select('*')
  const cerrada = (upd as any[])?.[0]
  if (cerrada) {
    if (ficha.estado !== 'finalizado') await R.mover(db, cq.user_id, 'devolucion', 1, 'Consulta fallida: se devuelve la consulta', null, cq.id)
    else if (noVerificado) await R.mover(db, cq.user_id, 'devolucion', 1, 'Documento no encontrado en la Registraduría: se devuelve la consulta', null, cq.id)
    else await padronGuardar(db, cq.tipo_documento, cq.documento, ficha, cq.user_id, 'manual')
    await auditar('sarblock.risk_manual', { userId: cq.user_id, tipo: cq.tipo_documento, documento: cq.documento, deCache: false, categoria: ficha.categoria ?? null, consultaId: cq.id, estado: cambio.estado })
    if (cambio.estado === 'lista') await alCerrarRisk(cerrada, ficha)
  }
}

// Consultas de Lincoin Risk que cerraron con fuentes caídas (PARTIAL). 21 dic:
// desde el 18 dic la Policía y la Procuraduría de Sarblock fallan a ratos, y
// esas consultas quedaban así para siempre: sin el nombre verificado y con
// "Riesgo bajo · se puede operar" sin haber revisado los antecedentes.
// El barrido le pide a Sarblock el reintento de las fuentes (el mismo check,
// gratis, como con los beneficiarios) y, cuando llega algo nuevo, reescribe la
// ficha. Hasta MAX_REINTENTOS, con 20 min entre uno y otro, durante 48 h.
async function completarRiskIncompletas(hasta: number): Promise<number> {
  const desde = new Date(Date.now() - 48 * 3600_000).toISOString()
  const { data } = await db.from('risk_consultas').select('*').eq('estado', 'lista').gte('at', desde)
    .filter('ficha->>incompleta', 'eq', 'true').order('at', { ascending: false }).limit(15)
  let n = 0
  for (const cq of (data ?? []) as any[]) {
    if (Date.now() > hasta) break
    if (!cq.check_id) continue
    let check: any
    try { check = await cliente().leerCheck(String(cq.check_id)) } catch (e) { if (esLimite(e)) break; continue }
    if (!terminado(check)) continue
    const f = (cq.ficha ?? {}) as Record<string, any>
    const marcas = { ...(f.riskReintentos ? { riskReintentos: f.riskReintentos } : {}), ...(f.riskReintentoAt ? { riskReintentoAt: f.riskReintentoAt } : {}) }
    let ficha: Record<string, any> = f
    // Llegó algo nuevo (una fuente respondió, o el check quedó completo): se
    // vuelve a juzgar con lo que hay.
    if (check.aggregateOutcome !== f.sarblock?.aggregateOutcome || estable(check.catalog) !== estable(f.sarblock?.catalog)) {
      const ruesTraslado = await trasladoVigente(check, cq.tipo_documento, cq.documento)
      ficha = { ...traducir(check, { documento: cq.documento, tipoDocumento: cq.tipo_documento, nombre: cq.nombre_escrito ?? undefined, ruesTraslado,
        revisionesPenales: await revisionesDelPadron(cq.tipo_documento, cq.documento) }), ...marcas }
      if (ficha.estado !== 'finalizado') continue
      const { data: upd } = await db.from('risk_consultas').update({ ficha, nombre_oficial: ficha.nombreReal ?? cq.nombre_oficial ?? null, categoria: ficha.categoria ?? null, operable: ficha.operable ?? null,
        riesgos: R.tiposDeRiesgo(ficha as any), despachos: R.despachos(ficha as any), actualizado_at: new Date().toISOString() }).eq('id', cq.id).eq('estado', 'lista').select('id')
      if (upd?.length) {
        await padronGuardar(db, cq.tipo_documento, cq.documento, ficha as any, cq.user_id, 'manual')
        await auditar('sarblock.risk_completada', { userId: cq.user_id, consultaId: cq.id, documento: cq.documento, completa: ficha.incompleta !== true, categoria: ficha.categoria ?? null, conNombre: !!ficha.nombreReal })
        n++
      }
    }
    if (ficha.incompleta !== true || !hayQueReintentar(check)) continue
    const intentos = Number(ficha.riskReintentos ?? 0)
    const ultimo = Date.parse(String(ficha.riskReintentoAt ?? '')) || 0
    if (intentos >= MAX_REINTENTOS || Date.now() - ultimo < 20 * 60_000) continue
    try { await cliente().reintentarFuentes(String(cq.check_id)) } catch (e) { if (esLimite(e)) break; continue }
    const ahora = new Date().toISOString()
    await db.from('risk_consultas').update({ ficha: { ...ficha, riskReintentos: intentos + 1, riskReintentoAt: ahora }, actualizado_at: ahora }).eq('id', cq.id).eq('estado', 'lista')
    await auditar('sarblock.risk_reintento_fuentes', { userId: cq.user_id, consultaId: cq.id, documento: cq.documento, intento: intentos + 1 })
  }
  return n
}

// Consultas de Risk que se quedaron "consultando" más de un día. Nadie las
// cerraba: si el cliente no volvía a abrirlas, la consulta pagada quedaba
// perdida. Se le pregunta a Sarblock una última vez: si terminó, se cierra
// con su resultado; si no, se da por fallida y se DEVUELVE la consulta. El
// cierre exige pasar de "consultando" (cerrarConsultaRisk y el update de
// abajo): una sola devolución aunque corran dos barridos.
async function cerrarRiskAtascadas(hasta: number): Promise<number> {
  const limite = new Date(Date.now() - 24 * 3600_000).toISOString()
  const { data } = await db.from('risk_consultas').select('*').eq('estado', 'consultando').lt('at', limite).order('at', { ascending: true }).limit(20)
  let n = 0
  for (const cq of (data ?? []) as any[]) {
    if (Date.now() > hasta) break
    let check: any = null
    if (cq.check_id) {
      try { check = await cliente().leerCheck(String(cq.check_id)) } catch (e) { if (esLimite(e)) break }
    }
    if (check && terminado(check)) { await cerrarConsultaRisk(cq, check); n++; continue }
    const { data: upd } = await db.from('risk_consultas').update({ estado: 'fallida', actualizado_at: new Date().toISOString() })
      .eq('id', cq.id).eq('estado', 'consultando').select('id')
    if ((upd as any[])?.length) {
      await R.mover(db, cq.user_id, 'devolucion', 1, 'La consulta no terminó en 24 horas: se devuelve', null, cq.id)
      await auditar('sarblock.risk_vencida', { userId: cq.user_id, consultaId: cq.id, documento: cq.documento })
      n++
    }
  }
  return n
}

async function risk(req: Request, yo: Yo, uid: string, accion: string, body: Record<string, any>): Promise<Response | Record<string, unknown>> {
  // ── Admin ──────────────────────────────────────────────────────────────
  if (accion.startsWith('admin_risk_') || accion === 'admin_sarblock_uso') {
    const no = await exigirAdmin(req, yo); if (no) return no
    const cfg = await R.leerConfigRisk(db)
    const por = await nombreDe(yo.userId) ?? 'admin'
    if (accion === 'admin_risk_resumen') {
      let saldoSarblock: number | null = null
      try { saldoSarblock = saldoScreening(await cliente().consumo()) } catch { /* sin saldo a la vista */ }
      return { ok: true, config: cfg, ...(await R.resumen(db, cfg)), saldoSarblock }
    }
    // Lo que queda en Sarblock y en qué se gastó este periodo. Leerlo es
    // gratis. AML de beneficiarios y Lincoin Risk comparten estos créditos.
    if (accion === 'admin_sarblock_uso') {
      let u: any
      try { u = await cliente().consumo() } catch (e) { return { ok: false, motivo: `No se pudo leer el consumo en Sarblock: ${String((e as Error)?.message ?? e).slice(0, 160)}` } }
      const s = u?.screening ?? {}, cr = u?.credits ?? {}
      const desde = String(u?.period?.start ?? new Date(Date.now() - 30 * 86400_000).toISOString())
      const [aml, risk] = await Promise.all([
        db.from('audit_log').select('id', { count: 'exact', head: true }).eq('action', 'sarblock.lanzado').gte('created_at', desde),
        db.from('risk_consultas').select('id', { count: 'exact', head: true }).not('check_id', 'is', null).gte('at', desde),
      ])
      return { ok: true,
        plan: u?.period?.planCode ?? null, desde, renueva: cr.renewsAt ?? u?.period?.end ?? null,
        incluidas: Number(s.included ?? cr.planIncluded ?? 0), consumidas: Number(s.consumed ?? 0), reservadas: Number(s.reserved ?? 0),
        quedan: saldoScreening(u), adicionales: Math.max(0, saldoScreening(u) - Number(s.planRemaining ?? cr.planRemaining ?? 0)),
        enAml: aml.count ?? 0, enRisk: risk.count ?? 0 }
    }
    // Volver a consultar en Sarblock a una persona del padrón cuya ficha es
    // de TusDatos (sin detalle). La consulta se hace por una de las cuentas
    // que ya la consultaron Y la tienen entre sus beneficiarios (la primera
    // que cumpla): el resultado actualiza su ficha y el padrón, y desde ahí
    // el PDF sale completo. Se paga una consulta de Sarblock.
    if (accion === 'admin_risk_reconsultar') {
      const tipo = tipoPadron(String(body.tipoDocumento ?? 'CC'))
      const doc = docPadron(String(body.documento ?? ''), tipo)
      if (!doc) return { ok: false, motivo: 'Falta el documento.' }
      const { data: fila } = await db.from('risk_registry').select('empresas, nombre_real, ficha').eq('doc_type', tipo).eq('doc_number', doc).maybeSingle()
      if (!fila) return { ok: false, motivo: 'Esa persona ya no está en el padrón.' }
      // Ya tiene el detalle de Sarblock: solo se vuelve a consultar si es
      // anterior al filtro de homónimos de la Rama Judicial (26 nov). Antes
      // este freno devolvía siempre "ya tiene el detalle" y el botón de
      // Lincoin Risk no hacía nada para esas fichas.
      const fichaPadron = (fila as any).ficha
      if (fichaPadron?.sarblock?.catalog && !consultaSinFiltroJudicial({ ...fichaPadron, proveedor: 'sarblock', estado: 'finalizado', at: fichaPadron?.lanzadoAt ?? fichaPadron?.at })) {
        return { ok: false, motivo: 'Esta consulta ya tiene el detalle completo: descarga el PDF.' }
      }
      const c = await leerConfig()
      if (!c.activo) return { ok: false, motivo: 'Sarblock no está activo: no se puede consultar ahora.' }
      const empresas: string[] = Array.isArray((fila as any).empresas) ? (fila as any).empresas.map((x: unknown) => String(x)) : []
      for (const uid of empresas) {
        if (!enLaPrueba(c, uid)) continue
        const raw = await leerRaw(uid)
        const benefs = (raw?.tusdatos?.beneficiarios ?? {}) as Record<string, any>
        // La ficha puede estar por el documento base o por el NIT con dígito
        // de verificación (las de la época de TusDatos).
        const clave = Object.keys(benefs).find(k => docPadron(k, tipo) === doc && vigenteF(benefs[k]))
        if (!clave) continue
        const previa = benefs[clave]
        const nombre = String(previa?.nombreInscrito || (fila as any).nombre_real || '').trim() || undefined
        // lanzar busca la ficha por el documento base: se fuerza solo si la
        // terminada está ahí. Si está por el NIT con DV, lanzar no ve ficha
        // previa, consulta de nuevo y archiva la vieja.
        const base = sujetoDe(tipo, clave, nombre)?.idNumber ?? doc
        // Ya hay una consulta de Sarblock en curso para esa ficha (se tocó el
        // botón otra vez antes de que volviera): no se paga otra; se va a
        // buscar el resultado de la que ya salió.
        const enVuelo = benefs[base]
        if (enVuelo?.proveedor === 'sarblock' && enVuelo?.jobid && enVuelo?.estado === 'procesando') {
          const rr: any = await recoger(uid, String(enVuelo.jobid), true).catch(() => null)
          const emp0 = await empresaDe(uid)
          return { ok: true, enCurso: true, checkId: String(enVuelo.jobid), cerrada: Number(rr?.cerrados ?? 0) > 0, cuenta: uid, cuentaNombre: emp0.nombre || null }
        }
        const forzar = benefs[base]?.estado === 'finalizado'
        const r: any = await lanzar(uid, { documento: clave, tipoDocumento: tipo, nombre }, c, true, forzar)
        const emp = await empresaDe(uid)
        await auditar('risk.reconsulta_padron', { por: yo.userId, documento: doc, tipo, cuenta: uid, forzada: forzar, ok: !!r?.ok, checkId: r?.checkId ?? null, motivo: r?.motivo ?? null })
        return { ...r, cuenta: uid, cuentaNombre: emp.nombre || null }
      }
      return { ok: false, motivo: 'Ninguna de las cuentas que la consultaron la tiene hoy entre sus beneficiarios: no hay a qué cuenta asociar la consulta nueva.' }
    }
    if (accion === 'admin_risk_config') {
      const nueva = R.normalizarConfig(cfg, body.config ?? {})
      const { error } = await db.from('system_config').upsert({ key: R.CONFIG_KEY_RISK, value: JSON.stringify(nueva) }, { onConflict: 'key' })
      if (error) return { ok: false, motivo: 'No se pudo guardar la configuración.' }
      await auditar('risk.config', { por: yo.userId, antes: cfg, despues: nueva })
      return { ok: true, config: nueva }
    }
    if (accion === 'admin_risk_cliente') {
      const cli = String(body.cliente ?? '')
      const [emp, saldo, compras, movs, consultas] = await Promise.all([
        empresaDe(cli), R.saldoDe(db, cli),
        db.from('risk_compras').select('*').eq('user_id', cli).order('at', { ascending: false }).limit(100),
        db.from('risk_movimientos').select('*').eq('user_id', cli).order('at', { ascending: false }).limit(50),
        db.from('risk_consultas').select('id', { count: 'exact', head: true }).eq('user_id', cli),
      ])
      return { ok: true, nombre: emp.nombre || cli, saldo,
        compras: ((compras.data ?? []) as any[]).map(c => ({ id: c.id, at: c.at, cantidad: c.cantidad, precioUnit: Number(c.precio_unit), subtotal: Number(c.subtotal), iva: Number(c.iva), total: Number(c.total), bolsillo: c.bolsillo, por: c.por })),
        movimientos: movs.data ?? [], consultas: consultas.count ?? 0 }
    }
    if (accion === 'admin_risk_compra_proveedor') {
      const unidades = Math.floor(Number(body.unidades) || 0), costoTotal = Number(body.costoTotal)
      if (unidades <= 0 || !Number.isFinite(costoTotal) || costoTotal < 0) return { ok: false, motivo: 'Escribe las unidades y el costo total.' }
      const { error } = await db.from('risk_caja').insert({ unidades, costo_total: costoTotal, nota: String(body.nota ?? '').slice(0, 200) || null, por })
      if (error) return { ok: false, motivo: 'No se pudo registrar la compra.' }
      await auditar('risk.caja', { por: yo.userId, unidades, costoTotal })
      return { ok: true }
    }
    if (accion === 'admin_risk_ajuste') {
      const cli = String(body.cliente ?? ''), cantidad = Math.trunc(Number(body.cantidad) || 0), motivo = String(body.motivo ?? '').trim().slice(0, 300)
      if (!cli || !cantidad || !motivo) return { ok: false, motivo: 'Elige el cliente, la cantidad (+/-) y escribe el motivo.' }
      const r = await R.mover(db, cli, 'ajuste', cantidad, motivo, por, null)
      if (r.error) return { ok: false, motivo: 'El ajuste dejaría el saldo en negativo.' }
      await auditar('risk.ajuste', { por: yo.userId, userId: cli, cantidad, motivo, saldo: r.saldo })
      return { ok: true, saldo: r.saldo }
    }
    // ── Historiales de TODAS las empresas ──────────────────────────────
    // Cumplimiento ve todo lo que se consultó y buscó, de quién y cuándo.
    // La lista no trae la ficha (pesa); el detalle se abre con
    // admin_risk_ver, que queda en la auditoría: son antecedentes de
    // personas reales.
    if (accion === 'admin_risk_consultas' || accion === 'admin_risk_busquedas') {
      const esConsultas = accion === 'admin_risk_consultas'
      const pagina = Math.max(1, Number(body.pagina) || 1), porPagina = 30
      let q = db.from(esConsultas ? 'risk_consultas' : 'risk_busquedas')
        .select(esConsultas ? `user_id, ${R.COLS}` : '*', { count: 'exact' })
      if (body.cliente) q = q.eq('user_id', String(body.cliente))
      const texto = String(body.q ?? '').trim().replace(/[%,()]/g, '')
      if (texto) q = q.or(esConsultas
        ? `documento.ilike.%${texto}%,nombre_oficial.ilike.%${texto}%,nombre_escrito.ilike.%${texto}%`
        : `documento.ilike.%${texto}%,nombre.ilike.%${texto}%`)
      if (body.desde) q = q.gte('at', String(body.desde))
      if (body.hasta) q = q.lte('at', `${String(body.hasta).slice(0, 10)}T23:59:59.999Z`)
      if (esConsultas) {
        if (body.nivel === 'alto') q = q.or('operable.eq.false,categoria.eq.alto')
        // Ojo con los NULL: neq('operable', false) deja fuera las filas sin
        // valor, por eso va con or(... is.null ...).
        else if (body.nivel === 'medio') q = q.eq('categoria', 'medio').or('operable.is.null,operable.eq.true')
        else if (body.nivel === 'bajo') q = q.eq('estado', 'lista').or('categoria.is.null,categoria.not.in.(alto,medio)').or('operable.is.null,operable.eq.true')
        if (body.riesgo) q = q.contains('riesgos', [String(body.riesgo)])
        if (body.estado) q = q.eq('estado', String(body.estado))
        if (body.origen === 'sarblock') q = q.eq('de_cache', false)
        else if (body.origen === 'padron') q = q.eq('de_cache', true)
      } else if (body.resultado) q = q.eq('resultado', String(body.resultado))
      const { data, count, error } = await q.order('at', { ascending: false }).range((pagina - 1) * porPagina, pagina * porPagina - 1)
      if (error) return { ok: false, motivo: 'No se pudo leer el historial.' }
      const filas = (data ?? []) as any[]
      const ids = [...new Set(filas.map(f => f.user_id))]
      const empresas: Record<string, string> = {}
      if (ids.length) {
        const { data: us } = await db.from('users').select('id, company_name, full_name, name, email, rdEmpresa:raw_data->>companyName').in('id', ids)
        for (const u of (us ?? []) as any[]) empresas[u.id] = u.company_name || u.rdEmpresa || u.full_name || u.name || u.email || u.id
      }
      return { ok: true, total: count ?? 0, pagina, paginas: Math.max(1, Math.ceil((count ?? 0) / porPagina)),
        filas: filas.map(f => esConsultas
          ? { ...vista(f, cfg), cliente: f.user_id, empresa: empresas[f.user_id] ?? f.user_id }
          : { id: f.id, at: f.at, por: f.por, tipoDocumento: f.tipo_documento, documento: f.documento, nombre: f.nombre, resultado: f.resultado, consultaId: f.consulta_id, cliente: f.user_id, empresa: empresas[f.user_id] ?? f.user_id }) }
    }
    // Una consulta YA cerrada con la matrícula cancelada por traslado como
    // único hallazgo: se confirma la matrícula nueva en el RUES y se vuelve a
    // juzgar desde el catálogo guardado (no llama a Sarblock). También el
    // padrón, para que nadie más la reciba como riesgo alto.
    if (accion === 'admin_risk_traslado') {
      const { data: r } = await db.from('risk_consultas').select('*').eq('id', String(body.consultaId ?? '')).maybeSingle()
      const f = (r as any)?.ficha
      if (!r || !f?.sarblock?.catalog) return { ok: false, motivo: 'No existe esa consulta o no tiene el resultado guardado.' }
      if (!soloTrasladoRues(f.sarblock.catalog)) return { ok: false, motivo: 'El hallazgo de esta consulta no es solo una matrícula cancelada por traslado.' }
      const tr = await trasladoVigente({ catalog: f.sarblock.catalog }, (r as any).tipo_documento, (r as any).documento)
      if (!tr) return { ok: false, motivo: 'El RUES no muestra una matrícula vigente para este NIT. Se mantiene el resultado.' }
      const nueva = rejuzgar({ ...f, ruesTraslado: tr }, { documento: (r as any).documento, tipoDocumento: (r as any).tipo_documento, nombre: (r as any).nombre_escrito ?? undefined })
      if (!nueva) return { ok: false, motivo: 'No se pudo volver a juzgar.' }
      const cambio = { ficha: nueva, categoria: nueva.categoria ?? null, operable: nueva.operable ?? null, riesgos: R.tiposDeRiesgo(nueva), despachos: R.despachos(nueva), actualizado_at: new Date().toISOString() }
      // Todas las consultas de ese documento, no solo la abierta.
      await db.from('risk_consultas').update(cambio).eq('tipo_documento', (r as any).tipo_documento).eq('documento', (r as any).documento).eq('estado', 'lista')
      await padronGuardar(db, (r as any).tipo_documento, (r as any).documento, nueva, (r as any).user_id, 'manual')
      await auditar('sarblock.traslado_rejuzgado', { por: yo.userId, consultaId: (r as any).id, documento: (r as any).documento, antes: (r as any).categoria ?? null, ahora: nueva.categoria ?? null, camara: tr.camara, matricula: tr.matricula })
      const { data: r2 } = await db.from('risk_consultas').select('*').eq('id', (r as any).id).maybeSingle()
      return { ok: true, consulta: vista(r2 ?? r, cfg, await empresaDe((r as any).user_id)) }
    }
    // ── Cumplimiento revisa UN proceso penal (matriz v4) ────────────────
    // Sarblock no trae el delito ni si sigue activo. Quien revisa lo consulta
    // en la Rama Judicial y lo deja escrito: "LA/FT o delito fuente" (sube a
    // alto y bloquea los envíos a esa persona) o "no relacionado / inactivo"
    // (deja de pesar). Con nota obligatoria: es el soporte ante un
    // requerimiento. Se aplica al padrón y a todas las cuentas que la tienen.
    if (accion === 'admin_risk_revisar_penal') {
      const tipo = tipoPadron(String(body.tipoDocumento ?? 'CC'))
      const doc = docPadron(String(body.documento ?? ''), tipo)
      const radicado = String(body.radicado ?? '').trim()
      const decision = String(body.decision ?? '')
      const nota = String(body.nota ?? '').trim().slice(0, 600)
      if (!doc || !radicado) return { ok: false, motivo: 'Falta el documento o el radicado.' }
      if (!['laft', 'sin_relacion', 'quitar'].includes(decision)) return { ok: false, motivo: 'Decisión inválida.' }
      if (decision !== 'quitar' && nota.length < 5) return { ok: false, motivo: 'Escribe qué encontraste (delito, estado del proceso, dónde lo consultaste): queda como soporte.' }
      const { data: fila } = await db.from('risk_registry').select('ficha').eq('doc_type', tipo).eq('doc_number', doc).maybeSingle()
      const f = (fila as any)?.ficha
      if (!f?.sarblock?.catalog) return { ok: false, motivo: 'Esta persona no tiene el resultado de Sarblock guardado.' }
      const esSuyo = (f.sarblock.catalog as any[]).some(e => String(e?.code ?? '') === 'co_rama_judicial'
        && (Array.isArray(e?.hits) ? e.hits : []).some((h: any) => PASIVA(h) && /penal/i.test(String(h?.judicial?.branch ?? '')) && String(h?.judicial?.processKey ?? '').trim() === radicado))
      if (!esSuyo) return { ok: false, motivo: 'Ese radicado no es un proceso penal de esta persona como parte pasiva.' }
      const antes = (f.revisionesPenales ?? {})[radicado] ?? null
      const revisiones: Revisiones = { ...(f.revisionesPenales ?? {}) }
      if (decision === 'quitar') delete revisiones[radicado]
      else revisiones[radicado] = { decision: decision as 'laft' | 'sin_relacion', nota, por: yo.userId, porNombre: por, at: new Date().toISOString() }
      const r = await rejuzgarDocumento(tipo, doc, revisiones)
      if (!r) return { ok: false, motivo: 'No se pudo volver a juzgar a esta persona.' }
      await auditar('risk.revision_penal', { por: yo.userId, porNombre: por, documento: doc, tipoDocumento: tipo, radicado, decision, nota, antes, categoria: r.categoria, operable: r.operable, cuentas: r.cuentas })
      return { ok: true, ...r }
    }

    // Vuelve a juzgar con la matriz vigente todo lo guardado (no llama a
    // Sarblock): las personas del padrón juzgadas con otra versión. Por
    // tandas: la pantalla lo vuelve a pedir mientras queden.
    if (accion === 'admin_risk_rejuzgar') {
      // UNA persona (la pantalla la pide al abrir una ficha juzgada con otra
      // versión): al instante, sin esperar la tanda.
      if (body.documento) {
        const tipo1 = tipoPadron(String(body.tipoDocumento ?? 'CC'))
        const doc1 = docPadron(String(body.documento ?? ''), tipo1)
        const r1 = doc1 ? await rejuzgarDocumento(tipo1, doc1) : null
        if (!r1) return { ok: false, motivo: 'Esta persona no tiene el resultado de Sarblock guardado: no se puede recalcular.' }
        return { ok: true, uno: true, ...r1, criterio: CRITERIO }
      }
      const hasta = Date.now() + 100_000
      // Primero los de riesgo alto: son los que la matriz nueva puede liberar.
      const { data: viejas } = await db.from('risk_registry').select('doc_type, doc_number')
        .or(`criterio.is.null,criterio.neq.${CRITERIO}`).not('ficha->sarblock', 'is', null)
        .order('altos', { ascending: false }).limit(300)
      let hechas = 0
      for (const v of (viejas ?? []) as any[]) {
        if (Date.now() > hasta) break
        try { await rejuzgarDocumento(String(v.doc_type), String(v.doc_number)); hechas++ } catch (e) { console.warn('[sarblock] rejuzgar', v.doc_number, String((e as Error)?.message ?? e)) }
      }
      const { count } = await db.from('risk_registry').select('doc_number', { count: 'exact', head: true })
        .or(`criterio.is.null,criterio.neq.${CRITERIO}`).not('ficha->sarblock', 'is', null)
      await auditar('risk.rejuzgado_padron', { por: yo.userId, hechas, quedan: count ?? null, criterio: CRITERIO })
      return { ok: true, hechas, quedan: count ?? 0, criterio: CRITERIO }
    }

    if (accion === 'admin_risk_ver') {
      const { data: r } = await db.from('risk_consultas').select('*').eq('id', String(body.consultaId ?? '')).maybeSingle()
      if (!r) return { ok: false, motivo: 'No existe esa consulta.' }
      await auditar('risk.admin_ver', { por: yo.userId, consultaId: (r as any).id, userId: (r as any).user_id, documento: (r as any).documento })
      return { ok: true, consulta: vista(r, cfg, await empresaDe((r as any).user_id)) }
    }
    return { ok: false, error: `Acción desconocida: ${accion}` }
  }

  // ── Cliente ────────────────────────────────────────────────────────────
  { const no = await sobreCuenta(req, yo, uid); if (no) return no }
  const cfg = await R.leerConfigRisk(db)
  const por = await nombreDe(yo.userId)

  if (accion === 'risk_cuenta') {
    const [saldo, u, compras, empresa] = await Promise.all([
      R.saldoDe(db, uid),
      db.from('users').select('balances').eq('id', uid).maybeSingle(),
      db.from('risk_compras').select('id, at, cantidad, total, bolsillo').eq('user_id', uid).order('at', { ascending: false }).limit(5),
      empresaDe(uid),
    ])
    const pesos = ((u.data as any)?.balances ?? {}) as Record<string, number>
    return { ok: true, saldo, aviso: saldo <= cfg.avisoClienteConsultas, umbral: cfg.avisoClienteConsultas,
      tienda: { activo: cfg.activo, precioPorConsulta: cfg.precioPorConsulta, minimoCompra: cfg.minimoCompra, ivaPct: cfg.ivaPct,
        bolsillos: Object.entries(cfg.bolsillos).filter(([, v]) => v.activo).map(([k, v]) => ({ clave: k, etiqueta: v.etiqueta, saldo: Number(pesos[k] ?? 0) })) },
      compras: compras.data ?? [], empresa }
  }

  if (accion === 'risk_comprar') {
    // Comprar descuenta PESOS del cliente: lo decide solo el titular. Antes un
    // admin podía convertir el saldo de cualquier cliente en consultas.
    if (yo.userId !== uid) return json({ error: 'Solo el titular de la cuenta puede comprar consultas.' }, 403)
    const cantidad = Math.floor(Number(body.cantidad) || 0)
    const bolsillo = String(body.bolsillo ?? '')
    const { data: u } = await db.from('users').select('balances').eq('id', uid).maybeSingle()
    const error = R.validarCompra(cfg, cantidad, bolsillo, Number((u as any)?.balances?.[bolsillo] ?? 0))
    if (error) return { ok: false, motivo: error }
    const q = R.cotizar(cfg, cantidad)
    // Débito de pesos + compra + saldo de consultas: una sola transacción.
    const { data: r, error: e } = await db.rpc('risk_comprar', { p_user_id: uid, p_cantidad: q.cantidad, p_bolsillo: bolsillo,
      p_precio_unit: q.precioUnit, p_subtotal: q.subtotal, p_iva: q.iva, p_total: q.total, p_por: por })
    if (e || (r as any)?.error) {
      await auditar('risk.compra_fallida', { userId: uid, cantidad, bolsillo, motivo: e?.message ?? (r as any)?.error })
      return { ok: false, motivo: (r as any)?.error === 'insufficient' ? 'No tienes saldo suficiente en ese bolsillo.' : 'No se pudo completar la compra. No se debitó nada.' }
    }
    await auditar('risk.compra', { userId: uid, por: yo.userId, cantidad, bolsillo, total: q.total, compraId: (r as any).compra_id })
    return { ok: true, compra: { id: (r as any).compra_id, at: new Date().toISOString(), ...q, bolsillo, por }, saldo: (r as any).saldo }
  }

  if (accion === 'risk_consultar') {
    const c = await leerConfig()
    if (!c.activo || !cfg.activo) return { ok: false, motivo: 'La consulta de antecedentes no está disponible en este momento.' }
    if (body.autorizado !== true) return { ok: false, motivo: 'Confirma que tienes autorización o una finalidad legítima para consultar estos datos.' }
    const juridica = body.tipoPersona === 'juridica'
    const tipo = juridica ? 'NIT' : String(body.tipoDocumento ?? 'CC').toUpperCase()
    let nombre = String(body.nombre ?? '').trim() || undefined
    // Una empresa sin razón social escrita: se busca en el RUES por el NIT
    // ANTES de cobrar. Antes había que escribirla a mano y, sin ella, la
    // consulta de una empresa no salía (2026-11).
    if (juridica && !nombre) {
      const rues = await razonSocialRues(String(body.documento ?? ''))
      if (!rues.razonSocial) return { ok: false, motivo: 'No encontramos la razón social de ese NIT en el RUES. Escríbela para consultar. No se usó ninguna consulta.' }
      nombre = rues.razonSocial
    }
    // El tipo lo elige el cliente; si el número dice claramente otra cosa, se
    // le pregunta ANTES de cobrar (visto el 2026-10-30: un NIT consultado como
    // cédula gastó una consulta sin resultado). Si confirma, se consulta igual.
    if (body.confirmarTipo !== true) {
      const probable = R.tipoProbable(String(body.documento ?? ''))
      if (probable.seguro && !juridica && tipo === 'CC' && probable.tipo === 'empresa') {
        return { ok: false, confirmarTipo: 'empresa', nit: probable.nit, motivo: `Este número parece un NIT de empresa (${probable.nit}). Si lo consultas como cédula, la consulta se gasta sin resultado.` }
      }
      if (probable.seguro && juridica && probable.tipo === 'persona') {
        return { ok: false, confirmarTipo: 'persona', motivo: 'Este número parece una cédula de persona, no un NIT de empresa.' }
      }
    }
    const sujeto = sujetoDe(tipo, String(body.documento ?? ''), nombre)
    if (!sujeto) return { ok: false, motivo: juridica ? 'Escribe el NIT y la razón social.' : 'Revisa el tipo y el número de documento.' }
    const doc = sujeto.idNumber
    // A una persona ya consultada no se le cobra otra vez (pedido del dueño,
    // 2026-11). Leer "¿ya hay una?" no alcanza con dos pedidos al tiempo
    // (doble clic, dos operadores, dos pestañas): los dos leen "no hay" y se
    // cobran dos. El candado deja pasar a uno solo mientras se lanza; cuando
    // la fila "consultando" ya está escrita, la ve el siguiente.
    const llave = `risk:${uid}:${tipo}:${doc}`
    if (await reclamarCandado(db, llave, 90, uid, 'risk_consultar') === 'ocupado') {
      return { ok: false, motivo: 'Esa persona ya se está consultando en este momento. Espera unos segundos y vuelve a escribir su documento: no se usó ninguna consulta.' }
    }
    const lanzar = async () => {
      // Ya se está consultando (la lanzó otro operador hace un momento): se
      // espera esa, sin cobrar otra.
      // Se mira todo el DÍA (UTC), no solo 30 minutos: la clave con la que se
      // le pide el check a Sarblock es la misma todo el día, así que lanzar
      // otra vez devolvía EL MISMO check y se cobraba dos veces un resultado.
      const { data: enVuelo } = await db.from('risk_consultas').select('id').eq('user_id', uid).eq('tipo_documento', tipo).eq('documento', doc)
        .eq('estado', 'consultando').gte('at', inicioDelDiaUtc()).order('at', { ascending: false }).limit(1).maybeSingle()
      if (enVuelo) return { ok: true, enCurso: true, yaEnCurso: true, consultaId: (enVuelo as any).id, saldo: await R.saldoDe(db, uid) }
      // Ya la consultó y sigue vigente: se muestra la suya, sin gastar.
      const { data: previa } = await db.from('risk_consultas').select('*').eq('user_id', uid).eq('tipo_documento', tipo).eq('documento', doc)
        .eq('estado', 'lista').order('at', { ascending: false }).limit(1).maybeSingle()
      if (previa && R.vencimiento(cfg, (previa as any).at).estado !== 'vencida') {
        await R.anotarBusqueda(db, uid, { por, tipoDocumento: tipo, documento: doc, nombre: (previa as any).nombre_oficial ?? nombre ?? null, resultado: 'existente', consultaId: (previa as any).id })
        return { ok: true, existente: true, consulta: vista(previa, cfg, await empresaDe(uid)), saldo: await R.saldoDe(db, uid) }
      }
      const resultado = previa ? 'renovada' : 'nueva'
      const id = crypto.randomUUID()
      // Se reserva la consulta ANTES de gastar en Sarblock: con saldo 1, dos
      // consultas al tiempo no pueden pasar las dos.
      const m = await R.mover(db, uid, 'consumo', -1, `Consulta ${tipo} ${doc}`, por, id)
      if (m.error) {
        await R.anotarBusqueda(db, uid, { por, tipoDocumento: tipo, documento: doc, nombre: nombre ?? null, resultado: 'sin_saldo' })
        return { ok: false, sinSaldo: true, motivo: 'No te quedan consultas. Compra un paquete para seguir consultando.' }
      }
      const base = { id, user_id: uid, por, por_id: yo.userId, tipo_persona: juridica ? 'juridica' : 'natural', tipo_documento: tipo, documento: doc, nombre_escrito: nombre ?? null }
      const enPadron = await padronBuscar(db, tipo, doc, cfg.vigenciaDias)
      if (enPadron) {
        const ficha = fichaParaCuenta(enPadron.ficha, nombre, { documento: doc, tipoDocumento: tipo })
        const fila = { ...base, de_cache: true, estado: 'lista', ficha, nombre_oficial: ficha.nombreReal ?? null, categoria: ficha.categoria ?? null, operable: ficha.operable ?? null, riesgos: R.tiposDeRiesgo(ficha), despachos: R.despachos(ficha) }
        const { data: ins, error } = await db.from('risk_consultas').insert(fila).select('*').single()
        if (error) { await R.mover(db, uid, 'devolucion', 1, 'No se pudo guardar la consulta: se devuelve', null, id); return { ok: false, motivo: 'No se pudo consultar en este momento.' } }
        await anotarUso(db, tipo, doc, uid)
        await R.anotarBusqueda(db, uid, { por, tipoDocumento: tipo, documento: doc, nombre: fila.nombre_oficial ?? nombre ?? null, resultado, consultaId: id })
        await auditar('sarblock.risk_manual', { userId: uid, tipo, documento: doc, deCache: true, consultaId: id })
        await alCerrarRisk(ins, ficha)
        return { ok: true, consulta: vista(ins, cfg, await empresaDe(uid)), saldo: m.saldo }
      }
      try {
        const sb = cliente()
        if ((await conCupo(() => saldoParaConsultar(sb))) <= 0) throw new Error('caja')
        // customer_onboarding: la misma revisión y el mismo costo, y su
        // screeningRecordId sirve para dar de alta al consultado como
        // cliente en Sarblock sin pagar otra (cartera.ts).
        const r = await conCupo(() => sb.crearCheck({ purpose: 'customer_onboarding', subject: sujeto, minJudicialScore: MIN_JUDICIAL_SCORE, idempotencia: `risk-${uid}-${tipo}-${doc}-${new Date().toISOString().slice(0, 10)}` }))
        const { error } = await db.from('risk_consultas').insert({ ...base, check_id: r.id, estado: 'consultando' })
        if (error) throw new Error(error.message)
        await R.anotarBusqueda(db, uid, { por, tipoDocumento: tipo, documento: doc, nombre: nombre ?? null, resultado, consultaId: id })
        await auditar('sarblock.risk_lanzado', { userId: uid, tipo, documento: doc, checkId: r.id, consultaId: id })
        return { ok: true, enCurso: true, consultaId: id, saldo: m.saldo }
      } catch (e) {
        await R.mover(db, uid, 'devolucion', 1, 'La consulta no se pudo lanzar: se devuelve', null, id)
        await auditar('sarblock.risk_fallido', { userId: uid, tipo, documento: doc, motivo: String((e as Error)?.message ?? e).slice(0, 300) })
        if (esLimite(e)) {
          const seg = Math.max(5, Math.ceil(((await pausadoHasta()) - Date.now()) / 1000))
          return { ok: false, motivo: `El servicio de consulta está recibiendo muchas solicitudes. Intenta de nuevo en ${seg} segundos. No se usó ninguna consulta.` }
        }
        return { ok: false, motivo: 'No se pudo consultar en este momento. Intenta de nuevo en unos minutos. No se usó ninguna consulta.' }
      }
    }
    try { return await lanzar() } finally { await soltarCandado(db, llave) }
  }

  if (accion === 'risk_resultado') {
    const { data: q } = await db.from('risk_consultas').select('*').eq('id', String(body.consultaId ?? '')).eq('user_id', uid).maybeSingle()
    if (!q) return { ok: false, motivo: 'No existe esa consulta.' }
    const cq = q as any
    if (cq.estado !== 'consultando') return { ok: true, consulta: vista(cq, cfg, await empresaDe(uid)), saldo: await R.saldoDe(db, uid) }
    // La pantalla pregunta cada pocos segundos: en pausa se le dice que siga
    // esperando sin gastar cupo.
    if (await enPausa()) return { ok: true, enCurso: true, consultaId: cq.id }
    let check: any
    try { check = await cliente().leerCheck(String(cq.check_id)) } catch (e) {
      if (esLimite(e)) return { ok: true, enCurso: true, consultaId: cq.id }
      throw e
    }
    if (!terminado(check)) return { ok: true, enCurso: true, consultaId: cq.id }
    await cerrarConsultaRisk(cq, check)
    const { data: final } = await db.from('risk_consultas').select('*').eq('id', cq.id).single()
    return { ok: true, consulta: vista(final, cfg, await empresaDe(uid)), saldo: await R.saldoDe(db, uid) }
  }
  // Mientras se escribe un NIT: la razón social del RUES, para no tener que
  // escribirla. No gasta consultas (es información pública del registro).
  if (accion === 'risk_razon_social') {
    const r = await razonSocialRues(String(body.documento ?? ''))
    return { ok: true, razonSocial: r.razonSocial, estado: r.estado }
  }

  // Mientras se escribe la cédula: ¿ya está consultada? (no gasta, no anota)
  // Para no consultar dos veces a la misma persona se mira también el mismo
  // número con OTRO tipo (una cédula consultada como CC y ahora escrita como
  // CE, o una empresa buscada como persona): se avisa, y quien consulta
  // decide si es la misma. Y si se está consultando ahora mismo, se dice.
  if (accion === 'risk_existente') {
    const tipo = body.tipoPersona === 'juridica' ? 'NIT' : String(body.tipoDocumento ?? 'CC').toUpperCase()
    const s = sujetoDe(tipo, String(body.documento ?? ''), tipo === 'NIT' ? 'x' : undefined)
    if (!s) return { ok: true, existe: false }
    const { data } = await db.from('risk_consultas').select(R.COLS).eq('user_id', uid).eq('documento', s.idNumber)
      .in('estado', ['lista', 'consultando']).order('at', { ascending: false }).limit(20)
    const filas = (data ?? []) as any[]
    const reciente = Date.parse(inicioDelDiaUtc())
    const mismo = filas.find(r => r.estado === 'lista' && r.tipo_documento === tipo)
    const enCurso = filas.find(r => r.estado === 'consultando' && r.tipo_documento === tipo && Date.parse(r.at) >= reciente)
    const otro = filas.find(r => r.estado === 'lista' && r.tipo_documento !== tipo)
    if (enCurso) return { ok: true, existe: false, enCurso: { id: enCurso.id, at: enCurso.at, por: enCurso.por } }
    if (mismo) return { ok: true, existe: true, consulta: vista(mismo, cfg) }
    if (otro) return { ok: true, existe: true, otroTipo: true, consulta: vista(otro, cfg) }
    return { ok: true, existe: false }
  }

  // Abrir una consulta guardada. Desde la búsqueda se anota en el historial.
  if (accion === 'risk_ver') {
    const { data: r } = await db.from('risk_consultas').select('*').eq('id', String(body.consultaId ?? '')).eq('user_id', uid).maybeSingle()
    if (!r) return { ok: false, motivo: 'No existe esa consulta.' }
    const x = r as any
    if (body.desdeBusqueda) await R.anotarBusqueda(db, uid, { por, tipoDocumento: x.tipo_documento, documento: x.documento, nombre: x.nombre_oficial, resultado: 'existente', consultaId: x.id })
    return { ok: true, consulta: vista(x, cfg, await empresaDe(uid)) }
  }

  if (accion === 'risk_registradas') {
    return { ok: true, ...R.filtrarRegistradas(await R.registradas(db, uid, cfg), { q: body.q, nivel: body.nivel, riesgo: body.riesgo, vence: body.vence, pagina: body.pagina }), tipos: R.TIPOS_RIESGO }
  }

  if (accion === 'risk_busquedas') {
    const pagina = Math.max(1, Number(body.pagina) || 1), porPagina = 25
    let q = db.from('risk_busquedas').select('*', { count: 'exact' }).eq('user_id', uid)
    const texto = String(body.q ?? '').trim().replace(/[%,()]/g, '')
    if (texto) q = q.or(`documento.ilike.%${texto}%,nombre.ilike.%${texto}%`)
    const { data, count } = await q.order('at', { ascending: false }).range((pagina - 1) * porPagina, pagina * porPagina - 1)
    return { ok: true, total: count ?? 0, pagina, paginas: Math.max(1, Math.ceil((count ?? 0) / porPagina)),
      filas: ((data ?? []) as any[]).map(b => ({ id: b.id, at: b.at, por: b.por, tipoDocumento: b.tipo_documento, documento: b.documento, nombre: b.nombre, resultado: b.resultado, consultaId: b.consulta_id })) }
  }

  // Mapa: los despachos de cada persona registrada. El municipio y el
  // departamento se sacan en la pantalla (lib/ubicacion.ts), con la lista
  // del DANE que ya tiene la app.
  if (accion === 'risk_mapa') {
    const todas = await R.registradas(db, uid, cfg)
    return { ok: true, personas: todas.map(c => c.despachos) }
  }

  return { ok: false, error: `Acción desconocida: ${accion}` }
}

async function hmacHex(secreto: string, texto: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(texto)))].map(b => b.toString(16).padStart(2, '0')).join('')
}
function igualTiempoConstante(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b)
  let d = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return d === 0
}

// Aviso de Sarblock: check.completed | check.failed. Firma v1 = HMAC-SHA256
// (secreto, "<timestamp>.<cuerpo crudo>"), timestamp ≤ 300 s. Se responde 2xx
// rápido; si algo falla, Sarblock reintenta (5 intentos) y el barrido cubre.
async function callbackSarblock(req: Request): Promise<Response> {
  if (!CB_SECRETO) return json({ error: 'callback no configurado' }, 404)
  const crudo = await req.text()
  const firma = (req.headers.get('x-sarblock-signature') ?? '').trim()
  const ts = (req.headers.get('x-sarblock-timestamp') ?? '').trim()
  const edad = Math.abs(Math.floor(Date.now() / 1000) - Number(ts))
  if (!Number.isFinite(edad) || edad > 300) return json({ error: 'firma' }, 401)
  let valida = false
  for (const s of [CB_SECRETO, CB_SECRETO_ANTERIOR].filter(Boolean)) {
    if (igualTiempoConstante(`v1=${await hmacHex(s, `${ts}.${crudo}`)}`, firma)) { valida = true; break }
  }
  if (!valida) {
    await auditar('sarblock.callback_firma_invalida', { evento: req.headers.get('x-sarblock-event'), entrega: req.headers.get('x-sarblock-delivery-id') })
    return json({ error: 'firma' }, 401)
  }
  const ev = (() => { try { return JSON.parse(crudo) } catch { return {} } })() as Record<string, any>
  const checkId = String(ev.checkId ?? '')
  if (!checkId) return json({ ok: true })
  // ¿De quién es el check? Lo dice el audit del lanzamiento.
  const { data: fila } = await db.from('audit_log').select('metadata')
    .in('action', ['sarblock.lanzado', 'sarblock.relanzado_por_fuente'])
    .filter('metadata->>checkId', 'eq', checkId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const uid = String((fila as any)?.metadata?.userId ?? '')
  let r: any = null
  if (uid) { try { r = await recoger(uid, checkId, true) } catch (e) { console.warn('[sarblock] callback', String((e as Error)?.message ?? e)) } }
  await auditar('sarblock.callback', { checkId, evento: req.headers.get('x-sarblock-event'), entrega: req.headers.get('x-sarblock-delivery-id'), aggregateOutcome: ev.aggregateOutcome ?? null, userId: uid || null, cerrados: r?.cerrados ?? null })
  return json({ ok: true })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.headers.get('x-sarblock-signature')) {
    try { return await callbackSarblock(req) } catch (e) { console.warn('[sarblock] callback', String((e as Error)?.message ?? e)); return json({ error: 'error' }, 500) }
  }
  try {
    const yo = await quienLlama(req)
    const body = await req.json().catch(() => ({})) as Record<string, any>
    const accion = String(body.action ?? '')
    accionEnCurso = accion
    const uid = String(body.userId ?? yo.userId ?? '')

    // ── Barrido programado (pg_cron, cada 5 min) ─────────────────────────
    // Recoge lo que quedó en curso de las cuentas con consultas recientes,
    // sin depender de que alguien tenga la pantalla abierta.
    if (accion === 'barrido') {
      if (!yo.servicio && !(await traeSecretoDeLaBase(req, db))) return json({ error: 'No autorizado' }, 401)
      const c = await leerConfig()
      if (!c.activo) return json({ ok: true, omitido: 'apagado' })
      // Que la pausa por el límite de Sarblock (429) frene el barrido queda
      // en auditoría (22 dic): sin esto no se sabía qué tan seguido pasaba.
      if (await enPausa()) {
        await auditar('sarblock.barrido_frenado', { motivo: 'pausa', hasta: new Date(await pausadoHasta()).toISOString() })
        return json({ ok: true, omitido: 'pausa por el cupo de Sarblock' })
      }
      const desde = new Date(Date.now() - 24 * 3600_000).toISOString()
      const { data: filas } = await db.from('audit_log').select('metadata')
        .in('action', ['sarblock.lanzado', 'sarblock.consulta']).gte('created_at', desde).order('created_at', { ascending: false }).limit(1000)
      // También las cuentas con fichas que esperan una fuente, aunque la
      // consulta sea vieja: sin esto, pasadas 24 h nadie las volvía a mirar.
      const { data: conPendiente } = await db.from('users').select('id')
        .filter('raw_data->tusdatos->>beneficiarios', 'like', '%fuentesEnCurso%').limit(200)
      const cuentas = [...new Set([
        ...((filas ?? []) as any[]).map(f => String(f?.metadata?.userId ?? '')),
        ...((conPendiente ?? []) as any[]).map(u => String(u?.id ?? '')),
      ].filter(Boolean))].slice(0, 40)
      const inicio = Date.now()
      let cerrados = 0, frenadas = 0
      for (const cu of cuentas) {
        if (Date.now() - inicio > 110_000) break
        try {
          const r: any = await recoger(cu)
          cerrados += r.cerrados
          if (r.pausado || r.limitado) frenadas++
        } catch (e) { console.warn('[sarblock] barrido', cu, String((e as Error)?.message ?? e)) }
      }
      if (frenadas) await auditar('sarblock.barrido_frenado', { motivo: 'limite_429', cuentasFrenadas: frenadas, cuentas: cuentas.length, cerrados })
      let riskCerradas = 0
      try { riskCerradas = await cerrarRiskAtascadas(inicio + 120_000) } catch (e) { console.warn('[sarblock] barrido risk', String((e as Error)?.message ?? e)) }
      let riskCompletadas = 0
      try { riskCompletadas = await completarRiskIncompletas(inicio + 125_000) } catch (e) { console.warn('[sarblock] barrido risk incompletas', String((e as Error)?.message ?? e)) }
      let cartera: unknown = null
      try { cartera = await carteraVuelta(inicio + 130_000) } catch (e) { console.warn('[sarblock] barrido cartera', String((e as Error)?.message ?? e)) }
      // Una tanda de personas del padrón juzgadas con una matriz anterior:
      // así un cambio de matriz llega a los envíos sin esperar a que alguien
      // abra el panel (gratis: sale del catálogo guardado).
      let rejuzgadas = 0
      try {
        const { data: viejas } = await db.from('risk_registry').select('doc_type, doc_number')
          .or(`criterio.is.null,criterio.neq.${CRITERIO}`).not('ficha->sarblock', 'is', null)
          .order('altos', { ascending: false }).limit(15)
        for (const v of (viejas ?? []) as any[]) {
          if (Date.now() - inicio > 138_000) break
          if (await rejuzgarDocumento(String(v.doc_type), String(v.doc_number))) rejuzgadas++
        }
      } catch (e) { console.warn('[sarblock] barrido rejuzgar', String((e as Error)?.message ?? e)) }
      return json({ ok: true, cuentas: cuentas.length, cerrados, ...(frenadas ? { frenadas } : {}), riskCerradas, riskCompletadas, cartera, rejuzgadas })
    }

    if (accion === 'estado') {
      { const no = await sobreCuenta(req, yo, uid); if (no) return no }
      const c = await leerConfig()
      const raw = await leerRaw(uid)
      const benefs: Record<string, any> = {}
      for (const [k, f] of Object.entries(raw?.tusdatos?.beneficiarios ?? {})) benefs[k] = verFicha(f, yo.esAdmin, c.soloBloquearAlto === true)
      return json({ ok: true, activo: c.activo, enLaPrueba: enLaPrueba(c, uid), proveedor: 'sarblock', beneficiarios: benefs })
    }

    if (accion === 'verificar_beneficiario') {
      { const no = await sobreCuenta(req, yo, uid); if (no) return no }
      const c = await leerConfig()
      if (!c.activo || !enLaPrueba(c, uid)) return json({ ok: true, omitido: 'Sarblock no está activo para esta cuenta' })
      if (!yo.esAdmin && !docEnContactos(await leerRaw(uid), String(body.documento ?? ''))) return json({ ok: false, motivo: 'Ese documento no es de un beneficiario inscrito.' }, 403)
      return json(await lanzar(uid, { documento: String(body.documento ?? ''), tipoDocumento: String(body.tipoDocumento ?? 'CC'), nombre: body.nombre }, c, yo.esAdmin, body.forzar === true))
    }

    if (accion === 'verificar_pendientes') {
      { const no = await sobreCuenta(req, yo, uid); if (no) return no }
      const c = await leerConfig()
      if (!c.activo || !enLaPrueba(c, uid)) return json({ ok: true, omitido: 'Sarblock no está activo para esta cuenta', pendientes: 0 })
      // Lo lanza un sondeo automático: en pausa espera a la próxima vuelta,
      // SALVO los beneficiarios recién inscritos (sin ficha), que se lanzan
      // igual (ver «soloNuevos» abajo).
      const pausado = await enPausa()
      const raw = await leerRaw(uid)
      const fichas = raw?.tusdatos?.beneficiarios ?? {}
      const contactos: any[] = Array.isArray(raw?.mouvContacts) ? raw.mouvContacts : []
      const limite = Math.max(1, Math.min(10, Number(body.limite ?? 4) || 4))
      // Un NIT con DV pegado tiene su ficha por los 9 dígitos base. Si en una
      // de las dos llaves quedó una ficha ARCHIVADA (la del beneficiario
      // borrado) y en la otra la vigente, manda la vigente.
      const fichaDe = (x: any) => fichaQueManda(fichas[soloDigitos(x.docNumber)], fichas[docPadron(String(x.docNumber), String(x.docType ?? 'CC'))])
      // Ficha con OTRO nombre que el inscrito: se borró y se volvió a
      // inscribir corregido. lanzar() la vuelve a juzgar (gratis si es de
      // Sarblock; con una consulta nueva si es de la época de TusDatos). Si
      // otro contacto con el mismo documento sí tiene el nombre de la ficha,
      // no se toca (si no, dos contactos se la quitarían cada vuelta).
      const renombrado = (x: any) => {
        const f = fichaDe(x)
        if (!f || f.estado !== 'finalizado' || !x.name || mismoNombre(x.name, f.nombreInscrito)) return false
        // Las de TusDatos solo si se sabe con qué nombre se juzgaron.
        if (f.proveedor !== 'sarblock' && !f.nombreInscrito) return false
        const d = soloDigitos(x.docNumber)
        return !contactos.some((o: any) => soloDigitos(o?.docNumber) === d && mismoNombre(o?.name, f.nombreInscrito))
      }
      // Una ficha en error (el lanzamiento falló: Sarblock caído, sin saldo,
      // un timeout) se relanza sola. Antes no entraba aquí ni en el barrido:
      // quedaba en "SIN RESULTADO" para siempre con Enviar apagado, aunque la
      // pantalla dijera que se estaba reintentando (caso Ider Luna,
      // 2026-11-05). Espera creciente (5, 10, 20… min, tope 6 h) para no
      // martillar a Sarblock, y desde el octavo intento queda para
      // Cumplimiento. Un error de Sarblock no cobra el crédito.
      // También las que fallaron por el cupo antes de existir la marca
      // porLimite (su detalle trae el error de Sarblock).
      const porLimiteF = (f: any) => f?.estado === 'error' && (f.porLimite === true || /RATE_LIMIT/i.test(String(f.detalle ?? '')))
      const errorVencido = (f: any) => {
        // 'expirado': ver lanzar (lo dejaba TusDatos sobre una de Sarblock).
        if (f?.estado === 'expirado' && f?.proveedor === 'sarblock') return true
        if (f?.estado !== 'error') return false
        // Falló por el cupo de Sarblock (429): se reintenta a los 30 s.
        if (porLimiteF(f)) return Date.now() - (Date.parse(f.at) || 0) >= 30_000
        const n = Number(f.intentos ?? 1)
        if (n >= 8) return false
        const espera = Math.min(5 * 60_000 * 2 ** (n - 1), 6 * 3600_000)
        return Date.now() - (Date.parse(f.at) || 0) >= espera
      }
      // Ficha de la época de TusDatos que no bloquea (23 nov): ya no habilita
      // envíos. Antes se reverificaba solo al intentar enviar, y la pantalla
      // mostraba «Por actualizar» hasta entonces; ahora se reverifica sola al
      // abrir Beneficiarios. Los bloqueos de TusDatos (riesgo alto, nombre o
      // documento) se quedan como están: esos los resuelve Cumplimiento.
      const tusdatosPorActualizar = (f: any) => !!f && f.estado === 'finalizado' && f.proveedor !== 'sarblock'
        && f.operable !== false && f.categoria !== 'alto' && f.nombreCoincide !== false && f.documentoVigente !== false
      // Archivada = la de un beneficiario borrado; si vuelve a estar inscrito
      // se retoma (del padrón, sin costo, si sigue vigente).
      const faltan = contactos.filter(x => x?.accountKind !== 'wallet' && soloDigitos(x?.docNumber)
        && (!fichaDe(x) || fichaDe(x).estado === 'archivado' || errorVencido(fichaDe(x)) || renombrado(x) || tusdatosPorActualizar(fichaDe(x))))
      // 30 dic: el barrido de fuentes faltantes chocaba con el 429 cada ~5 min
      // y las pausas se encadenaban. Como esta acción se saltaba entera en
      // pausa, el beneficiario recién inscrito se quedaba sin consulta hasta
      // 20 min (caso Erika Valencia, BORA): los envíos rebotaban con
      // «verificando» y parecía que no estuviera inscrito. El cupo en pausa
      // es para lo que pide una persona, y un beneficiario nuevo es eso:
      // se lanza igual (máximo 2 por vuelta). Lo demás (errores, renombres,
      // fichas viejas) sí espera.
      const lista = pausado
        ? faltan.filter(x => { const f = fichaDe(x); return !f || f.estado === 'archivado' || porLimiteF(f) }).slice(0, 2)
        : faltan.slice(0, limite)
      if (pausado && !lista.length) return json({ ok: true, omitido: 'pausa por el cupo de Sarblock', pausado: true })
      let lanzados = 0, tope = false
      for (const x of lista) {
        const r: any = await lanzar(uid, { documento: String(x.docNumber), tipoDocumento: String(x.docType ?? 'CC'), nombre: x.name }, c, yo.esAdmin)
        if (r.tope) { tope = true; break }
        if (r.ok && !r.yaExistia) lanzados++
      }
      return json({ ok: true, lanzados, pendientes: Math.max(0, faltan.length - lista.length), ...(tope ? { tope: true } : {}), ...(pausado ? { pausado: true } : {}) })
    }

    if (accion === 'recoger_pendientes') {
      { const no = await sobreCuenta(req, yo, uid); if (no) return no }
      return json(await recoger(uid))
    }

    if (accion === 'hallazgos') {
      // Sarblock trae el catálogo entero en la misma respuesta: el detalle ya
      // está en la ficha. Las fichas viejas de TusDatos se leen igual.
      { const no = await sobreCuenta(req, yo, uid); if (no) return no }
      const f = (await leerRaw(uid))?.tusdatos?.beneficiarios?.[soloDigitos(body.documento)]
      return json(f ? { ok: true, hallazgos: f.hallazgos ?? [], deCache: true } : { ok: false, motivo: 'No hay consulta guardada para ese documento.' })
    }

    if (accion === 'archivar_beneficiario') {
      // Se archiva, no se borra: el resultado queda para cumplimiento.
      { const no = await sobreCuenta(req, yo, uid); if (no) return no }
      // Un NIT llega con el DV pegado y la ficha está por los 9 dígitos base:
      // sin esto no se archivaba, y al volver a inscribirlo se reutilizaba
      // la ficha vieja con el nombre viejo.
      // Se archivan LAS DOS si están: la de la época de TusDatos (con DV) y
      // la de Sarblock (base). Con una sola, la otra seguía mandando.
      const rawArch = await leerRaw(uid)
      const fichas = rawArch?.tusdatos?.beneficiarios ?? {}
      // Archivar abre la puerta a borrar el contacto (la base solo protege los
      // de ficha 'finalizado'). Se puede a propósito —un beneficiario inscrito
      // con el tipo de documento equivocado tiene que poder corregirse—, pero
      // si la ficha era de riesgo ALTO o documento no vigente, sus datos
      // bancarios no se pueden perder con el contacto: van copiados en la
      // ficha archivada, para Cumplimiento.
      const d0 = soloDigitos(body.documento)
      const contactosDelDoc = (Array.isArray(rawArch?.mouvContacts) ? rawArch.mouvContacts : [])
        .filter((x: any) => { const c = soloDigitos(x?.docNumber); return !!c && (c === d0 || c.slice(0, -1) === d0 || d0.slice(0, -1) === c) })
        .slice(0, 5)
      for (const doc of new Set([d0, normDoc(body.documento)])) {
        const f = doc ? fichas[doc] : null
        if (!vigenteF(f)) continue
        const sensible = f?.categoria === 'alto' || f?.documentoVigente === false || f?.operable === false
        await guardarFicha(uid, doc, { ...f, estado: 'archivado', archivadoAt: new Date().toISOString(), motivoArchivo: String(body.motivo ?? '').slice(0, 300) || null,
          archivadoPor: yo.userId ?? 'servidor', ...(sensible && contactosDelDoc.length ? { contactosArchivados: contactosDelDoc } : {}) })
        if (sensible) await auditar('sarblock.beneficiario_sensible_archivado', { userId: uid, por: yo.userId ?? null, documento: doc, categoria: f?.categoria ?? null, documentoVigente: f?.documentoVigente ?? null, contactos: contactosDelDoc.length })
      }
      return json({ ok: true })
    }

    // ── Lincoin Risk prepago (risk.ts) ───────────────────────────────────
    if (accion.startsWith('risk_') || accion.startsWith('admin_risk_') || accion === 'admin_sarblock_uso') { const r = await risk(req, yo, uid, accion, body); return r instanceof Response ? r : json(r) }

    // ── Cartera en Sarblock (cartera.ts) ─────────────────────────────────
    if (accion.startsWith('cartera_')) {
      const no = await exigirAdmin(req, yo); if (no) return no
      if (accion === 'cartera_config_get') return json({ ok: true, config: await K.leerConfigCartera(db) })
      if (accion === 'cartera_config_set') {
        const previa = await K.leerConfigCartera(db)
        const nueva = K.normalizarConfigCartera(previa, body.config ?? {})
        const { error } = await db.from('system_config').upsert({ key: K.CONFIG_KEY_CARTERA, value: JSON.stringify(nueva) }, { onConflict: 'key' })
        if (error) return json({ ok: false, motivo: 'No se pudo guardar la configuración.' })
        cfgCartera = { valor: nueva, leido: Date.now() }
        await auditar('sarblock.cartera_config', { por: yo.userId, antes: previa, despues: nueva })
        return json({ ok: true, config: nueva })
      }
      // Las cuentas verificadas con su estado en Sarblock. Solo lectura.
      if (accion === 'cartera_lista') {
        const pagina = Math.max(1, Number(body.pagina) || 1), porPagina = 50
        // Sin las fichas AML (pesan: traen el catálogo de cada consulta).
        let q = db.from('users').select(K.COLS_CUENTA, { count: 'exact' })
          .in('role', K.ROLES_CLIENTE).in('kyc_status', K.KYC_VERIFICADO)
        const texto = String(body.q ?? '').trim().replace(/[%,()]/g, '')
        if (texto) q = q.or(`company_name.ilike.%${texto}%,full_name.ilike.%${texto}%,email.ilike.%${texto}%,tax_id.ilike.%${texto}%,doc_number.ilike.%${texto}%`)
        if (body.filtro === 'sin') q = q.is('raw_data->sarblock->kyc', null)
        else if (body.filtro === 'con') q = q.not('raw_data->sarblock->kyc', 'is', null)
        const { data, count, error } = await q.order('created_at', { ascending: false }).range((pagina - 1) * porPagina, pagina * porPagina - 1)
        if (error) return json({ ok: false, motivo: 'No se pudo leer la cartera.' })
        const filas = ((data ?? []) as any[]).map(u => {
          const k = u.sb?.kyc ?? null, regs = u.sb?.beneficiarios ?? {}
          const d = K.datosDeCuenta(u)
          return { id: u.id, nombre: u.company_name || u.rdEmpresa || u.full_name || u.name || u.email, documento: u.tax_id || u.rdNit || u.doc_number || null,
            tipo: u.role === 'business' ? 'juridica' : 'natural', creado: u.created_at,
            sarblock: k ? { fase: k.fase, customerId: k.customerId ?? null, nivel: k.nivel ?? null, estado: k.clienteStatus ?? null, error: k.error ?? null, actualizado: k.actualizado ?? null } : null,
            faltaDato: 'motivo' in d ? d.motivo : null,
            beneficiarios: { registrados: Object.values(regs).filter((r: any) => r?.id).length,
              conError: Object.values(regs).filter((r: any) => !r?.id && r?.error).length } }
        })
        return json({ ok: true, total: count ?? 0, pagina, paginas: Math.max(1, Math.ceil((count ?? 0) / porPagina)), filas })
      }
      // Dar de alta (o avanzar) UNA cuenta. Si no tiene proceso, COBRA un
      // crédito: la pantalla lo confirma antes.
      if (accion === 'cartera_alta') {
        if (!uid) return json({ ok: false, motivo: 'Falta la cuenta.' })
        if (body.confirmado !== true) return json({ ok: false, motivo: 'Confirma que se gasta una consulta de Sarblock.' })
        const r = await carteraCuenta(uid, true)
        await auditar('sarblock.cartera_alta_manual', { por: yo.userId, userId: uid, ...r })
        return json(r)
      }
      // Lote: las cuentas verificadas que aún no están en Sarblock, hasta 20
      // por vez (cada una cobra un crédito).
      if (accion === 'cartera_alta_lote') {
        if (body.confirmado !== true) return json({ ok: false, motivo: 'Confirma cuántas consultas de Sarblock se gastan.' })
        const cantidad = Math.max(1, Math.min(20, Math.floor(Number(body.cantidad) || 0)))
        const { data: sin } = await db.from('users').select(K.COLS_CUENTA).in('role', K.ROLES_CLIENTE).in('kyc_status', K.KYC_VERIFICADO)
          .is('raw_data->sarblock->kyc', null).order('created_at', { ascending: true }).limit(cantidad * 2)
        let lanzadas = 0, omitidas = 0
        const errores: { id: string; motivo: string }[] = []
        const inicio = Date.now()
        for (const u of (sin ?? []) as any[]) {
          if (lanzadas >= cantidad || Date.now() - inicio > 100_000) break
          if ('motivo' in K.datosDeCuenta(u)) { omitidas++; continue }
          try {
            const r = await carteraCuenta(u.id, true)
            if (r.ok) lanzadas++; else errores.push({ id: u.id, motivo: String(r.motivo ?? '') })
          } catch (e) { if (esLimite(e)) break; errores.push({ id: u.id, motivo: String((e as Error)?.message ?? e).slice(0, 160) }) }
        }
        await auditar('sarblock.cartera_lote', { por: yo.userId, pedidas: cantidad, lanzadas, omitidas, errores: errores.length })
        return json({ ok: true, lanzadas, omitidas, errores })
      }
      // Las consultas de Risk ya hechas (últimos 3 meses: después Sarblock
      // ya no acepta el screening para el alta). No lanza screenings: si
      // Sarblock no acepta la consulta vieja, queda anotado.
      if (accion === 'cartera_risk_lote') {
        const desde = new Date(Date.now() - 88 * 86400_000).toISOString()
        const { data: filas } = await db.from('risk_consultas').select('id, user_id, tipo_persona, tipo_documento, documento, nombre_escrito, nombre_oficial, ficha')
          .eq('estado', 'lista').gte('at', desde).is('ficha->sarblockCliente', null).order('at', { ascending: false }).limit(40)
        let registrados = 0, existian = 0, fallidos = 0
        const inicio = Date.now()
        for (const f of (filas ?? []) as any[]) {
          if (Date.now() - inicio > 100_000) break
          try {
            const r = await K.registrarClienteRisk(cliente(), db, f, f.ficha)
            if (r?.existia) existian++; else if (r?.id) registrados++; else if (r) fallidos++
          } catch (e) { if (esLimite(e)) break; fallidos++ }
        }
        await auditar('sarblock.cartera_risk_lote', { por: yo.userId, revisadas: (filas ?? []).length, registrados, existian, fallidos })
        return json({ ok: true, revisadas: (filas ?? []).length, registrados, existian, fallidos })
      }
      // Avanzar y registrar beneficiarios de una cuenta que ya está (gratis).
      if (accion === 'cartera_avanzar') {
        if (!uid) return json({ ok: false, motivo: 'Falta la cuenta.' })
        return json(await carteraCuenta(uid, false))
      }
      return json({ error: `Acción desconocida: ${accion}` }, 400)
    }

    // ── Administración ───────────────────────────────────────────────────
    if (accion === 'config_get') {
      const no = await exigirAdmin(req, yo); if (no) return no
      return json({ ok: true, config: await leerConfig(), credencial: SB_KEY ? 'configurada' : 'falta' })
    }
    if (accion === 'config_set') {
      const no = await exigirAdmin(req, yo); if (no) return no
      const c = { ...(await leerConfig()), ...(body.config ?? {}) } as Config
      await db.from('system_config').upsert({ key: CONFIG_KEY, value: JSON.stringify(c) }, { onConflict: 'key' })
      await auditar('sarblock.config', { por: yo.userId, activo: c.activo, cuentas: c.soloEstosUsuarios?.length ?? 0 })
      return json({ ok: true, config: c })
    }
    if (accion === 'uso') {
      const no = await exigirAdmin(req, yo); if (no) return no
      return json({ ok: true, saldo: saldoScreening(await cliente().consumo()) })
    }
    // ── Reintentar desde la bandeja (Cumplimiento, admin o colaborador) ──
    // Para las fichas pegadas en "Verificando": consultando, o cerradas con
    // una fuente pendiente / PARTIAL. El botón "Reintentar consulta" de
    // antes no servía para estas: la ficha ya tenía resultado y respondía
    // "ya existía". A mano se permiten hasta 4 consultas nuevas por ficha.
    if (accion === 'reintentar_fuente') {
      const no = await exigirAdmin(req, yo); if (no) return no
      const doc = soloDigitos(body.documento)
      if (!uid || !doc) return json({ ok: false, error: 'Falta userId o documento' }, 400)
      const f = (await leerRaw(uid))?.tusdatos?.beneficiarios?.[doc]
      if (!f) return json({ ok: false, error: 'No hay consulta guardada para ese documento.' }, 404)
      if (f.proveedor !== 'sarblock' || !f.jobid) return json({ ok: false, error: 'Esta consulta no es de Sarblock o no tiene id de check.' }, 400)
      if (f.estado === 'procesando') {
        if (body.usarAnterior === true) {
          const r = await usarCheckAnterior(uid, doc, f, yo.userId)
          return r.ok ? json({ ok: true, resultado: 'anterior' }) : json({ ok: false, error: r.motivo }, 409)
        }
        const r = await recoger(uid, String(f.jobid), true)
        await auditar('sarblock.reintento_manual', { por: yo.userId, userId: uid, documento: doc, accion: 'leer', cerrados: r?.cerrados ?? 0, ...((r as any)?.limitado ? { limitado: true } : {}) })
        // Si sigue consultando y es una consulta relanzada por una fuente, la
        // pantalla ofrece volver al resultado anterior (usarCheckAnterior).
        const anterior = !(r as any)?.cerrados && f.relanzamientosFuente ? await checkAnteriorDe(uid, doc, String(f.jobid)) : null
        return json({ ok: true, resultado: (r as any)?.cerrados ? 'cerrada' : (r as any)?.limitado ? 'limitado' : 'sigue_consultando', ...(anterior ? { hayAnterior: true } : {}) })
      }
      if (!fichaIncompleta(f)) return json({ ok: false, error: 'Esta consulta ya está completa: no hay nada que reintentar.' }, 400)
      const r = await reintentarFuente(uid, doc, f, 4, yo.userId)
      await auditar('sarblock.reintento_manual', { por: yo.userId, userId: uid, documento: doc, accion: r })
      if (r === 'limite') return json({ ok: false, error: 'Sarblock está al límite de consultas. Intenta en un minuto.' }, 429)
      return json({ ok: true, resultado: r })
    }

    if (accion === 'retraducir') {
      // Vuelve a juzgar con la matriz vigente las fichas guardadas de una
      // cuenta, desde el catálogo que ya se pagó: no llama a Sarblock.
      const no = await exigirAdmin(req, yo); if (no) return no
      if (!uid) return json({ error: 'Falta userId' }, 400)
      const fichas: Record<string, any> = (await leerRaw(uid))?.tusdatos?.beneficiarios ?? {}
      let n = 0
      for (const [doc, f] of Object.entries(fichas)) {
        if (f?.proveedor !== 'sarblock' || f.estado !== 'finalizado') continue
        const nueva = rejuzgar(f, { documento: doc, tipoDocumento: f.tipoDocumento, nombre: f.nombreInscrito })
        if (!nueva) continue
        await guardarFicha(uid, doc, conDecision(nueva, f))
        n++
      }
      await auditar('sarblock.retraducir', { por: yo.userId, userId: uid, fichas: n })
      return json({ ok: true, retraducidas: n })
    }

    return json({ error: `Acción desconocida: ${accion}` }, 400)
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
