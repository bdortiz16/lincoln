// ══════════════════════════════════════════════════════════════════
//  Resultado parcial de Sarblock: ¿frena el envío o no?
//
//  Desde el 12 nov, sin todas las fuentes no sale plata: ese día un envío de
//  28 M salió con un «medio» parcial y, media hora después, la Rama Judicial
//  trajo un proceso penal (riesgo alto).
//
//  23 dic (decisión del dueño): frenar por CUALQUIER fuente pendiente paraba
//  flujos sin razón. Ahora:
//   - riesgo bajo o sin hallazgos: pasa aunque falte cualquier fuente;
//   - medio que no retiene (p. ej. solo BDME): pasa solo si lo que falta NO
//     es Rama Judicial, Policía ni Procuraduría, las tres que pueden volver
//     alto a alguien (lo del 12 nov fue un medio);
//   - medio normal: igual que el que no retiene si está prendido «Bloquear
//     solo riesgo alto» (Admin → Sarblock): con el interruptor el medio ya
//     no frena, así que la fuente pendiente tampoco lo frena, salvo que sea
//     una de las tres legales;
//   - medio con el interruptor apagado, alto o identidad mal: sigue frenado
//     y Cumplimiento lo puede aprobar (también en curso). El barrido
//  sigue leyendo la ficha: si la fuente llega con riesgo alto, los envíos
//  siguientes se frenan como siempre.
// ══════════════════════════════════════════════════════════════════

const FUENTES_LEGALES = new Set(['co_rama_judicial', 'co_policia', 'co_procuraduria'])
const SIN_RESPUESTA = new Set(['UNAVAILABLE', 'ERROR'])

/** ¿Le falta alguna de las fuentes legales? Si la ficha está incompleta pero
 *  no se sabe qué fuente falta, se asume que sí (se frena). */
export function faltaFuenteLegal(f: any): boolean {
  const catalogo: any[] = Array.isArray(f?.sarblock?.catalog) ? f.sarblock.catalog : []
  const faltan = catalogo.filter(e => SIN_RESPUESTA.has(String(e?.status ?? '')))
  if (!faltan.length) return true
  return faltan.some(e => FUENTES_LEGALES.has(String(e?.code ?? '')))
}

/** Ficha cerrada con fuentes pendientes cuyo resultado deja pasar el envío. */
export function pasaConFuentePendiente(f: any, opts: { soloBloquearAlto?: boolean } = {}): boolean {
  if (f?.proveedor !== 'sarblock' || f?.estado !== 'finalizado') return false
  if (f.nombreCoincide === false || f.documentoVigente === false || f.operable === false) return false
  const cat = String(f.categoria ?? '')
  if (cat === 'bajo' || cat === 'ninguno' || cat === 'informativo') return true
  return cat === 'medio' && (f.retiene === false || opts.soloBloquearAlto === true) && !faltaFuenteLegal(f)
}
