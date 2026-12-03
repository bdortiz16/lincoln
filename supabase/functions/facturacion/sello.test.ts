import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import { avisoSinEnviar, esErrorTimeout, estadoSello } from './sello.ts'

Deno.test('con CUFE es enviada', () => {
  assertEquals(estadoSello({ status: 'Draft', cufe: 'abc123' }), 'enviada')
  assertEquals(estadoSello({ cude: 'x' }), 'enviada')
})

Deno.test('estados de envío, aceptación y rechazo son enviada', () => {
  for (const st of ['Sending', 'Accepted', 'AcceptedWithObservations', 'Rejected', 'Error', 'Aceptada']) {
    assertEquals(estadoSello({ status: st }), 'enviada', st)
  }
})

Deno.test('borrador o no enviada es sin_enviar (aunque diga "sent")', () => {
  for (const st of ['Draft', 'NotSent', 'Not sent', 'Unsent', 'Guardada', 'Sin enviar', 'Borrador']) {
    assertEquals(estadoSello({ status: st }), 'sin_enviar', st)
  }
})

Deno.test('sin sello: solo sin_enviar si la fuente trae el sello de las enviadas', () => {
  assertEquals(estadoSello(undefined), 'desconocido')
  assertEquals(estadoSello(null), 'desconocido')
  assertEquals(estadoSello(undefined, { selloEsperado: true }), 'sin_enviar')
  assertEquals(estadoSello({ status: null }), 'desconocido')
  assertEquals(estadoSello({ status: '' }, { selloEsperado: true }), 'sin_enviar')
})

Deno.test('un estado raro no se marca', () => {
  assertEquals(estadoSello({ status: 'Pending' }), 'desconocido')
  assertEquals(estadoSello({ status: 'Pending' }, { selloEsperado: true }), 'desconocido')
})

Deno.test('aviso nombra la factura y dice cómo enviarla', () => {
  const a = avisoSinEnviar('FV-9-123')
  assertStringIncludes(a, 'FV-9-123')
  assertStringIncludes(a, 'Enviar a la DIAN')
})

Deno.test('detecta el error de timeout guardado', () => {
  assertEquals(esErrorTimeout('Siigo rechazó la factura de comisión — Siigo no contestó a tiempo (se esperó más de un minuto).'), true)
  assertEquals(esErrorTimeout('La resolución de facturación venció'), false)
  assertEquals(esErrorTimeout(null), false)
})
