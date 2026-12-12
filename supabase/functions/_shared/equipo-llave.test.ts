import { assertEquals } from 'jsr:@std/assert@1'
import { normalizarFunciones, permisosDe, permite } from './equipo.ts'

const colaborador = (funciones: string[]) => ({ rol: 'colaborador' as const, paises: ['CO'], todosLosPaises: false, funciones })

Deno.test('la casilla Coinsenda no da la llave', () => {
  const p = permisosDe(colaborador(['coinsenda']))
  assertEquals(permite(p, 'fn.coinsenda_llave'), false)
  assertEquals(permite(p, 'fn.coinsenda'), true)
})

Deno.test('la casilla Llave de Coinsenda da la llave', () => {
  assertEquals(normalizarFunciones(['coinsenda', 'coinsenda_llave']), ['coinsenda', 'coinsenda_llave'])
  assertEquals(permite(permisosDe(colaborador(['coinsenda', 'coinsenda_llave'])), 'fn.coinsenda_llave'), true)
})

Deno.test('otros roles no la reciben por la casilla', () => {
  const lectura = permisosDe({ rol: 'lectura', paises: ['CO'], todosLosPaises: false, funciones: ['coinsenda_llave'] })
  assertEquals(permite(lectura, 'fn.coinsenda_llave'), false)
})
