// ─────────────────────────────────────────────
// Tasa USDT→COP de Mouv, SOLO para cotizar (29 dic).
//
// Finity era el único proveedor de tasa de la mesa: el día que no respondió,
// el cliente se quedó con "No hay cotización automática". Mouv publica el
// mismo dato en su Swap USDT→COP (github.com/Vectora-CO/mouv-api-docs).
//
//   GET  /ramp/summary → si está abierto, mínimo, USDT disponibles y crédito
//   POST /ramp/quotes  → cotización firme de vida corta. NO mueve fondos: lo
//                        que cierra es /ramp/orders/{id}/accept, que aquí NO
//                        se llama nunca.
//
// Límites de Mouv:
//   · Llave aparte, scope SWAP (MOUV_SWAP_API_KEY). La de envíos (WRITE)
//     recibe 403, y la SWAP no sirve para enviar. Sin ella esto queda apagado.
//   · Días hábiles de 8:00 a 13:00 de Colombia.
//   · Solo VENTA de USDT, y con USDT depositados en Mouv o línea de crédito.
//   · 30 cotizaciones por minuto y 10 vigentes por empresa: se cotiza el
//     mínimo de la empresa y quien llama reutiliza la respuesta.
// ─────────────────────────────────────────────

export type TasaMouv = { rate: number } | { motivo: string; crudo?: string }
type Respuesta = { ok: boolean; status: number; data: any }

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

const MOTIVOS: Record<string, string> = {
  INSUFFICIENT_SCOPE: 'la llave de Mouv no tiene scope SWAP',
  API_ACCESS_NOT_ENABLED: 'Mouv no ha habilitado el Swap USDT→COP por API para la empresa',
  IP_NOT_ALLOWED: 'la llave de Mouv está restringida a otras IP',
  INVALID_API_KEY: 'la llave SWAP de Mouv es inválida o fue revocada',
  OUTSIDE_WINDOW: 'Mouv está fuera de horario (días hábiles, 8:00 a 13:00)',
}

function fallo(r: Respuesta): { motivo: string; crudo?: string } {
  const cod = String(r.data?.error ?? '')
  return {
    motivo: MOTIVOS[cod] ?? `Mouv no dio tasa: ${r.data?.message ?? (cod || `HTTP ${r.status}`)}`,
    crudo: JSON.stringify(r.data ?? null).slice(0, 400),
  }
}

// `pedir` se inyecta para poder probarlo sin red.
export async function tasaMouvCon(pedir: (ruta: string, init?: RequestInit) => Promise<Respuesta>): Promise<TasaMouv> {
  const s = await pedir('/ramp/summary')
  if (!s.ok) return fallo(s)
  const d = s.data ?? {}
  if (d.sellEnabled !== true) return { motivo: 'Mouv no tiene habilitada la venta de USDT para la empresa' }
  if (d.isOpenNow !== true) return { motivo: MOTIVOS.OUTSIDE_WINDOW }
  const monto = num(d.minUsdt)
  if (!(monto > 0) || num(d.maxUsdt) < monto) return { motivo: 'Mouv no ha configurado los límites de la empresa' }
  const fundingMode = num(d.availableUsdt) >= monto ? 'PREFUNDED'
    : num(d.creditLine?.availableUsdt) >= monto ? 'CREDIT' : null
  if (!fundingMode) return { motivo: `Mouv solo cotiza con USDT depositados o con línea de crédito (mínimo ${monto} USDT)` }

  const q = await pedir('/ramp/quotes', {
    method: 'POST',
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ usdt: monto.toFixed(2), fundingMode }),
  })
  if (!q.ok) return fallo(q)
  // `rate`: pesos por 1 USDT, ya sin la comisión de Mouv.
  const rate = num(q.data?.order?.rate)
  return rate > 0 ? { rate } : fallo(q)
}

// null = no hay llave SWAP: el respaldo no existe y no hay nada que explicar.
export async function tasaMouv(): Promise<TasaMouv | null> {
  const llave = (Deno.env.get('MOUV_SWAP_API_KEY') ?? '').trim()
  if (!llave) return null
  const base = (Deno.env.get('MOUV_BASE_URL') ?? 'https://consola.mouvlatam.com/api').replace(/\/+$/, '')
  // Un solo plazo para las dos llamadas: la pantalla espera 25 s y Finity
  // pudo gastar 15 antes de llegar aquí.
  const signal = AbortSignal.timeout(7000)
  try {
    return await tasaMouvCon(async (ruta, init = {}) => {
      const r = await fetch(`${base}${ruta}`, {
        ...init, signal,
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${llave}`, ...(init.headers ?? {}) },
      })
      return { ok: r.ok, status: r.status, data: await r.json().catch(() => null) }
    })
  } catch (e) {
    return { motivo: `no se pudo consultar a Mouv: ${(e as Error)?.message ?? 'error de red'}` }
  }
}
