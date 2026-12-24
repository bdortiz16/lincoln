import { assertEquals } from 'jsr:@std/assert'
import { buscarRestringido, claveDoc, normalizarLista } from './terceros-restringidos.ts'

const r = (doc: string) => ({ doc, nombre: 'X', por: 'c', at: '2026-12-15' })

Deno.test('un NIT con y sin DV es el mismo tercero', () => {
  assertEquals(claveDoc('900.981.336-2'), '900981336')
  assertEquals(buscarRestringido([r('900981336')], ['9009813362'])?.doc, '900981336')
  assertEquals(buscarRestringido([r('9009813362')], ['900981336'])?.doc, '9009813362')
})

Deno.test('una cédula de 10 dígitos que no cuadra como NIT se compara entera', () => {
  // 1121508085: el último dígito no es el DV de 112150808 → no se recorta.
  assertEquals(claveDoc('1121508085'), '1121508085')
  assertEquals(buscarRestringido([r('1121508085')], ['1121508085'])?.doc, '1121508085')
})

Deno.test('sin coincidencia o documento vacío, no restringe', () => {
  assertEquals(buscarRestringido([r('900981336')], ['800123456']), null)
  assertEquals(buscarRestringido([r('900981336')], ['', null, undefined]), null)
  assertEquals(buscarRestringido([], ['900981336']), null)
})

Deno.test('la lista guardada se limpia y no repite terceros', () => {
  const l = normalizarLista([r('900981336'), r('9009813362'), { doc: '12' }, null])
  assertEquals(l.length, 1)
})
