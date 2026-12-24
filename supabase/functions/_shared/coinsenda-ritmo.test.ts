// Detección del bloqueo de Coinsenda por exceso de solicitudes. Sin red.
//   ~/.deno/bin/deno test --no-check --allow-env supabase/functions/_shared/coinsenda-ritmo.test.ts
import { assertEquals } from 'jsr:@std/assert@1'
import { esBloqueoPorSolicitudes } from './coinsenda.ts'

Deno.test('465 remotequeryguard_9 es bloqueo', () => {
  assertEquals(esBloqueoPorSolicitudes({ status: 465, data: { error: { message: 'Too many failed requests', code: 'remotequeryguard_9' } } }), true)
})
Deno.test('429 es bloqueo', () => {
  assertEquals(esBloqueoPorSolicitudes({ status: 429, data: null }), true)
})
Deno.test('465 de schema (remotequeryguard_7) no es bloqueo', () => {
  assertEquals(esBloqueoPorSolicitudes({ status: 465, data: { error: { message: 'Payload does not match the method', code: 'remotequeryguard_7' } } }), false)
})
Deno.test('465 Authorization Required no es bloqueo', () => {
  assertEquals(esBloqueoPorSolicitudes({ status: 465, data: { error: { message: 'Authorization Required', code: 'customerrorhandler_0' } } }), false)
})
Deno.test('la pausa propia no se renueva sola', () => {
  assertEquals(esBloqueoPorSolicitudes({ status: 465, data: { error: { message: 'Too many failed requests: Lincoin no le escribe…', code: 'pausa_lincoin' } } }), false)
})
Deno.test('un 200 no es bloqueo', () => {
  assertEquals(esBloqueoPorSolicitudes({ status: 200, data: {} }), false)
})
