// ══════════════════════════════════════════════════════════════════
//  ¿La aprobación manual de Cumplimiento sigue valiendo?
//
//  Cumplimiento puede aprobar a alguien que el sistema marcó (un falso
//  positivo de la fuente). La aprobación vale contra el veredicto que se tuvo
//  a la vista: si una consulta nueva cambia la categoría o la identidad, deja
//  de valer y el caso vuelve a la bandeja.
//
//  Aprobada CON LA CONSULTA EN CURSO (22 dic, pedido del dueño): Sarblock a
//  veces tarda horas en cerrar un check (Policía y Procuraduría caídas) y
//  Cumplimiento ya verificó a la persona por otro lado. Esa aprobación vale
//  mientras la consulta corre y, cuando llega el resultado, sigue valiendo si
//  salió limpio o de riesgo medio. Si sale de riesgo ALTO, o con el nombre o
//  el documento mal, deja de valer: el caso vuelve a Cumplimiento y el envío
//  se frena hasta que se decida otra vez.
//
//  Antes vivía copiada en tusdatos, sarblock y mouv-proxy (donde sale la
//  plata); ahora las tres leen esta.
// ══════════════════════════════════════════════════════════════════

// Qué tan grave es cada categoría. sin_validar y medio pesan igual pero no
// son intercambiables: pasar de uno al otro es un veredicto distinto.
const PESO: Record<string, number> = { ninguno: 0, informativo: 0, bajo: 1, sin_validar: 2, medio: 2, alto: 3 }
const peso = (c: unknown): number => PESO[String(c ?? '')] ?? 2

export function aprobacionVigente(f: any): boolean {
  const d = f?.decisionManual
  if (!d || d.decision !== 'aprobar') return false
  const est = String(f?.estado ?? '')
  // Un documento mal escrito no se arregla con una aprobación.
  if (est === 'documento_invalido') return false
  if (d.enCurso === true) {
    if (est !== 'finalizado') return true
    return f?.categoria !== 'alto' && f?.nombreCoincide !== false && f?.documentoVigente !== false
  }
  // Aprobada con la consulta cerrada y el barrido la relanzó para traer la
  // fuente que faltaba (23 dic): mientras la consulta nueva corre, la
  // aprobación sigue valiendo. Antes la ficha volvía a CONSULTANDO sin
  // categoría y Cumplimiento tenía que aprobar otra vez.
  if (est !== 'finalizado') return true
  // Deja de valer solo si el veredicto EMPEORÓ o cambió de naturaleza. Que
  // llegue la fuente que faltaba y confirme el nombre (null → true) o baje
  // el riesgo (medio → ninguno, sin_validar → bajo) no es razón para
  // volver a la bandeja: antes cualquier diferencia la tumbaba.
  const antes = d.categoriaEntonces ?? null
  const ahora = f?.categoria ?? null
  if (ahora !== antes && !(peso(ahora) < peso(antes))) return false
  if (f?.nombreCoincide === false && d.nombreCoincideEntonces !== false) return false
  if (f?.documentoVigente === false && d.documentoVigenteEntonces !== false) return false
  return true
}

/** La aprobación se dio con la consulta en curso y el resultado que llegó la
 *  tumbó (riesgo alto o identidad): para avisar a Cumplimiento. */
export const aprobacionEnCursoCaida = (f: any): boolean =>
  f?.decisionManual?.decision === 'aprobar' && f.decisionManual.enCurso === true
  && String(f?.estado ?? '') === 'finalizado' && !aprobacionVigente(f)
