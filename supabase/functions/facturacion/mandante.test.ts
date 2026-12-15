// Pruebas de la lógica pura del mandante y del tercero por ítem. Sin red ni
// base. Datos ficticios.
//   ~/.deno/bin/deno test supabase/functions/facturacion/mandante.test.ts
import { assert, assertEquals } from 'jsr:@std/assert@1'
import {
  validarDatosPersona, contraparteMandante, documentoCatalogo, customerByItemDe, etiquetaComprobante,
  msgSinTerceroPorItem, MSG_SIN_TERCERO_POR_ITEM, llevaTerceroPorItem, esRechazoDocumentSettings,
} from './mandante.ts'

Deno.test('validarDatosPersona: sin campos nuevos pasa vacío (compatibilidad)', () => {
  assertEquals(validarDatosPersona({ nombre: 'Ana Pérez' }, 'CC'), { ok: true, datos: {} })
  assertEquals(validarDatosPersona(undefined, 'NIT'), { ok: true, datos: {} })
})

Deno.test('validarDatosPersona: nombres y apellidos de persona, limpios', () => {
  const r = validarDatosPersona({ nombres: '  Ana   María ', apellidos: 'Pérez Gómez', email: ' Ana.Perez@Ejemplo.COM ' }, 'CE')
  assertEquals(r, { ok: true, datos: { nombres: 'Ana María', apellidos: 'Pérez Gómez', email: 'ana.perez@ejemplo.com' } })
})

Deno.test('validarDatosPersona: con NIT se ignoran nombres/apellidos', () => {
  assertEquals(validarDatosPersona({ nombres: 'Ana', apellidos: 'Pérez' }, 'NIT'), { ok: true, datos: {} })
})

Deno.test('validarDatosPersona: uno sin el otro, caracteres raros o largo falla', () => {
  assert(!validarDatosPersona({ nombres: 'Ana' }, 'CC').ok)
  assert(!validarDatosPersona({ apellidos: 'Pérez' }, 'PPT').ok)
  assert(!validarDatosPersona({ nombres: 'Ana<script>', apellidos: 'Pérez' }, 'CC').ok)
  assert(!validarDatosPersona({ nombres: 'a'.repeat(101), apellidos: 'Pérez' }, 'CC').ok)
  assert(validarDatosPersona({ nombres: 'a'.repeat(100), apellidos: 'b' }, 'CC').ok)
})

Deno.test('validarDatosPersona: correo', () => {
  for (const mal of ['sin-arroba', 'a@b', 'a b@c.co', 'a@b.c', `${'x'.repeat(115)}@ej.co`]) {
    assert(!validarDatosPersona({ email: mal }, 'CC').ok, mal)
  }
  assertEquals(validarDatosPersona({ email: 'pagos@empresa-ficticia.com.co' }, 'NIT'), { ok: true, datos: { email: 'pagos@empresa-ficticia.com.co' } })
  assertEquals(validarDatosPersona({ email: '   ' }, 'CC'), { ok: true, datos: {} })
})

Deno.test('contraparteMandante: persona con nombres, apellidos y correo', () => {
  const dest = { tipo: 'mandante', mandante: { nombre: 'Ana María Pérez Gómez', tipoDoc: 'CC', documento: '1234567', nombres: 'Ana María', apellidos: 'Pérez Gómez', email: 'ana@ejemplo.com' } }
  assertEquals(contraparteMandante(dest), { identification: '1234567', nombre: 'Ana María Pérez Gómez', esEmpresa: false, idType: '13', nombres: 'Ana María', apellidos: 'Pérez Gómez', email: 'ana@ejemplo.com' })
})

Deno.test('contraparteMandante: guardado viejo (sin campos nuevos) y empresa', () => {
  assertEquals(contraparteMandante({ tipo: 'mandante', mandante: { nombre: 'Juan Ruiz', tipoDoc: 'PPT', documento: '99887766' } }),
    { identification: '99887766', nombre: 'Juan Ruiz', esEmpresa: false, idType: '48' })
  assertEquals(contraparteMandante({ tipo: 'mandante', mandante: { nombre: 'Empresa Ficticia SAS', tipoDoc: 'NIT', documento: '900000001', nombres: 'x', apellidos: 'y' } }),
    { identification: '900000001', nombre: 'Empresa Ficticia SAS', esEmpresa: true })
})

Deno.test('contraparteMandante: sin mandante o sin documento → null', () => {
  assertEquals(contraparteMandante(null), null)
  assertEquals(contraparteMandante({ tipo: 'titular' }), null)
  assertEquals(contraparteMandante({ tipo: 'mandante', mandante: { nombre: 'X' } }), null)
})

Deno.test('documentoCatalogo: guarda active y customer_by_item, null si no vienen', () => {
  assertEquals(documentoCatalogo({ id: 1, code: 'FV-1', name: 'Factura', electronic_type: 'ElectronicInvoice', active: true, customer_by_item: false }, 'FV'),
    { id: 1, code: 'FV-1', name: 'Factura', clase: 'FV', electronic: 'ElectronicInvoice', active: true, customer_by_item: false })
  assertEquals(documentoCatalogo({ id: 2, code: 'FV-2', name: 'Otra' }, 'FV'),
    { id: 2, code: 'FV-2', name: 'Otra', clase: 'FV', electronic: null, active: null, customer_by_item: null })
})

const docs = [
  { id: 101, code: 'FV-1', name: 'Factura electrónica', customer_by_item: true },
  { id: 202, code: 'FV-2', name: 'Factura mandato', customer_by_item: false },
  { id: 303, code: 'FV-3', name: 'Sin dato' },
]

Deno.test('customerByItemDe: true/false/null según catálogo', () => {
  assertEquals(customerByItemDe(docs, 101), true)
  assertEquals(customerByItemDe(docs, '202'), false)
  assertEquals(customerByItemDe(docs, 303), null)
  assertEquals(customerByItemDe(docs, 999), null)
  assertEquals(customerByItemDe(undefined, 101), null)
})

Deno.test('etiquetaComprobante y mensaje', () => {
  assertEquals(etiquetaComprobante(docs, 202), 'FV-2 · Factura mandato (id 202)')
  assertEquals(etiquetaComprobante([], 555), 'id 555')
  const m = msgSinTerceroPorItem('FV-2 · Factura mandato (id 202)')
  assert(m.startsWith('El comprobante de factura de tu Siigo (FV-2 · Factura mandato (id 202)) no tiene activo «Manejar terceros por ítem»'))
  assert(!m.includes('{comprobante}'))
  assertEquals(m, MSG_SIN_TERCERO_POR_ITEM.replace('{comprobante}', 'FV-2 · Factura mandato (id 202)'))
})

Deno.test('llevaTerceroPorItem', () => {
  assert(llevaTerceroPorItem({ items: [{ code: 'T', customer: { identification: '900000001', branch_office: 0 } }, { code: 'C' }] }))
  assert(!llevaTerceroPorItem({ items: [{ code: 'T' }, { code: 'C' }] }))
  assert(!llevaTerceroPorItem({ items: [{ code: 'T', customer: null }] }))
  assert(!llevaTerceroPorItem({}))
  assert(!llevaTerceroPorItem(null))
})

Deno.test('esRechazoDocumentSettings', () => {
  assert(esRechazoDocumentSettings('HTTP 400: document_settings · The send cannot be used, you must verify the document settings · stamp.send'))
  assert(esRechazoDocumentSettings('… (Siigo: document_settings · stamp.send) …'))
  assert(!esRechazoDocumentSettings('HTTP 400: invalid_dian_resolution'))
})
