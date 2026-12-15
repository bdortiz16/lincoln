// ══════════════════════════════════════════════════════════════════
//  Terceros restringidos (facturación en Siigo, por empresa)
//
//  15 dic, pedido del equipo: el contador de una empresa marca terceros a los
//  que NO se les emite factura en Siigo. El movimiento con ese tercero queda
//  con factura_estado 'restringida' y se ve en «Facturas restringidas»; no
//  se manda nada a Siigo. Quitar la restricción solo cambia lo que viene: lo
//  ya restringido sigue así (decisión del 15 dic), por eso 'restringida' no
//  está entre los estados que se vuelven a emitir.
//
//  Aquí va solo la lógica pura (normalizar documentos y comparar), para
//  probarla sin base de datos. La lectura y escritura están en `facturacion`.
// ══════════════════════════════════════════════════════════════════

export type TerceroRestringido = {
  doc: string          // solo dígitos/letras, tal como se restringió
  nombre: string
  por: string          // id del contador que lo restringió
  porNombre?: string
  at: string           // ISO
}

const PESOS_NIT = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71]
function dvNit(base: string): number | null {
  if (!base.length || base.length > 15) return null
  let suma = 0
  for (let i = 0; i < base.length; i++) suma += Number(base[base.length - 1 - i]) * PESOS_NIT[i]
  const r = suma % 11
  return r > 1 ? 11 - r : r
}

/** El documento limpio: sin puntos, guiones ni espacios, en mayúsculas
 *  (un pasaporte puede traer letras). */
export const limpiarDoc = (s: unknown): string => String(s ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 20)

/** La clave con la que se comparan dos documentos. Un NIT llega con o sin
 *  dígito de verificación (900981336 y 9009813362 son el mismo, como en las
 *  fichas de Amatista del 14 dic): si el décimo dígito ES el DV de los nueve,
 *  se quita. Una cédula de 10 dígitos cuyo último dígito no cuadra como DV
 *  se deja entera (no se confunde con otra persona). */
export function claveDoc(s: unknown): string {
  const d = limpiarDoc(s)
  if (/^\d{10}$/.test(d) && dvNit(d.slice(0, 9)) === Number(d[9])) return d.slice(0, 9)
  return d
}

/** ¿Alguno de estos documentos está restringido? Devuelve el registro. */
export function buscarRestringido(lista: TerceroRestringido[], docs: unknown[]): TerceroRestringido | null {
  const claves = new Set(docs.map(claveDoc).filter(d => d.length >= 5))
  if (!claves.size) return null
  return lista.find(r => claves.has(claveDoc(r.doc))) ?? null
}

/** Lee la lista guardada, descartando lo que no tenga forma. */
export function normalizarLista(v: unknown): TerceroRestringido[] {
  const arr = Array.isArray(v) ? v : Array.isArray((v as any)?.terceros) ? (v as any).terceros : []
  const vistos = new Set<string>()
  const out: TerceroRestringido[] = []
  for (const x of arr) {
    const doc = limpiarDoc(x?.doc)
    const k = claveDoc(doc)
    if (k.length < 5 || vistos.has(k)) continue
    vistos.add(k)
    out.push({ doc, nombre: String(x?.nombre ?? '').trim().slice(0, 200) || doc, por: String(x?.por ?? ''), ...(x?.porNombre ? { porNombre: String(x.porNombre).slice(0, 200) } : {}), at: String(x?.at ?? '') })
  }
  return out
}

export const MSG_RESTRINGIDA = (r: TerceroRestringido) =>
  `Tercero restringido por el contador (${r.nombre} · ${r.doc}): no se emite factura en Siigo.`
