// ── Un NIT, dos fichas de antecedentes ─────────────────────────────────
// Sarblock guarda la ficha de un NIT por sus 9 dígitos base; el contacto
// suele venir con el DV pegado (10 dígitos) y por ese número quedaban otras
// fichas: las de la época de TusDatos y, a veces, consultas que fallaron.
// Con las dos vigentes se tomaba la MÁS RECIENTE, así que una ficha con DV
// en error tapaba la de Sarblock ya terminada: el envío frenaba y
// Cumplimiento mostraba la empresa dos veces (Construcciones Amatista,
// 11 dic). Regla: si la base es de Sarblock, manda la base, salvo que la del
// DV sea un BLOQUEO terminado (riesgo alto, no operable, nombre o documento):
// ese no se esconde, lo decide Cumplimiento.
// Mismo criterio en components/ContactsSection.tsx (fichaAml).

const vigente = (f: any) => !!f && typeof f === 'object' && String(f.estado ?? '') !== 'archivado'

export const fichaBloquea = (f: any): boolean => !!f && String(f.estado ?? '') === 'finalizado'
  && (String(f.categoria ?? '') === 'alto' || f.operable === false || f.nombreCoincide === false || f.documentoVigente === false)

/** ¿La ficha con DV sobra porque ya está la de Sarblock por la base? */
export function sobraConDv(conDv: any, base: any): boolean {
  return vigente(conDv) && vigente(base) && base.proveedor === 'sarblock' && !fichaBloquea(conDv)
}

/** La ficha que manda entre la del número con DV y la de la base. */
export function elegirFichaNit(conDv: any, base: any): any {
  if (conDv === base) return conDv
  if (sobraConDv(conDv, base)) return base
  if (vigente(conDv) && vigente(base)) return (Date.parse(String(base.at ?? '')) || 0) > (Date.parse(String(conDv.at ?? '')) || 0) ? base : conDv
  return vigente(conDv) ? conDv : vigente(base) ? base : (conDv ?? base)
}
