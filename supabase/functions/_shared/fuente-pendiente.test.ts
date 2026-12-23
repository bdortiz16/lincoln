import { assertEquals } from 'jsr:@std/assert'
import { faltaFuenteLegal, pasaConFuentePendiente } from './fuente-pendiente.ts'

const ficha = (categoria: string, faltan: string[], extra: Record<string, unknown> = {}) => ({
  proveedor: 'sarblock', estado: 'finalizado', categoria, operable: true, incompleta: true,
  sarblock: { aggregateOutcome: 'PARTIAL', catalog: [
    { code: 'co_ofac', status: 'CLEAR' },
    ...faltan.map(code => ({ code, status: 'UNAVAILABLE', retryable: false })),
  ] },
  ...extra,
})

Deno.test('bajo sin una fuente menor: pasa', () => {
  assertEquals(pasaConFuentePendiente(ficha('bajo', ['co_contraloria'])), true)
  assertEquals(pasaConFuentePendiente(ficha('ninguno', ['co_contraloria'])), true)
  assertEquals(pasaConFuentePendiente(ficha('medio', ['co_contraloria'], { retiene: false })), true)
})

Deno.test('bajo pasa aunque falte una fuente legal', () => {
  for (const legal of ['co_rama_judicial', 'co_policia', 'co_procuraduria']) {
    assertEquals(pasaConFuentePendiente(ficha('bajo', [legal])), true)
  }
  assertEquals(pasaConFuentePendiente(ficha('ninguno', ['co_contraloria', 'co_policia'])), true)
})

Deno.test('medio que no retiene sin Rama Judicial, Policía o Procuraduría: se frena', () => {
  for (const legal of ['co_rama_judicial', 'co_policia', 'co_procuraduria']) {
    assertEquals(pasaConFuentePendiente(ficha('medio', [legal], { retiene: false })), false)
  }
})

Deno.test('un resultado que ya frena no pasa por ser parcial', () => {
  assertEquals(pasaConFuentePendiente(ficha('medio', ['co_contraloria'])), false)
  assertEquals(pasaConFuentePendiente(ficha('alto', ['co_contraloria'])), false)
  assertEquals(pasaConFuentePendiente(ficha('bajo', ['co_contraloria'], { nombreCoincide: false })), false)
  assertEquals(pasaConFuentePendiente(ficha('sin_validar', ['co_contraloria'])), false)
})

Deno.test('con «Bloquear solo riesgo alto», el medio pasa igual que el que no retiene', () => {
  const sba = { soloBloquearAlto: true }
  assertEquals(pasaConFuentePendiente(ficha('medio', ['co_contraloria']), sba), true)
  assertEquals(pasaConFuentePendiente(ficha('medio', ['co_rama_judicial']), sba), false)
  assertEquals(pasaConFuentePendiente(ficha('alto', ['co_contraloria']), sba), false)
  assertEquals(pasaConFuentePendiente(ficha('medio', ['co_contraloria'], { nombreCoincide: false }), sba), false)
})

Deno.test('incompleta sin saber qué falta, o en curso: se frena', () => {
  assertEquals(faltaFuenteLegal({ sarblock: { aggregateOutcome: 'PARTIAL', catalog: [{ code: 'co_ofac', status: 'CLEAR' }] } }), true)
  assertEquals(pasaConFuentePendiente({ ...ficha('medio', [], { retiene: false }) }), false)
  assertEquals(pasaConFuentePendiente({ ...ficha('bajo', []), estado: 'procesando' }), false)
})
