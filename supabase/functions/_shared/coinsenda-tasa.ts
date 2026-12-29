// ─────────────────────────────────────────────
// Tasa USDT/COP de Coinsenda, SOLO para cotizar (29 dic).
//
// POST https://swap.coinsenda.com/api/pairs/get-pair-for-public es la consulta
// pública de precios de su web: sin llave ni sesión, no convierte nada y no
// mueve plata. Va aparte de coinsenda.ts a propósito: no usa las Cuentas 3 y 4,
// así que cotizar no gasta su cupo de solicitudes ni puede causarles la pausa
// por bloqueo que frenaría los envíos.
//
//   sell_price → pesos por 1 USDT cuando el cliente VENDE USDT.
//   buy_price  → pesos por 1 USDT cuando el cliente COMPRA USDT.
//
// Es el precio de vitrina, con el margen de Coinsenda adentro: entre venta y
// compra había 5,9 % el 29 dic.
// ─────────────────────────────────────────────

export type TasaCoinsenda = { venta: number; compra: number } | { motivo: string; crudo?: string }

export function leerPar(d: any): TasaCoinsenda {
  const p = d?.data
  const crudo = JSON.stringify(d ?? null).slice(0, 400)
  // Se comprueba que sea el par pedido: leer otro (BTC/COP, USDC/COP) sería
  // cotizar con un precio que no es.
  if (p?.primary_currency !== 'usdt' || p?.secondary_currency !== 'cop') return { motivo: 'Coinsenda no devolvió el par USDT/COP', crudo }
  if (p.enabled !== true) return { motivo: 'Coinsenda tiene pausado el par USDT/COP', crudo }
  const venta = Number(p.sell_price), compra = Number(p.buy_price)
  // Una venta por encima de la compra es un dato dañado, no una ganga.
  if (!(venta > 0) || !(compra >= venta) || !Number.isFinite(compra)) return { motivo: 'Coinsenda devolvió un precio que no cuadra', crudo }
  return { venta, compra }
}

export async function tasaCoinsenda(): Promise<TasaCoinsenda> {
  try {
    const r = await fetch('https://swap.coinsenda.com/api/pairs/get-pair-for-public', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ data: { filter: { where: { primary_currency: 'usdt', secondary_currency: 'cop', visible: true } } } }),
      signal: AbortSignal.timeout(7000),
    })
    const d = await r.json().catch(() => null)
    if (!r.ok) return { motivo: `Coinsenda respondió ${r.status}`, crudo: JSON.stringify(d).slice(0, 400) }
    return leerPar(d)
  } catch (e) {
    return { motivo: `no se pudo consultar a Coinsenda: ${(e as Error)?.message ?? 'error de red'}` }
  }
}
