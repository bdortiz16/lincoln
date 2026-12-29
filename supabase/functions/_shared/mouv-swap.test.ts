import { tasaMouvCon } from './mouv-swap.ts'

const igual = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`) }
const RESUMEN = { sellEnabled: true, isOpenNow: true, minUsdt: '100', maxUsdt: '50000', availableUsdt: '5000', creditLine: null }

function mouv(resumen: any, cotiza: any = { ok: true, status: 201, data: { order: { rate: '3982.2574' } } }) {
  const llamadas: { ruta: string; init?: RequestInit }[] = []
  const pedir = async (ruta: string, init?: RequestInit) => {
    llamadas.push({ ruta, init })
    return ruta === '/ramp/summary' ? (resumen.status ? resumen : { ok: true, status: 200, data: resumen }) : cotiza
  }
  return { llamadas, pedir }
}

Deno.test('cotiza el mínimo con los USDT depositados y nunca acepta', async () => {
  const m = mouv(RESUMEN)
  igual(await tasaMouvCon(m.pedir), { rate: 3982.2574 })
  igual(m.llamadas.map(l => l.ruta), ['/ramp/summary', '/ramp/quotes'])
  igual(JSON.parse(String(m.llamadas[1].init?.body)), { usdt: '100.00', fundingMode: 'PREFUNDED' })
})

Deno.test('sin USDT depositados usa la línea de crédito', async () => {
  const m = mouv({ ...RESUMEN, availableUsdt: '0', creditLine: { availableUsdt: '20000' } })
  await tasaMouvCon(m.pedir)
  igual(JSON.parse(String(m.llamadas[1].init?.body)).fundingMode, 'CREDIT')
})

Deno.test('cerrado, sin fondos o sin límites: dice por qué y no cotiza', async () => {
  for (const r of [{ ...RESUMEN, isOpenNow: false }, { ...RESUMEN, availableUsdt: '0' }, { ...RESUMEN, maxUsdt: '0' }, { ...RESUMEN, sellEnabled: false }]) {
    const m = mouv(r)
    igual('motivo' in await tasaMouvCon(m.pedir), true)
    igual(m.llamadas.length, 1)
  }
})

Deno.test('la llave sin scope SWAP y la cotización sin tasa no inventan un precio', async () => {
  const a: any = await tasaMouvCon(mouv({ ok: false, status: 403, data: { error: 'INSUFFICIENT_SCOPE' } }).pedir)
  igual(a.motivo, 'la llave de Mouv no tiene scope SWAP')
  igual('rate' in await tasaMouvCon(mouv(RESUMEN, { ok: true, status: 201, data: {} }).pedir), false)
})
