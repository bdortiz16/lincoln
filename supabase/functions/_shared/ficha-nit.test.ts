import { assertEquals } from 'jsr:@std/assert@1'
import { elegirFichaNit, sobraConDv } from './ficha-nit.ts'

const base = { proveedor: 'sarblock', estado: 'finalizado', categoria: 'bajo', at: '2026-11-10T00:00:00Z' }

Deno.test('la ficha con DV en error, más reciente, no tapa la de Sarblock', () => {
  const conDv = { proveedor: 'sarblock', estado: 'error', at: '2026-12-07T00:00:00Z' }
  assertEquals(elegirFichaNit(conDv, base), base)
  assertEquals(sobraConDv(conDv, base), true)
})

Deno.test('una de TusDatos sin bloqueo tampoco', () => {
  const conDv = { proveedor: 'tusdatos', estado: 'finalizado', categoria: 'medio', at: '2026-12-01T00:00:00Z' }
  assertEquals(elegirFichaNit(conDv, base), base)
})

Deno.test('un bloqueo terminado con DV no se esconde', () => {
  const conDv = { proveedor: 'tusdatos', estado: 'finalizado', categoria: 'alto', at: '2026-12-01T00:00:00Z' }
  assertEquals(sobraConDv(conDv, base), false)
  assertEquals(elegirFichaNit(conDv, base), conDv)
})

Deno.test('sin base de Sarblock sigue la más reciente', () => {
  const b = { proveedor: 'tusdatos', estado: 'finalizado', at: '2026-11-01T00:00:00Z' }
  const conDv = { proveedor: 'sarblock', estado: 'finalizado', at: '2026-12-01T00:00:00Z' }
  assertEquals(elegirFichaNit(conDv, b), conDv)
})

Deno.test('archivadas y ausentes', () => {
  assertEquals(elegirFichaNit(undefined, base), base)
  assertEquals(elegirFichaNit({ estado: 'archivado' }, base), base)
  assertEquals(sobraConDv({ estado: 'error' }, { proveedor: 'sarblock', estado: 'archivado' }), false)
  assertEquals(elegirFichaNit(base, base), base)
})
