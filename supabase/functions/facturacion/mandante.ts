// Lógica pura del MANDANTE (PSP facturado a quien encargó el pago) y del
// «tercero por ítem» de Siigo. Sin base de datos ni red: la usa index.ts y
// se prueba sola en mandante.test.ts.

// Documentos con que se registra un mandante, con su código de Siigo (el
// id_type de la tabla de la DIAN). Solo numéricos: el número se guarda en
// dígitos en todo el flujo de la factura.
export const TIPOS_MANDANTE: Record<string, { idType: string; nombre: string; min: number; max: number }> = {
  NIT: { idType: '31', nombre: 'NIT', min: 9, max: 10 },
  CC: { idType: '13', nombre: 'Cédula de ciudadanía', min: 5, max: 10 },
  CE: { idType: '22', nombre: 'Cédula de extranjería', min: 4, max: 10 },
  PPT: { idType: '48', nombre: 'Permiso por protección temporal', min: 5, max: 15 },
}
// Los de persona: a ellos Siigo los crea con nombres y apellidos aparte.
const TIPOS_PERSONA = new Set(['CC', 'CE', 'PPT'])

// Los mismos caracteres que se aceptan en el nombre del mandante.
const RE_NOMBRE = /^[\p{L}\p{N} .,&'()\-]+$/u
const RE_EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[^\s@.]{2,}$/
const limpio = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim()

export type DatosPersonaMandante = { nombres?: string; apellidos?: string; email?: string }

// Valida lo NUEVO del mandante (nombres, apellidos, correo). Todo es
// opcional: un body viejo (solo nombre) sigue pasando igual. Nombres y
// apellidos solo aplican a persona (CC/CE/PPT): con NIT se ignoran, la
// empresa va con su razón social. Si viene uno, tiene que venir el otro: un
// mandante a medias saldría en Siigo con «.» de apellido.
export function validarDatosPersona(m: any, tipoDoc: string): { ok: true; datos: DatosPersonaMandante } | { ok: false; error: string } {
  const datos: DatosPersonaMandante = {}
  if (TIPOS_PERSONA.has(tipoDoc)) {
    const nombres = limpio(m?.nombres), apellidos = limpio(m?.apellidos)
    if (nombres || apellidos) {
      if (!nombres || !apellidos) return { ok: false, error: 'Escribe los nombres y los apellidos del mandante (los dos).' }
      for (const [v, que] of [[nombres, 'los nombres'], [apellidos, 'los apellidos']] as const) {
        if (v.length > 100 || !RE_NOMBRE.test(v)) return { ok: false, error: `Revisa ${que} del mandante: hasta 100 caracteres, con letras, números y . , & ' ( ) -.` }
      }
      if (`${nombres} ${apellidos}`.length > 150) return { ok: false, error: 'Los nombres y apellidos del mandante juntos pasan de 150 caracteres.' }
      datos.nombres = nombres
      datos.apellidos = apellidos
    }
  }
  const email = String(m?.email ?? '').trim().toLowerCase()
  if (email) {
    if (email.length > 120 || !RE_EMAIL.test(email)) return { ok: false, error: 'El correo del mandante no es válido. Revísalo o déjalo vacío.' }
    datos.email = email
  }
  return { ok: true, datos }
}

// La contraparte con que se le factura al mandante guardado en
// destinatario.mandante. Antes se armaba igual en dos lugares (emitir uno y
// el lote); quedó aquí para que los dos lleven lo mismo (nombres,
// apellidos y correo incluidos). null si no hay mandante con documento.
export type ContraparteMandante = { identification: string; nombre: string; esEmpresa: boolean; idType?: string; email?: string; nombres?: string; apellidos?: string }
export function contraparteMandante(dest: any): ContraparteMandante | null {
  const m = dest?.tipo === 'mandante' ? dest?.mandante : null
  if (!m?.documento) return null
  const tipoDoc = String(m.tipoDoc ?? '')
  const esEmpresa = tipoDoc === 'NIT'
  const tipoM = TIPOS_MANDANTE[tipoDoc]
  const nombres = limpio(m.nombres), apellidos = limpio(m.apellidos)
  const email = String(m.email ?? '').trim()
  return {
    identification: String(m.documento), nombre: String(m.nombre ?? ''), esEmpresa,
    ...(tipoM && !esEmpresa ? { idType: tipoM.idType } : {}),
    ...(!esEmpresa && nombres && apellidos ? { nombres, apellidos } : {}),
    ...(email ? { email } : {}),
  }
}

// Un comprobante del catálogo (facturacion_config.catalogos.documentos[]).
// active y customer_by_item se guardan tal cual los manda Siigo; si no los
// manda (Siigo no documenta customer_by_item), null = no se sabe.
const boolONull = (v: unknown): boolean | null => v === true || v === 'true' ? true : v === false || v === 'false' ? false : null
export function documentoCatalogo(d: any, clase: string) {
  return {
    id: d?.id, code: d?.code, name: d?.name, clase,
    electronic: d?.electronic_type ?? d?.electronic ?? null,
    active: boolONull(d?.active),
    customer_by_item: boolONull(d?.customer_by_item),
  }
}

const delCatalogo = (documentos: unknown, id: unknown) =>
  (Array.isArray(documentos) ? documentos : []).find((d: any) => d && String(d.id) === String(id)) ?? null

// ¿El comprobante admite tercero por ítem? true/false solo si el catálogo lo
// dice; null si no está o Siigo no lo informó (catálogos viejos tampoco lo
// traen). Solo false frena antes de mandar: lo desconocido se intenta.
export function customerByItemDe(documentos: unknown, id: unknown): boolean | null {
  const d: any = delCatalogo(documentos, id)
  return d ? boolONull(d.customer_by_item) : null
}

// Cómo se nombra el comprobante en el mensaje: «FV-2 · Factura (id 123)» si
// está en el catálogo, si no solo el id.
export function etiquetaComprobante(documentos: unknown, id: unknown): string {
  const d: any = delCatalogo(documentos, id)
  if (!d) return `id ${id}`
  return `${d.code ? `${d.code} · ` : ''}${d.name ?? 'sin nombre'} (id ${d.id})`
}

// Siigo responde «document_settings · stamp.send» (no un error de
// items.customer) cuando el comprobante NO tiene «Manejar terceros por ítem»
// y la factura trae items[].customer: con el mismo comprobante, las de
// mandato sin tercero por ítem salen aceptadas y la que lo llevó falló así.
export const MSG_SIN_TERCERO_POR_ITEM = 'El comprobante de factura de tu Siigo ({comprobante}) no tiene activo «Manejar terceros por ítem», y la factura de un mandato lo necesita para poner la línea de ingresos para terceros a nombre de quien recibió la plata. No se creó ninguna factura. Actívalo en Siigo Nube (Configuración → Comprobantes → ese comprobante) y vuelve a emitir.'
export const msgSinTerceroPorItem = (comprobante: string) => MSG_SIN_TERCERO_POR_ITEM.replace('{comprobante}', comprobante)

// ¿El cuerpo mandado a Siigo lleva tercero en alguna línea?
export function llevaTerceroPorItem(cuerpo: any): boolean {
  const items = Array.isArray(cuerpo?.items) ? cuerpo.items : []
  return items.some((it: any) => it?.customer != null && typeof it.customer === 'object' && String(it.customer.identification ?? '').trim() !== '')
}

// El rechazo de Siigo es el de document_settings / stamp.send (crudo o ya
// traducido por motivoDe a MSG_COMPROBANTE_NO_ELECTRONICO).
export const esRechazoDocumentSettings = (motivo: unknown) => /document_settings|stamp\.send/i.test(String(motivo ?? ''))
