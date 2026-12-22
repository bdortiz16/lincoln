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

export function aprobacionVigente(f: any): boolean {
  const d = f?.decisionManual
  if (!d || d.decision !== 'aprobar') return false
  if (d.enCurso === true) {
    const est = String(f?.estado ?? '')
    // Un documento mal escrito no se arregla con una aprobación.
    if (est === 'documento_invalido') return false
    if (est !== 'finalizado') return true
    return f?.categoria !== 'alto' && f?.nombreCoincide !== false && f?.documentoVigente !== false
  }
  if ((d.categoriaEntonces ?? null) !== (f?.categoria ?? null)) return false
  if ('nombreCoincideEntonces' in d && (d.nombreCoincideEntonces ?? null) !== (f?.nombreCoincide ?? null)) return false
  if ('documentoVigenteEntonces' in d && (d.documentoVigenteEntonces ?? null) !== (f?.documentoVigente ?? null)) return false
  return true
}

/** La aprobación se dio con la consulta en curso y el resultado que llegó la
 *  tumbó (riesgo alto o identidad): para avisar a Cumplimiento. */
export const aprobacionEnCursoCaida = (f: any): boolean =>
  f?.decisionManual?.decision === 'aprobar' && f.decisionManual.enCurso === true
  && String(f?.estado ?? '') === 'finalizado' && !aprobacionVigente(f)
