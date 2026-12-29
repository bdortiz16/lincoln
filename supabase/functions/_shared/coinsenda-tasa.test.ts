import { leerPar } from './coinsenda-tasa.ts'

const igual = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`) }
// Respuesta real del 29 dic.
const PAR = { primary_currency: 'usdt', secondary_currency: 'cop', buy_price: '3446', sell_price: '3254.93', enabled: true, visible: true }

Deno.test('venta y compra salen de sell_price y buy_price', () => igual(leerPar({ data: PAR }), { venta: 3254.93, compra: 3446 }))

Deno.test('otro par, pausado, cruzado o vacío: no hay tasa', () => {
  for (const p of [{ ...PAR, primary_currency: 'usdc' }, { ...PAR, enabled: false }, { ...PAR, sell_price: '3500' }, { ...PAR, buy_price: null }, null]) {
    igual('motivo' in leerPar({ data: p }), true)
  }
})
