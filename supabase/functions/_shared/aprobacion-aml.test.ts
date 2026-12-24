import { assertEquals } from 'jsr:@std/assert'
import { aprobacionEnCursoCaida, aprobacionVigente } from './aprobacion-aml.ts'

const enCurso = { decision: 'aprobar', enCurso: true, categoriaEntonces: null }

Deno.test('aprobada en curso: vale mientras la consulta corre', () => {
  assertEquals(aprobacionVigente({ estado: 'procesando', decisionManual: enCurso }), true)
  assertEquals(aprobacionVigente({ estado: 'documento_invalido', decisionManual: enCurso }), false)
})

Deno.test('aprobada en curso: sigue valiendo si llega limpio o medio', () => {
  for (const categoria of ['bajo', 'ninguno', 'medio', 'sin_validar']) {
    assertEquals(aprobacionVigente({ estado: 'finalizado', categoria, decisionManual: enCurso }), true)
  }
})

Deno.test('aprobada en curso: deja de valer con riesgo alto o identidad mal', () => {
  const alto = { estado: 'finalizado', categoria: 'alto', decisionManual: enCurso }
  assertEquals(aprobacionVigente(alto), false)
  assertEquals(aprobacionEnCursoCaida(alto), true)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'bajo', nombreCoincide: false, decisionManual: enCurso }), false)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'bajo', documentoVigente: false, decisionManual: enCurso }), false)
})

Deno.test('aprobación normal: vale solo contra el veredicto que se vio', () => {
  const d = { decision: 'aprobar', categoriaEntonces: 'medio', nombreCoincideEntonces: true }
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'medio', nombreCoincide: true, decisionManual: d }), true)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'alto', nombreCoincide: true, decisionManual: d }), false)
  assertEquals(aprobacionEnCursoCaida({ estado: 'finalizado', categoria: 'alto', decisionManual: d }), false)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'medio', decisionManual: { decision: 'mantener' } }), false)
})

Deno.test('aprobación normal: no se cae porque la ficha mejore o se relance', () => {
  const d = { decision: 'aprobar', categoriaEntonces: 'medio', nombreCoincideEntonces: null, documentoVigenteEntonces: null }
  // El barrido la relanzó: corre sin categoría.
  assertEquals(aprobacionVigente({ estado: 'procesando', decisionManual: d }), true)
  // Llegó la fuente y confirmó la identidad.
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'medio', nombreCoincide: true, documentoVigente: true, decisionManual: d }), true)
  // Bajó el riesgo.
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'ninguno', decisionManual: d }), true)
  const sv = { decision: 'aprobar', categoriaEntonces: 'sin_validar' }
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'bajo', decisionManual: sv }), true)
})

Deno.test('aprobación normal: se cae si empeora o cambia de naturaleza', () => {
  const d = { decision: 'aprobar', categoriaEntonces: 'medio', nombreCoincideEntonces: true }
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'alto', decisionManual: d }), false)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'sin_validar', decisionManual: d }), false)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'medio', nombreCoincide: false, decisionManual: d }), false)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'medio', documentoVigente: false, decisionManual: d }), false)
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'medio', decisionManual: { decision: 'aprobar', categoriaEntonces: 'bajo' } }), false)
  assertEquals(aprobacionVigente({ estado: 'documento_invalido', decisionManual: d }), false)
  // Ya aprobado con el nombre mal: sigue valiendo si sigue igual.
  assertEquals(aprobacionVigente({ estado: 'finalizado', categoria: 'medio', nombreCoincide: false, decisionManual: { ...d, nombreCoincideEntonces: false } }), true)
})
