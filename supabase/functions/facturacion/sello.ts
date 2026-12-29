// ── ¿La factura fue a la DIAN? ─────────────────────────────────────
// Cuando Siigo tarda más de un minuto (timeout), a veces deja la factura
// GUARDADA sin enviarla a la DIAN. El reintento la encontraba por la marca
// «Lincoin LC-…» y la registraba como emitida sin mirar el sello, así que
// quedaba emitida en Lincoin y sin validar ante la DIAN (17 facturas de un
// cliente en noviembre). Esto lee el sello (stamp) de Siigo
// y dice si la factura salió hacia la DIAN.
//
// Siigo no documenta los valores de stamp.status. Los que vemos en
// producción al crear son «Sending»; aceptadas y rechazadas los traen con
// esas palabras. Por eso:
//  - con CUFE/CUDE, o un estado de envío/aceptación/rechazo → 'enviada'
//    (un rechazo sí fue a la DIAN: lo maneja la marca 'rechazada').
//  - un estado de borrador/guardada/no enviada → 'sin_enviar'.
//  - sin sello: solo cuenta como 'sin_enviar' cuando quien llama sabe que la
//    fuente trae el sello de las facturas enviadas (el detalle de UNA
//    factura, o una lista donde otras sí lo traen). Si no, 'desconocido':
//    sin el dato no se marca nada.

export type EstadoSello = 'enviada' | 'sin_enviar' | 'desconocido'

const SIN_ENVIAR = /draft|borrador|not[\s_-]*sent|unsent|no[\s_-]*enviad|sin[\s_-]*enviar|saved|guardad/i
const ENVIADA = /accept|aceptad|sending|sent|enviad|process|valid|reject|rechaz|error|fail|contingen/i

export function estadoSello(stamp: unknown, opts: { selloEsperado?: boolean } = {}): EstadoSello {
  if (!stamp || typeof stamp !== 'object') return opts.selloEsperado ? 'sin_enviar' : 'desconocido'
  const s = stamp as Record<string, unknown>
  if (String(s.cufe ?? '').trim() || String(s.cude ?? '').trim()) return 'enviada'
  const st = String(s.status ?? '').trim()
  // «Not sent» lleva «sent»: lo de no enviada se mira primero.
  if (st && SIN_ENVIAR.test(st)) return 'sin_enviar'
  if (st && ENVIADA.test(st)) return 'enviada'
  if (!st) return opts.selloEsperado ? 'sin_enviar' : 'desconocido'
  return 'desconocido'
}

export const avisoSinEnviar = (numero: string | null | undefined) =>
  `La factura ${numero ?? ''} ya existía en Siigo, pero está guardada SIN enviar a la DIAN. Se registró esa (no se creó otra). Envíala desde Siigo Nube → Ventas → Facturas → ${numero ?? 'la factura'} → «Enviar a la DIAN».`.replace(/\s+/g, ' ')

// Timeouts que se reintentan solos (los reintenta ponerseAlDia; el reintento
// busca primero en Siigo por la marca, así que no duplica).
export const MAX_INTENTOS_TIMEOUT = 3
export const ESPERA_TIMEOUT_MS = 15 * 60_000
export const esErrorTimeout = (e: unknown) => /no contestó a tiempo/i.test(String(e ?? ''))
