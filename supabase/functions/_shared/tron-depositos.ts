// ════════════════════════════════════════════════════════
// Depósitos de USDT (TRC20) que llegan a una wallet, leídos de la red.
//
// Para la mesa OTC (11 dic, pedido del dueño): el cliente manda los USDT
// desde su wallet verificada a la wallet de recaudo de Lincoin y sube una
// captura. La captura no prueba nada; la red sí. El cierre se paga solo
// cuando el envío aparece CONFIRMADO en la cadena, desde ESA wallet, hacia la
// de recaudo, por al menos lo acordado y con una transacción que no se haya
// usado para otro cierre.
//
// Se lee de TronScan (el explorador que usa el dueño) y, si no responde, de
// TronGrid. Las dos son públicas; las llaves (TRONSCAN_API_KEY,
// TRONGRID_API_KEY) solo suben el límite de consultas.
// ════════════════════════════════════════════════════════

export const USDT_TRC20 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'

export type DepositoTron = {
  txid: string
  desde: string
  hacia: string
  monto: number          // en USDT (ya dividido por 10^6)
  at: number             // ms del bloque
  confirmado: boolean
  fuente: 'tronscan' | 'trongrid'
}

// Dirección TRON en base58: T + 33 caracteres sin 0, O, I ni l.
export const esDireccionTron = (s: unknown): boolean => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(String(s ?? '').trim())

const aUsdt = (raw: unknown, decimales: unknown): number => {
  const d = Number.isFinite(Number(decimales)) ? Number(decimales) : 6
  const n = Number(String(raw ?? '').trim())
  return Number.isFinite(n) ? n / 10 ** d : NaN
}

// TronScan: /api/token_trc20/transfers. Solo cuenta lo que trae confirmado y
// con resultado SUCCESS; lo demás se descarta aunque la consulta lo devuelva.
function leerTronscan(d: any, hacia: string): DepositoTron[] {
  const lista = Array.isArray(d?.token_transfers) ? d.token_transfers : []
  return lista.map((t: any): DepositoTron | null => {
    const contrato = String(t?.tokenInfo?.tokenId ?? t?.contract_address ?? '')
    if (contrato !== USDT_TRC20) return null
    if (String(t?.to_address ?? '') !== hacia) return null
    const exito = (t?.contractRet == null || t.contractRet === 'SUCCESS')
      && (t?.finalResult == null || t.finalResult === 'SUCCESS') && t?.revert !== true
    if (!exito) return null
    const monto = aUsdt(t?.quant, t?.tokenInfo?.tokenDecimal)
    if (!(monto > 0)) return null
    return {
      txid: String(t?.transaction_id ?? ''), desde: String(t?.from_address ?? ''), hacia,
      monto, at: Number(t?.block_ts ?? 0), confirmado: t?.confirmed === true, fuente: 'tronscan',
    }
  }).filter((x: DepositoTron | null): x is DepositoTron => !!x && !!x.txid)
}

// TronGrid: /v1/accounts/{dir}/transactions/trc20 con only_confirmed.
function leerTrongrid(d: any, hacia: string): DepositoTron[] {
  const lista = Array.isArray(d?.data) ? d.data : []
  return lista.map((t: any): DepositoTron | null => {
    if (String(t?.token_info?.address ?? '') !== USDT_TRC20) return null
    if (String(t?.to ?? '') !== hacia || String(t?.type ?? 'Transfer') !== 'Transfer') return null
    const monto = aUsdt(t?.value, t?.token_info?.decimals)
    if (!(monto > 0)) return null
    return {
      txid: String(t?.transaction_id ?? ''), desde: String(t?.from ?? ''), hacia,
      monto, at: Number(t?.block_timestamp ?? 0), confirmado: true, fuente: 'trongrid',
    }
  }).filter((x: DepositoTron | null): x is DepositoTron => !!x && !!x.txid)
}

export async function depositosUsdt(
  hacia: string, desdeMs: number,
  opts: { tronscanKey?: string; trongridKey?: string; fetchFn?: typeof fetch } = {},
): Promise<{ ok: true; lista: DepositoTron[]; fuente: string } | { ok: false; motivo: string }> {
  const f = opts.fetchFn ?? fetch
  const motivos: string[] = []
  try {
    const qs = new URLSearchParams({
      limit: '50', start: '0', sort: '-timestamp', count: 'true', filterTokenValue: '0',
      toAddress: hacia, relatedAddress: hacia, contract_address: USDT_TRC20,
      start_timestamp: String(Math.max(0, Math.floor(desdeMs))), end_timestamp: String(Date.now() + 60_000),
      confirm: 'true',
    })
    const r = await f(`https://apilist.tronscanapi.com/api/token_trc20/transfers?${qs}`, {
      headers: opts.tronscanKey ? { 'TRON-PRO-API-KEY': opts.tronscanKey } : {},
      signal: AbortSignal.timeout(12000),
    })
    if (r.ok) {
      const d = await r.json().catch(() => null)
      if (d && Array.isArray(d.token_transfers)) return { ok: true, lista: leerTronscan(d, hacia), fuente: 'tronscan' }
      motivos.push('TronScan respondió sin la lista de transferencias')
    } else {
      motivos.push(`TronScan ${r.status}`)
      await r.body?.cancel()
    }
  } catch (e) { motivos.push(`TronScan: ${String((e as Error)?.message ?? e).slice(0, 120)}`) }
  try {
    const qs = new URLSearchParams({
      only_to: 'true', only_confirmed: 'true', contract_address: USDT_TRC20,
      min_timestamp: String(Math.max(0, Math.floor(desdeMs))), limit: '50', order_by: 'block_timestamp,desc',
    })
    const r = await f(`https://api.trongrid.io/v1/accounts/${hacia}/transactions/trc20?${qs}`, {
      headers: opts.trongridKey ? { 'TRON-PRO-API-KEY': opts.trongridKey } : {},
      signal: AbortSignal.timeout(12000),
    })
    if (r.ok) {
      const d = await r.json().catch(() => null)
      if (d && Array.isArray(d.data)) return { ok: true, lista: leerTrongrid(d, hacia), fuente: 'trongrid' }
      motivos.push('TronGrid respondió sin la lista de transferencias')
    } else {
      motivos.push(`TronGrid ${r.status}`)
      await r.body?.cancel()
    }
  } catch (e) { motivos.push(`TronGrid: ${String((e as Error)?.message ?? e).slice(0, 120)}`) }
  return { ok: false, motivo: motivos.join(' · ') }
}

// ¿Qué depósitos pagan este cierre? Los CONFIRMADOS, desde la wallet de
// origen del cliente, desde que se pidió el cierre y que no se hayan usado
// para otro. Primero uno solo que alcance (el más antiguo); si el cliente lo
// mandó en partes, la suma de los suyos en orden hasta completar. Si no
// alcanza, devuelve lo recibido hasta ahora para decírselo a la mesa.
export function emparejarDeposito(
  depositos: DepositoTron[],
  o: { origen: string; monto: number; desdeMs: number; usados: Set<string> },
): { completo: boolean; deps: DepositoTron[]; total: number } {
  const EPS = 1e-6
  const suyos = depositos
    .filter(d => d.confirmado && d.desde === o.origen && d.at >= o.desdeMs && !o.usados.has(d.txid))
    .sort((a, b) => a.at - b.at)
  const uno = suyos.find(d => d.monto + EPS >= o.monto)
  if (uno) return { completo: true, deps: [uno], total: uno.monto }
  const deps: DepositoTron[] = []
  let total = 0
  for (const d of suyos) {
    deps.push(d); total += d.monto
    if (total + EPS >= o.monto) return { completo: true, deps, total: Math.round(total * 1e6) / 1e6 }
  }
  return { completo: false, deps, total: Math.round(total * 1e6) / 1e6 }
}
