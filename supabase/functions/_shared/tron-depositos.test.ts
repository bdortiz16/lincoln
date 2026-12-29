// Pruebas de la lectura de depósitos TRON y del emparejado con un cierre OTC.
// Es lo que decide si un cierre se paga solo: cada caso es una forma de pagar
// mal (otra wallet, otro token, sin confirmar, una transacción usada dos
// veces, menos de lo acordado).
import { assertEquals } from 'jsr:@std/assert@1'
import { depositosUsdt, emparejarDeposito, esDireccionTron, USDT_TRC20, type DepositoTron } from './tron-depositos.ts'

const RECAUDO = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'
const CLIENTE = 'TFkyVpUKqvsk48gQ29qfAbCdEfGhJkLmNo'
const OTRO = 'TTL17DhPaBcDeFgHjKmNpQrStUvWxYzAbc'
const T0 = 1_765_400_000_000

const dep = (p: Partial<DepositoTron>): DepositoTron => ({
  txid: 'tx1', desde: CLIENTE, hacia: RECAUDO, monto: 50000, at: T0 + 60_000, confirmado: true, fuente: 'tronscan', ...p,
})

Deno.test('dirección TRON: base58 de 34 con T', () => {
  assertEquals(esDireccionTron(RECAUDO), true)
  assertEquals(esDireccionTron('0x1234'), false)
  assertEquals(esDireccionTron('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLS0'), false) // el 0 no existe en base58
})

Deno.test('un envío que alcanza paga el cierre', () => {
  const m = emparejarDeposito([dep({})], { origen: CLIENTE, monto: 50000, desdeMs: T0, usados: new Set() })
  assertEquals(m.completo, true)
  assertEquals(m.deps.map(d => d.txid), ['tx1'])
})

Deno.test('desde otra wallet no cuenta', () => {
  const m = emparejarDeposito([dep({ desde: OTRO })], { origen: CLIENTE, monto: 50000, desdeMs: T0, usados: new Set() })
  assertEquals(m.completo, false)
  assertEquals(m.total, 0)
})

Deno.test('sin confirmar, antes del cierre o ya usado no cuenta', () => {
  const o = { origen: CLIENTE, monto: 50000, desdeMs: T0, usados: new Set(['usado']) }
  assertEquals(emparejarDeposito([dep({ confirmado: false })], o).completo, false)
  assertEquals(emparejarDeposito([dep({ at: T0 - 1 })], o).completo, false)
  assertEquals(emparejarDeposito([dep({ txid: 'usado' })], o).completo, false)
})

Deno.test('menos de lo acordado no paga y dice cuánto llegó', () => {
  const m = emparejarDeposito([dep({ monto: 49999.5 })], { origen: CLIENTE, monto: 50000, desdeMs: T0, usados: new Set() })
  assertEquals(m.completo, false)
  assertEquals(m.total, 49999.5)
})

Deno.test('en partes: suma hasta completar, en orden', () => {
  const lista = [dep({ txid: 'b', monto: 30000, at: T0 + 120_000 }), dep({ txid: 'a', monto: 20000, at: T0 + 60_000 })]
  const m = emparejarDeposito(lista, { origen: CLIENTE, monto: 50000, desdeMs: T0, usados: new Set() })
  assertEquals(m.completo, true)
  assertEquals(m.deps.map(d => d.txid), ['a', 'b'])
  assertEquals(m.total, 50000)
})

Deno.test('si uno solo alcanza, se usa ese y no la suma', () => {
  const lista = [dep({ txid: 'chico', monto: 100, at: T0 + 10_000 }), dep({ txid: 'grande', monto: 50000, at: T0 + 20_000 })]
  const m = emparejarDeposito(lista, { origen: CLIENTE, monto: 50000, desdeMs: T0, usados: new Set() })
  assertEquals(m.deps.map(d => d.txid), ['grande'])
})

Deno.test('TronScan: solo USDT confirmado, exitoso y hacia el recaudo', async () => {
  const base = { transaction_id: 'ok', block_ts: T0, from_address: CLIENTE, to_address: RECAUDO, quant: '50000000000', confirmed: true, contractRet: 'SUCCESS', finalResult: 'SUCCESS', tokenInfo: { tokenId: USDT_TRC20, tokenDecimal: 6 } }
  const respuesta = { token_transfers: [
    base,
    { ...base, transaction_id: 'falso', tokenInfo: { tokenId: 'TXfalsoUSDT1111111111111111111111', tokenDecimal: 6 } },
    { ...base, transaction_id: 'fallida', contractRet: 'REVERT' },
    { ...base, transaction_id: 'ajena', to_address: OTRO },
    { ...base, transaction_id: 'pendiente', confirmed: false },
  ] }
  const fetchFn = (async () => new Response(JSON.stringify(respuesta), { status: 200 })) as typeof fetch
  const r = await depositosUsdt(RECAUDO, T0, { fetchFn })
  if (!r.ok) throw new Error(r.motivo)
  assertEquals(r.fuente, 'tronscan')
  assertEquals(r.lista.map(d => [d.txid, d.monto, d.confirmado]), [['ok', 50000, true], ['pendiente', 50000, false]])
})

Deno.test('si TronScan falla, lee TronGrid', async () => {
  const grid = { data: [{ transaction_id: 'g1', token_info: { address: USDT_TRC20, decimals: 6 }, block_timestamp: T0, from: CLIENTE, to: RECAUDO, type: 'Transfer', value: '1500000' }] }
  const fetchFn = (async (url: string | URL | Request) =>
    String(url).includes('tronscan') ? new Response('limite', { status: 429 }) : new Response(JSON.stringify(grid), { status: 200 })) as typeof fetch
  const r = await depositosUsdt(RECAUDO, T0, { fetchFn })
  if (!r.ok) throw new Error(r.motivo)
  assertEquals(r.fuente, 'trongrid')
  assertEquals(r.lista[0].monto, 1.5)
})
