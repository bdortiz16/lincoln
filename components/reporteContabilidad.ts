// Informe completo de Contabilidad en Excel.
//
// Un solo archivo con:
//   · Resumen — los totales del período, por cliente, por riel y por mes (o
//     por día si es un solo mes), con gráficos.
//   · Anotaciones — lo que hay que mirar: pérdidas, ajustes sin vincular,
//     facturas por emitir o con error, movimientos rechazados… y cómo leer
//     el archivo.
//   · Operaciones — todas las operaciones contables (cargues, conversiones y
//     ajustes) de todos los clientes, con filtro.
//   · Movimientos — todos los movimientos de las cuentas en el período
//     (envíos, pagos, retiros, cargues…), con filtro.
//   · Una hoja por cliente — su resumen contable y de cuenta, sus anotaciones,
//     por riel y por mes, cada operación con su factura, y sus movimientos.
//
// Los números contables los calcula el servidor (contabilidad_cliente, la
// misma cuenta que usa la factura); acá solo se ordenan. Las filas duplicadas
// de una misma persona (mismo correo) van en UNA hoja: el servidor ya junta
// sus operaciones, y contarlas dos veces inflaría los totales.
import { armarXlsx, refCelda, MIME_XLSX, type CeldaX, type Estilo, type Grafico, type Hoja } from '../lib/xlsx';
import { pedirAdmin } from './adminApi';
import { TIPOS, fechaDe, monedaDe, direccionDe } from './excelMovimientosCliente';

const FMT_COP = '"$"#,##0';
const VERDE = '22A35C';

const c = (v: any, s: Estilo): CeldaX => ({ v: v === undefined ? null : v, s });
const num = (v: unknown): number | null => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? null : n; };
const n0 = (v: unknown) => num(v) ?? 0;
const txt = (v: unknown) => (v == null ? '' : String(v));
const pesos = (v: unknown) => `$${Math.round(Math.abs(n0(v))).toLocaleString('es-CO')}`;
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

// Hora de Colombia (UTC−5): el mes y el día contables son los de Bogotá.
const bogota = (iso: string) => new Date(Date.parse(iso) - 5 * 3600_000);
const mesDe = (iso: string) => bogota(iso).toISOString().slice(0, 7);
const diaDe = (iso: string) => bogota(iso).toISOString().slice(0, 10);
const nombreMes = (mes: string) => {
  const [y, m] = mes.split('-').map(Number);
  const t = new Date(Date.UTC(y, (m || 1) - 1, 15)).toLocaleDateString('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const nombreDia = (dia: string) => new Date(`${dia}T12:00:00Z`).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fechaCorta = (iso: unknown) => { const s = String(iso ?? ''); return s ? new Date(s).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }) : ''; };
const aFecha = (iso: unknown) => { const d = new Date(String(iso ?? '')); return isNaN(d.getTime()) ? null : d; };

const ESTADO_FACTURA: Record<string, string> = {
  emitida: 'Emitida', emitiendo: 'Emitiendo', pendiente: 'Pendiente', revision: 'Revisar utilidad',
  incierta: 'Por verificar en Siigo', error: 'Error', omitida: 'No aplica',
};
const FUENTE: Record<string, string> = { registrada: 'Registrada', estimada: 'Estimada (mesa OTC)', sin_dato: 'Sin dato', manual: 'Confirmada a mano' };
// Cómo se le factura a cada cliente. Colombia: una factura por día (día
// vencido) con todo lo que movió. Exterior (Perú, Brasil…): una por
// movimiento, ya emitida por Lincoin. Es lo que la contadora necesita ver
// separado.
const NOMBRE_MODELO: Record<string, string> = { colombia: 'Colombia · factura diaria', exterior: 'Exterior · por movimiento' };
const modeloDe = (k: any): 'colombia' | 'exterior' => (k?.modelo === 'exterior' ? 'exterior' : 'colombia');
// Una operación de un cliente de Colombia que entra en la factura diaria:
// facturable, vigente, con utilidad registrada y mayor que cero.
const vaEnDiaria = (d: any) => !!d?.liq && d.liq.facturable && !d.liq.anulado && d.liq.fuente === 'registrada' && n0(d.liq.utilidadCop) > 0;
const esCop = (moneda: unknown) => /^COP/i.test(String(moneda ?? ''));
// La moneda de un movimiento con la bolsa del proveedor que la respalda (16
// dic, el dueño: el Excel decía "Cuenta 3", "Cuenta 4" o "ACH" y no si era
// Finity, Coinsenda o Mouv). Este archivo es del panel y de la contadora de
// Lincoin; el Excel del cliente (monedaDe, excelMovimientosCliente) no nombra
// aliados y no se toca. Cada saldo es la bolsa de un proveedor, como en
// canalDe (admin-data/auditoria.ts): el proveedor guardado en el envío manda
// sobre la moneda. Empieza por "COP" para que esCop lo siga reconociendo.
const PROVEEDOR_SALDO: Record<string, string> = { COP_BREB: 'Mouv', COP_ACH: 'Finity', COP_C3: 'Coinsenda Jero', COP_C4: 'Coinsenda Kaupaloki' };
const monedaAdmin = (t: any): string => {
  const cur = txt(t?.currency).toUpperCase();
  const deSaldo = PROVEEDOR_SALDO[cur];
  if (!deSaldo) return monedaDe(t);
  const p = txt(t?.proveedor).toLowerCase();
  const prov = p === 'mouv' ? 'Mouv' : p === 'finity' ? 'Finity' : deSaldo;
  if (cur === 'COP_C3' || cur === 'COP_C4') {
    const rail = txt(t?.rail).toUpperCase();
    return `COP · ${cur === 'COP_C3' ? 'Cuenta 3' : 'Cuenta 4'}${rail === 'BREB' ? ' · Bre-B' : rail === 'ACH' ? ' · ACH' : ''} · ${prov}`;
  }
  return `${monedaDe(t)} · ${prov}`;
};
const estadoMov =(s: unknown): 'ok' | 'mal' | 'curso' => {
  const t = String(s ?? '');
  if (/^complet/i.test(t)) return 'ok';
  if (/rechaz|fall|cancel|revert|devuel|anul/i.test(t)) return 'mal';
  return 'curso';
};

// ── Lienzo: va apilando filas y recuerda combinadas, altos y gráficos ──
class Lienzo {
  filas: CeldaX[][] = [];
  combinar: string[] = [];
  altos: Record<number, number> = {};
  graficos: Grafico[] = [];
  get fila() { return this.filas.length; }
  agregar(f: CeldaX[] = []) { this.filas.push(f); return this.filas.length - 1; }
  hasta(fila: number) { while (this.filas.length < fila) this.filas.push([]); }
  /** Texto que ocupa varias columnas (combinadas), con alto según el largo. */
  parrafo(texto: string, s: Estilo, cols = 8, porLinea = 120) {
    const r = this.agregar([c(texto, s), ...Array.from({ length: cols - 1 }, () => c(null, s))]);
    this.combinar.push(`${refCelda(0, r)}:${refCelda(cols - 1, r)}`);
    const lineas = Math.max(1, Math.ceil(texto.length / porLinea));
    if (lineas > 1) this.altos[r] = 14 * lineas + 4;
    return r;
  }
  seccion(t: string, cols = 8) {
    this.agregar([]);
    const r = this.agregar([c(t, 'seccion'), ...Array.from({ length: cols - 1 }, () => c(null, 'seccion'))]);
    this.altos[r] = 20;
    return r;
  }
  encabezado(titulo: string, subtitulo: string) {
    this.altos[this.agregar([{ marca: true }])] = 28;
    this.altos[this.agregar([c(titulo, 'titulo')])] = 24;
    const r = this.agregar([c(subtitulo, 'nota')]);
    this.combinar.push(`${refCelda(0, r)}:${refCelda(9, r)}`);
  }
  /** Pares etiqueta → valor, en las columnas A y B. */
  indicadores(pares: [string, any, Estilo][]) {
    for (const [k, v, s] of pares) this.agregar([c(k, 'etiqueta'), c(v, s)]);
  }
}

// ── Datos de un cliente ──
type DatosCliente = {
  base: any;              // fila del resumen
  c: any;                 // totales del servidor (las filas del mismo correo juntas)
  detalle: any[];
  movs: any[];
  movsTruncado: boolean;
  /** Las facturas que emitió la empresa en su Siigo por sus movimientos del
   *  período (comprobantes), con la fecha del movimiento. */
  facturasEmp: any[];
  errores: string[];
};

const mapearMov = (t: any) => ({
  ...(t.raw_data ?? {}),
  id: t.id, type: t.type, amount: Number(t.amount), currency: t.currency, status: t.status,
  created_at: t.created_at, createdAt: t.raw_data?.createdAt ?? t.created_at,
});

async function leerCliente(base: any, desde?: string, hasta?: string): Promise<DatosCliente> {
  const errores: string[] = [];
  const [det, mov, fac] = await Promise.all([
    pedirAdmin({ action: 'contabilidad_cliente', userId: base.userId, ...(desde ? { desde } : {}), ...(hasta ? { hasta } : {}) }).catch((e: any) => ({ error: String(e?.message ?? e) })),
    pedirAdmin({ action: 'movimientos_cliente', userId: base.userId }).catch((e: any) => ({ error: String(e?.message ?? e) })),
    // Las facturas que la empresa emitió en su Siigo (22 dic). Si no se
    // pueden leer, el archivo sale igual y lo dice en Anotaciones.
    pedirAdmin({ action: 'contabilidad_facturas_cliente', userId: base.userId }).catch((e: any) => ({ error: String(e?.message ?? e) })),
  ]);
  if (!det?.ok) errores.push(`No se pudo leer el detalle contable: ${det?.error ?? 'sin respuesta'}. Los totales de esta hoja son los del resumen.`);
  if (!mov?.ok) errores.push(`No se pudieron leer los movimientos de la cuenta: ${mov?.error ?? 'sin respuesta'}.`);
  if (!fac?.ok) errores.push(`No se pudieron leer las facturas que emitió la empresa: ${fac?.error ?? 'sin respuesta'}. Las columnas de su factura salen vacías.`);
  else if (fac.truncado) errores.push('La empresa tiene más de 20.000 comprobantes: las facturas más nuevas pueden faltar.');
  const facturaDe = new Map<string, any>();
  if (fac?.ok && Array.isArray(fac.facturas)) for (const f of fac.facturas) facturaDe.set(String(f.transactionId), f);
  const dentro = (iso: string) => (!desde || iso >= desde) && (!hasta || iso < hasta);
  const movs = mov?.ok && Array.isArray(mov.transactions)
    ? mov.transactions.filter((t: any) => dentro(String(t.created_at ?? ''))).map(mapearMov)
      .map((t: any) => ({ ...t, facturaEmpresa: facturaDe.get(String(t.id)) ?? null }))
      .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))
    : [];
  // Las facturas del período: las de sus movimientos del período, con la
  // fecha del movimiento (la del Excel). Sin estado o "no aplica" no es una
  // factura: el comprobante existe, la factura no.
  const facturasEmp = movs
    .filter((t: any) => t.facturaEmpresa && t.facturaEmpresa.estado && t.facturaEmpresa.estado !== 'omitida')
    .map((t: any) => ({ ...t.facturaEmpresa, movimientoAt: t.created_at, tipoMov: t.type }));
  return {
    base,
    c: det?.ok && det.cliente ? { ...base, ...det.cliente, nombre: base.nombre, documento: base.documento ?? det.cliente.documento, email: base.email ?? det.cliente.email } : base,
    detalle: det?.ok && Array.isArray(det.detalle) ? det.detalle.map((op: any) => ({ ...op, facturaEmpresa: facturaDe.get(String(op.id)) ?? null })) : [],
    movs,
    movsTruncado: mov?.truncado === true,
    facturasEmp,
    errores,
  };
}

// ── Operaciones contables: una fila por operación ──
// 22 dic, el dueño: "en el archivo de contabilidad no pusiste el número de la
// factura". En Operaciones solo estaba la de Lincoin (y Lincoin no ha emitido
// ninguna, así que salía vacía); ahora también la que emitió la empresa por
// esa operación en su Siigo (comprobantes), con su número.
const COLS_OPS = ['Fecha', 'Operación', 'Riel', 'Estado', 'USDT entró', 'USDT llegó', 'Tasa venta', 'Recibido COP', 'Tasa cliente', 'Acreditado COP', 'Ajuste COP', 'Comisión Bre-B COP', 'Utilidad COP', 'Fuente de la utilidad', 'Factura Lincoin', 'Nº factura Lincoin', 'Factura de la empresa', 'Nº factura de la empresa', 'Anotaciones', 'Id'];
const ESTILOS_OPS: Estilo[] = ['fechaHora', 'texto', 'texto', 'texto', 'usd', 'usd', 'tasa', 'cop', 'tasa', 'cop', 'cop', 'cop', 'copUtil', 'texto', 'texto', 'texto', 'texto', 'texto', 'textoAjustado', 'texto'];
const IDX_ANOTACIONES = COLS_OPS.indexOf('Anotaciones');
// Columnas que se suman en el total (sin los anulados).
const SUMA_OPS = new Set([4, 5, 7, 9, 11, 12]);

function filaOperacion(d: any, fechaDeId: (id: string) => string, modelo?: 'colombia' | 'exterior'): { valores: any[]; anotaciones: string[] } {
  const l = d.liq;
  const notas: string[] = [];
  if (d.nota) notas.push(`Nota: ${d.nota}`);
  if (d.type === 'adjustment') {
    const vinculado = !!(d.vinculado || d.reversaDe);
    const estado = vinculado ? 'Reversa vinculada' : !d.esDebito ? 'A favor del cliente' : d.noRevierte ? 'Otro ajuste' : 'Sin vincular';
    if (vinculado) notas.push(`Revierte el cargue${d.reversaDe && fechaDeId(String(d.reversaDe)) ? ` del ${fechaDeId(String(d.reversaDe))}` : ''}: no se resta aparte, ya está dentro de ese cargue.`);
    else if (d.esDebito && !d.noRevierte) notas.push('Débito sin vincular: si corrige un cargue, vincúlalo en Contabilidad para que el cargue quede anulado o corregido.');
    const monto = n0(d.amount);
    return {
      valores: [aFecha(d.created_at), vinculado ? 'Reversa de cargue' : `Ajuste ${d.esDebito ? '(débito)' : '(crédito)'}`, d.riel ?? '', estado,
        null, null, null, null, null, null, vinculado ? null : (d.esDebito ? -monto : monto), null, null, '', '', '', '', '', '', String(d.id)],
      anotaciones: notas,
    };
  }
  const anulado = !!l?.anulado;
  const o = l?.original ?? {};
  const v = (k: string) => (anulado ? o?.[k] : l?.[k]) ?? null;
  const u = num(v('utilidadCop'));
  if (anulado) notas.push(`Anulado: ${l?.nota || 'revertido completo por un débito vinculado'}. No suma ni deja utilidad.`);
  else if (l?.reversadoCop) notas.push(`Corregido: ${l?.nota || `se revirtieron ${pesos(l.reversadoCop)}`}.`);
  if (!anulado && l?.usdLlego != null && l?.usd != null && Math.abs(l.usdLlego - l.usd) > 0.009) notas.push(`Llegaron ${l.usdLlego.toLocaleString('es-CO')} USDT de ${l.usd.toLocaleString('es-CO')}.`);
  if (!anulado && u != null && u < 0) notas.push('En pérdida: se acreditó más de lo que se recibió por la venta.');
  if (l?.fuente === 'estimada') notas.push('Utilidad estimada con la tasa de la mesa OTC.');
  if (l?.fuente === 'sin_dato' && l?.facturable) notas.push('Sin utilidad registrada: hay que confirmarla antes de facturar.');
  const f = d.factura;
  if (anulado && f?.estado === 'emitida') notas.push('Tenía factura emitida: anúlala en Siigo o haz la nota crédito.');
  if (f?.estado === 'error' && f?.error) notas.push(`Factura con error: ${f.error}`);
  if (f?.diaria) notas.push(`Facturada en la factura diaria del ${nombreDia(f.diaria)}${f.numero ? ` (${f.numero})` : ''}.`);
  else if (!f && modelo === 'colombia' && vaEnDiaria(d)) notas.push('Va en la factura diaria del día (la emite el sistema al día siguiente).');
  else if (!f && l?.facturable && !anulado && (u ?? 0) > 0) notas.push(modelo === 'colombia' ? 'Por facturar aparte: confirmar la utilidad (no entra en la diaria).' : 'Por facturar.');
  if (!l?.facturable && !anulado && l?.nota && !l?.reversadoCop) notas.push(l.nota);
  const estado = anulado ? 'Anulado' : l?.reversadoCop ? 'Corregido' : 'Vigente';
  const factura = f?.diaria ? `Diaria ${nombreDia(f.diaria)} · ${ESTADO_FACTURA[f.estado] ?? f.estado}`
    : f?.estado ? (ESTADO_FACTURA[f.estado] ?? f.estado)
    : modelo === 'colombia' && vaEnDiaria(d) ? 'En la diaria (por emitir)'
    : l?.facturable ? 'Sin factura' : 'No aplica';
  return {
    valores: [aFecha(d.created_at), `${d.type === 'convert' ? 'Conversión' : 'Cargue'}${d.ref ? ` · ${d.ref}` : ''}`, d.riel ?? '', estado,
      num(v('usd')), num(anulado ? null : l?.usdLlego), num(l?.tasaLincoin), num(v('totalCop')), num(l?.tasaCliente), num(v('tercerosCop')), null,
      num(anulado ? null : l?.comisionBrebCop), u, l ? FUENTE[l.fuente] ?? l.fuente : '', factura, f?.numero ?? '',
      estadoFacturaEmp(d.facturaEmpresa), txt(d.facturaEmpresa?.numero), '', String(d.id)],
    anotaciones: notas,
  };
}

// Tasas promedio como en la pantalla: la de venta es lo recibido sobre los
// USDT que llegaron; la del cliente, lo acreditado (+ comisión Bre-B) sobre
// los USDT que entraron. Solo cargues: promediar con conversiones no significa nada.
function tasasPromedio(detalle: any[]) {
  let rec = 0, llego = 0, acr = 0, usd = 0;
  for (const d of detalle) {
    const l = d.liq;
    if (!l || l.anulado || l.tipo !== 'cargue' || !(l.usd > 0)) continue;
    if (l.totalCop != null && l.tasaLincoin) { rec += l.totalCop; llego += l.usdLlego ?? l.usd; }
    if (l.tercerosCop != null && l.tasaCliente) { acr += l.tercerosCop + (l.comisionBrebCop ?? 0); usd += l.usd; }
  }
  return { venta: llego ? rec / llego : null, cliente: usd ? acr / usd : null };
}

// Por riel y por mes (o día), solo lo vigente: un cargue anulado no suma.
type Grupo = { n: number; usd: number; recibido: number; acreditado: number; utilidad: number; conversiones: number; convertido: number };
const grupoNuevo = (): Grupo => ({ n: 0, usd: 0, recibido: 0, acreditado: 0, utilidad: 0, conversiones: 0, convertido: 0 });
function agrupar(detalle: any[], clave: (d: any) => string, soloCargues = false) {
  const m = new Map<string, Grupo>();
  for (const d of detalle) {
    const l = d.liq;
    if (!l || l.anulado) continue;
    if (soloCargues && l.tipo !== 'cargue') continue;
    const k = clave(d);
    const g = m.get(k) ?? grupoNuevo();
    if (l.tipo === 'cargue') { g.n++; g.usd += l.usd ?? 0; g.recibido += l.totalCop ?? l.tercerosCop ?? 0; g.acreditado += l.tercerosCop ?? 0; }
    else { g.conversiones++; g.convertido += l.totalCop ?? l.tercerosCop ?? 0; }
    g.utilidad += l.utilidadCop ?? 0;
    m.set(k, g);
  }
  return m;
}

// La columna Anotaciones va ajustada: la fila crece según lo que diga.
function altoPorAnotaciones(altos: Record<number, number>, filas: CeldaX[][], desde: number, hasta: number, col: number) {
  for (let r = desde; r <= hasta; r++) {
    const t = String((filas[r]?.[col] as any)?.v ?? '');
    const lineas = Math.ceil(t.length / 58);
    if (lineas > 1) altos[r] = 14 * lineas + 3;
  }
}

// Una tabla con cabecera oscura, filas y total con fórmula (y su valor ya
// calculado). Devuelve en qué filas quedaron los datos.
type ColTotal = { f: (desde: number, hasta: number, col: number) => string; v: number | null; s: Estilo };
function tabla(L: Lienzo, cabecera: string[], filas: CeldaX[][], total?: { etiqueta: string; columnas: Map<number, ColTotal> }) {
  const rCab = L.agregar(cabecera.map(h => c(h, 'th')));
  L.altos[rCab] = 30;
  const desde = L.fila;
  for (const f of filas) L.agregar(f);
  const hasta = L.fila - 1;
  let rTotal: number | null = null;
  if (total && filas.length) {
    const fila: CeldaX[] = cabecera.map((_, i) => c(i === 0 ? total.etiqueta : null, 'totalTexto'));
    for (const [col, t] of total.columnas) fila[col] = { f: t.f(desde, hasta, col), v: t.v, s: t.s };
    rTotal = L.agregar(fila);
  }
  return { rCab, desde, hasta, rTotal };
}
const suma = (s: Estilo, v: number | null): ColTotal => ({ f: (d, h, col) => `SUM(${refCelda(col, d)}:${refCelda(col, h)})`, v, s });

// ── Hoja de un cliente ──
function hojaCliente(dc: DatosCliente, periodoTxt: string, alertas: string[]): Hoja {
  const L = new Lienzo();
  const k = dc.c;
  L.encabezado(String(k.nombre ?? 'Cliente'), periodoTxt);

  const fechaDeId = (id: string) => { const d = dc.detalle.find(x => String(x.id) === id); return d ? fechaCorta(d.created_at) : ''; };
  const tasas = tasasPromedio(dc.detalle);
  const util = n0(k.utilidadCargues) + n0(k.utilidadConversiones);

  // Movimientos de la cuenta, resumidos.
  let entradas = 0, salidas = 0, comisiones = 0, mal = 0, curso = 0, otrasMonedas = 0;
  for (const t of dc.movs) {
    const e = estadoMov(t.status);
    if (e === 'mal') mal++; else if (e === 'curso') curso++;
    if (!esCop(t.currency)) { otrasMonedas++; continue; }
    if (e !== 'ok') continue;
    const dir = direccionDe(t);
    if (dir === 'Entrada') entradas += n0(t.amount); else if (dir === 'Salida') salidas += n0(t.amount);
    comisiones += n0(t.feeCop ?? t.fee);
  }

  const inicioBloque = L.fila;
  L.seccion('Cliente', 2);
  L.indicadores([
    ['Nombre', k.nombre ?? '', 'kpiTexto'],
    ['Documento', k.documento ?? '', 'kpiTexto'],
    ['Correo', k.email ?? '', 'kpiTexto'],
    ['Facturación Lincoin', `${NOMBRE_MODELO[modeloDe(k)]}${k.pais ? ` · país del registro: ${k.pais}` : ''}${k.modeloManual ? ' (ajustado a mano)' : ''}`, 'kpiTexto'],
    ['Última operación contable', aFecha(k.ultima), 'kpiFecha'],
  ]);
  L.seccion('Resumen contable', 2);
  L.indicadores([
    ['Cargues vigentes', n0(k.cargues), 'kpiEntero'],
    ['Cargues anulados', n0(k.anulados), 'kpiEntero'],
    ['Cargues corregidos', n0(k.corregidos), 'kpiEntero'],
    ['USDT que entró', n0(k.usdCargado), 'kpiUsd'],
    ['USDT que llegó', n0(k.usdLlego ?? k.usdCargado), 'kpiUsd'],
    ['Recibido por la venta (COP)', n0(k.cargadoTotalCop), 'kpiCop'],
    ['Tasa promedio de venta', tasas.venta, 'kpiTasa'],
    ['Acreditado al cliente (COP)', n0(k.cargadoCop), 'kpiCop'],
    ['Tasa promedio al cliente', tasas.cliente, 'kpiTasa'],
    ['Comisión Bre-B (COP)', n0(k.comisionBrebCop), 'kpiCop'],
    ['Utilidad de cargues', n0(k.utilidadCargues), 'kpiCop'],
    ['Conversiones', n0(k.conversiones), 'kpiEntero'],
    ['Convertido (COP)', n0(k.convertidoCop), 'kpiCop'],
    ['USD convertido', n0(k.usdConvertido), 'kpiUsd'],
    ['Utilidad de conversiones', n0(k.utilidadConversiones), 'kpiCop'],
    ['Utilidad neta Lincoin', util, 'kpiCop'],
    ['Ganancias', n0(k.gananciaCop), 'kpiCop'],
    ['Pérdidas', n0(k.perdidaCop), 'kpiCop'],
    ['Operaciones en pérdida', n0(k.enPerdida), 'kpiEntero'],
    ['Facturas de Lincoin emitidas', n0(k.facturadas), 'kpiEntero'],
    ['Facturado por Lincoin (COP)', n0(k.facturadoCop), 'kpiCop'],
    ['Por facturar', n0(k.porFacturar), 'kpiEntero'],
    ['Facturas con error', n0(k.facturasConError), 'kpiEntero'],
    ['Ajustes sin vincular', n0(k.ajustes), 'kpiEntero'],
    ['Ajustes sin vincular (COP)', n0(k.ajustadoCop), 'kpiCop'],
  ]);
  L.seccion('Movimientos de la cuenta en el período', 2);
  L.indicadores([
    ['Movimientos', dc.movs.length, 'kpiEntero'],
    ['Facturas que emitió la empresa', dc.facturasEmp.filter(validaEmp).length, 'kpiEntero'],
    ['Entradas completadas (COP)', entradas, 'kpiCop'],
    ['Salidas completadas (COP)', salidas, 'kpiCop'],
    ['Comisiones cobradas (COP)', comisiones, 'kpiCop'],
    ['Rechazados o fallidos', mal, 'kpiEntero'],
    ['En curso', curso, 'kpiEntero'],
    ['En otras monedas (USDT, USD…)', otrasMonedas, 'kpiEntero'],
  ]);
  const finBloque = L.fila;

  // Gráficos a la derecha del bloque de indicadores (se llenan abajo).
  const ALTO_G = 17;
  const filaG = inicioBloque + 1;
  L.hasta(Math.max(finBloque, filaG + ALTO_G) + 1);

  if (alertas.length) {
    L.seccion('Anotaciones', 10);
    for (const a of alertas) L.parrafo(a, 'alerta', 10, 130);
  }

  // Por riel (cargues).
  const porRiel = [...agrupar(dc.detalle, d => String(d.riel || 'Sin riel'), true).entries()].sort((a, b) => b[1].acreditado - a[1].acreditado);
  if (porRiel.length) {
    L.seccion('Cargues por riel', 8);
    tabla(L, ['Riel', 'Cargues', 'USDT', 'Recibido COP', 'Acreditado COP', 'Utilidad COP'],
      porRiel.map(([r, g]) => [c(r, 'texto'), c(g.n, 'entero'), c(g.usd, 'usd'), c(g.recibido, 'cop'), c(g.acreditado, 'cop'), c(g.utilidad, 'copUtil')]),
      { etiqueta: 'Total', columnas: new Map([[1, suma('totalEntero', porRiel.reduce((s, [, g]) => s + g.n, 0))], [2, suma('totalUsd', porRiel.reduce((s, [, g]) => s + g.usd, 0))], [3, suma('totalCop', porRiel.reduce((s, [, g]) => s + g.recibido, 0))], [4, suma('totalCop', porRiel.reduce((s, [, g]) => s + g.acreditado, 0))], [5, suma('totalCop', porRiel.reduce((s, [, g]) => s + g.utilidad, 0))]]) });
  }

  // Por mes, o por día si todo cae en un mes.
  const meses = new Set(dc.detalle.filter(d => d.liq && !d.liq.anulado).map(d => mesDe(String(d.created_at))));
  const porDia = meses.size <= 1;
  const tiempo = [...agrupar(dc.detalle, d => (porDia ? diaDe : mesDe)(String(d.created_at))).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (tiempo.length) {
    L.seccion(porDia ? 'Por día' : 'Por mes', 8);
    const t = tabla(L, [porDia ? 'Día' : 'Mes', 'Cargues', 'Acreditado COP', 'Recibido COP', 'Conversiones', 'Convertido COP', 'Utilidad COP'],
      tiempo.map(([p, g]) => [c(porDia ? nombreDia(p) : nombreMes(p), 'texto'), c(g.n, 'entero'), c(g.acreditado, 'cop'), c(g.recibido, 'cop'), c(g.conversiones, 'entero'), c(g.convertido, 'cop'), c(g.utilidad, 'copUtil')]),
      { etiqueta: 'Total', columnas: new Map([[1, suma('totalEntero', tiempo.reduce((s, [, g]) => s + g.n, 0))], [2, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.acreditado, 0))], [3, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.recibido, 0))], [4, suma('totalEntero', tiempo.reduce((s, [, g]) => s + g.conversiones, 0))], [5, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.convertido, 0))], [6, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.utilidad, 0))]]) });
    if (tiempo.length >= 2) {
      L.graficos.push({ tipo: 'columnas', titulo: `Acreditado ${porDia ? 'por día' : 'por mes'} (COP)`, serie: 'Acreditado', colCategorias: 0, colValores: 2, desdeFila: t.desde, hastaFila: t.hasta, formato: FMT_COP, color: VERDE, col: 3, fila: filaG, ancho: 7, alto: ALTO_G });
    }
  }

  // Cada operación contable.
  L.seccion('Operaciones contables (cargues, conversiones y ajustes)', 12);
  const ordenadas = [...dc.detalle].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const filasOps = ordenadas.map(d => {
    const { valores, anotaciones } = filaOperacion(d, fechaDeId, modeloDe(k));
    valores[IDX_ANOTACIONES] = anotaciones.join(' · ');
    return valores.map((v, i) => c(v, ESTILOS_OPS[i]));
  });
  if (filasOps.length) {
    const vigentes = ordenadas.map(d => filaOperacion(d, fechaDeId, modeloDe(k)).valores).filter(v => v[3] !== 'Anulado');
    const totalCol = (i: number) => vigentes.reduce((s, v) => s + (typeof v[i] === 'number' ? v[i] : 0), 0);
    const cols = new Map<number, ColTotal>();
    for (const i of SUMA_OPS) {
      cols.set(i, {
        f: (d, h, col) => `SUMIFS(${refCelda(col, d)}:${refCelda(col, h)},${refCelda(3, d)}:${refCelda(3, h)},"<>Anulado")`,
        v: totalCol(i), s: i === 4 || i === 5 ? 'totalUsd' : 'totalCop',
      });
    }
    cols.set(10, suma('totalCop', ordenadas.map(d => filaOperacion(d, fechaDeId, modeloDe(k)).valores[10]).reduce((s: number, v: any) => s + (typeof v === 'number' ? v : 0), 0)));
    const t = tabla(L, COLS_OPS, filasOps, { etiqueta: 'Total (sin anulados)', columnas: cols });
    altoPorAnotaciones(L.altos, L.filas, t.desde, t.hasta, 16);
    // Las tasas del total no son una suma: van como valor.
    if (t.rTotal != null) {
      L.filas[t.rTotal][6] = c(tasas.venta, 'totalTasa');
      L.filas[t.rTotal][8] = c(tasas.cliente, 'totalTasa');
    }
    L.parrafo('Los ajustes vinculados a un cargue no se restan aparte: ya están dentro del cargue que revierten (anulado o corregido). La columna "Ajuste COP" suma solo los ajustes sin vincular y los créditos a favor del cliente.', 'nota', 12, 160);
  } else {
    L.parrafo('Sin cargues, conversiones ni ajustes en el período.', 'nota', 8);
  }

  // Movimientos de la cuenta: por tipo y uno por uno.
  L.seccion('Movimientos de la cuenta por tipo', 9);
  const porTipo = new Map<string, { tipo: string; moneda: string; dir: string; n: number; ok: number; monto: number; comision: number; mal: number; curso: number }>();
  const copPorTipo = new Map<string, number>();
  for (const t of dc.movs) {
    const tipo = TIPOS[txt(t.type)] ?? txt(t.type);
    const moneda = monedaAdmin(t);
    const key = `${tipo}|${moneda}`;
    const g = porTipo.get(key) ?? { tipo, moneda, dir: direccionDe(t), n: 0, ok: 0, monto: 0, comision: 0, mal: 0, curso: 0 };
    const e = estadoMov(t.status);
    g.n++;
    if (e === 'ok') { g.ok++; g.monto += n0(t.amount); g.comision += n0(t.feeCop ?? t.fee); if (esCop(t.currency)) copPorTipo.set(tipo, (copPorTipo.get(tipo) ?? 0) + n0(t.amount)); }
    else if (e === 'mal') g.mal++; else g.curso++;
    porTipo.set(key, g);
  }
  const tipos = [...porTipo.values()].sort((a, b) => b.monto - a.monto);
  if (tipos.length) {
    tabla(L, ['Tipo', 'Moneda / riel', 'Dirección', 'Movimientos', 'Completados', 'Monto completado', 'Comisiones', 'Rechazados o fallidos', 'En curso'],
      tipos.map(g => [c(g.tipo, 'texto'), c(g.moneda, 'texto'), c(g.dir, 'texto'), c(g.n, 'entero'), c(g.ok, 'entero'), c(g.monto, esCop(g.moneda) ? 'cop' : 'usd'), c(g.comision, 'cop'), c(g.mal, 'entero'), c(g.curso, 'entero')]));
    L.parrafo('El monto completado está en la moneda de cada fila: no se suman pesos con USDT. Lo rechazado o fallido no movió plata.', 'nota', 9, 160);
    const copTipos = [...copPorTipo.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (copTipos.length) {
      L.agregar([]);
      const t = tabla(L, ['Tipo', 'Movido en pesos (completado)'], copTipos.map(([tp, v]) => [c(tp, 'texto'), c(v, 'cop')]));
      if (copTipos.length >= 2) {
        L.graficos.push({ tipo: 'barras', titulo: 'Movido en pesos por tipo (completado)', serie: 'COP', colCategorias: 0, colValores: 1, desdeFila: t.desde, hastaFila: t.hasta, formato: FMT_COP, color: '15181A', col: 11, fila: filaG, ancho: 7, alto: ALTO_G });
      }
    }
  } else {
    L.parrafo('Sin movimientos de la cuenta en el período.', 'nota', 8);
  }

  L.seccion('Movimientos de la cuenta, uno por uno', 16);
  if (dc.movs.length) {
    tabla(L, COLS_MOVS, dc.movs.map(t => filaMov(t).map((v, i) => c(v, ESTILOS_MOVS[i]))));
  }
  if (dc.movsTruncado) L.parrafo('El historial de esta cuenta pasa de 10.000 movimientos: aquí están los más recientes.', 'alerta', 10);

  return {
    nombre: String(k.nombre ?? 'Cliente'),
    filas: L.filas, combinar: L.combinar, altos: L.altos, graficos: L.graficos,
    cabecera: null, fijar: 3, color: VERDE, imprimirAncho: true,
    anchos: [30, 24, 16, 18, 14, 14, 13, 16, 13, 16, 14, 14, 16, 18, 18, 14, 54, 38, 18, 16, 12, 40, 38],
  };
}

// ── Movimientos: una fila por movimiento ──
// 22 dic: con la factura que la EMPRESA emitió por el movimiento en su
// Siigo (comprobantes), además de su comprobante. Las de Lincoin van en
// Operaciones y en las hojas de facturación.
const COLS_MOVS = ['Fecha', 'Tipo', 'Dirección', 'Estado', 'Moneda / riel', 'Monto', 'Comisión', 'Beneficiario / contraparte', 'Documento', 'Banco / método', 'Cuenta / llave', 'Motivo del envío', 'Motivo del rechazo', 'Referencia del proveedor', 'Descripción',
  'Comprobante', 'Factura de la empresa', 'Nº factura de la empresa', 'Tipo de documento', 'Fecha de la factura', 'DIAN', 'CUFE', 'Id'];
const ESTILOS_MOVS: Estilo[] = ['fechaHora', 'texto', 'texto', 'texto', 'texto', 'usd', 'usd', 'texto', 'texto', 'texto', 'texto', 'texto', 'texto', 'texto', 'texto',
  'texto', 'texto', 'texto', 'texto', 'fechaHora', 'texto', 'texto', 'texto'];

// Cómo se lee la factura de la empresa (comprobantes.factura_*).
const ESTADO_FACTURA_EMP: Record<string, string> = {
  emitida: 'Emitida', emitiendo: 'Emitiendo (verificar en Siigo)', por_confirmar: 'Por confirmar en Siigo', pendiente: 'Pendiente', en_cola: 'En cola',
  error: 'Error', anulada: 'Anulada', restringida: 'Restringida (no se factura)', omitida: 'No aplica',
};
const TIPO_FACTURA_EMP: Record<string, string> = { FV: 'Factura de venta', DS: 'Documento soporte' };
const dianDe = (f: any): string => !f || f.estado !== 'emitida' ? '' : f.dian === 'rechazada' ? 'Rechazada' : f.dian === 'sin_enviar' ? 'Sin enviar' : 'Enviada';
// Una factura de la empresa que vale: emitida y no rechazada por la DIAN.
const validaEmp = (f: any): boolean => f?.estado === 'emitida' && f?.dian !== 'rechazada';
const estadoFacturaEmp = (f: any): string => f?.estado ? (ESTADO_FACTURA_EMP[f.estado] ?? f.estado) : '';
const tipoFacturaEmp = (f: any): string => f?.tipo ? (TIPO_FACTURA_EMP[f.tipo] ?? f.tipo) : '';

const filaMov = (t: any): any[] => {
  const f = t.facturaEmpresa;
  return [
    fechaDe(t), TIPOS[txt(t.type)] ?? txt(t.type), direccionDe(t), txt(t.status), monedaAdmin(t),
    num(t.amount), num(t.feeCop ?? t.fee),
    txt(t.beneficiary ?? t.recipient?.holderName ?? t.recipientName ?? t.counterparty),
    txt(t.documentNumber ?? t.recipient?.documentNumber),
    txt(t.bank), txt(t.account ?? t.recipient?.key ?? t.recipient?.accountNumber),
    txt(t.motivoTexto ?? t.reason), txt(t.providerError ?? t.errorMessage),
    txt(t.providerRef ?? t.reference ?? t.txHash), txt(t.title),
    txt(f?.comprobante), estadoFacturaEmp(f), txt(f?.numero), tipoFacturaEmp(f), aFecha(f?.at), dianDe(f), txt(f?.cufe),
    txt(t.id),
  ];
};

// Anotaciones de un cliente: lo que hay que mirar, en una línea cada cosa.
function alertasDe(dc: DatosCliente): { tipo: string; detalle: string; monto: number | null }[] {
  const k = dc.c;
  const a: { tipo: string; detalle: string; monto: number | null }[] = [];
  for (const e of dc.errores) a.push({ tipo: 'Datos incompletos', detalle: e, monto: null });
  if (n0(k.enPerdida) > 0) a.push({ tipo: 'Operaciones en pérdida', detalle: `${plural(n0(k.enPerdida), 'operación tiene', 'operaciones tienen')} utilidad negativa por ${pesos(k.perdidaCop)}: se acreditó más de lo que se recibió por la venta. Si es un cargue errado ya descontado, vincula su débito; si los USDT o las tasas están mal, hay que corregir el cargue.`, monto: n0(k.perdidaCop) });
  if (n0(k.ajustes) > 0) a.push({ tipo: 'Ajustes sin vincular', detalle: `${plural(n0(k.ajustes), 'ajuste', 'ajustes')} (débito) por ${pesos(k.ajustadoCop)} sin vincular a un cargue. Si corrigen un cargue hecho por error, vincúlalos para que el cargue quede anulado o corregido.`, monto: -n0(k.ajustadoCop) });
  if (n0(k.facturasDeAnulados) > 0) a.push({ tipo: 'Factura de un cargue anulado', detalle: `${plural(n0(k.facturasDeAnulados), 'cargue anulado ya tenía', 'cargues anulados ya tenían')} factura emitida: anúlala en Siigo o haz la nota crédito.`, monto: null });
  if (n0(k.facturasConError) > 0) a.push({ tipo: 'Facturas con error', detalle: `${plural(n0(k.facturasConError), 'factura quedó', 'facturas quedaron')} con error. El motivo está en la columna Anotaciones de cada operación.`, monto: null });
  if (n0(k.porFacturar) > 0) a.push({ tipo: 'Por facturar', detalle: `${plural(n0(k.porFacturar), 'operación facturable no tiene', 'operaciones facturables no tienen')} factura de Lincoin todavía.`, monto: null });
  if (n0(k.sinUtilidad) > 0) a.push({ tipo: 'Sin utilidad registrada', detalle: `${plural(n0(k.sinUtilidad), 'operación no guardó', 'operaciones no guardaron')} la utilidad. No se facturan solas: hay que confirmarla.`, monto: null });
  if (Math.abs(n0(k.utilidadEstimada)) > 0) a.push({ tipo: 'Utilidad estimada', detalle: `${pesos(k.utilidadEstimada)} de la utilidad es estimada con la tasa de la mesa OTC.`, monto: n0(k.utilidadEstimada) });
  if (n0(k.anulados) > 0) a.push({ tipo: 'Cargues anulados', detalle: `${plural(n0(k.anulados), 'cargue anulado', 'cargues anulados')} con su débito: no suman ni dejan utilidad.`, monto: null });
  const mal = dc.movs.filter(t => estadoMov(t.status) === 'mal');
  if (mal.length) a.push({ tipo: 'Movimientos rechazados o fallidos', detalle: `${plural(mal.length, 'movimiento quedó', 'movimientos quedaron')} rechazado o fallido en el período (no movieron plata).`, monto: null });
  const curso = dc.movs.filter(t => estadoMov(t.status) === 'curso');
  if (curso.length) a.push({ tipo: 'Movimientos en curso', detalle: `${plural(curso.length, 'movimiento sigue', 'movimientos siguen')} pendiente o en proceso.`, monto: null });
  if (dc.movsTruncado) a.push({ tipo: 'Historial cortado', detalle: 'La cuenta tiene más de 10.000 movimientos: el archivo trae los más recientes.', monto: null });
  return a;
}

// Las filas de una misma persona (mismo correo) son una sola.
function unaPorPersona(clientes: any[]) {
  const vistos = new Map<string, any>();
  for (const k of clientes) {
    const clave = String(k.email ?? '').trim().toLowerCase() || String(k.userId);
    if (!vistos.has(clave)) vistos.set(clave, k);
  }
  return [...vistos.values()];
}

export type OpcionesReporte = {
  /** Las filas de clientes del resumen (contabilidad_resumen) que van en el archivo. */
  clientes: any[];
  periodo: { nombre: string; desde?: string; hasta?: string };
  onProgreso?: (hechos: number, total: number) => void;
};

export async function armarReporteContabilidad(o: OpcionesReporte): Promise<{ hojas: Hoja[]; avisos: string[] }> {
  const personas = unaPorPersona(o.clientes);
  const datos: DatosCliente[] = new Array(personas.length);
  let hechos = 0;
  o.onProgreso?.(0, personas.length);
  // De a tres a la vez: rápido sin ahogar al servidor.
  let siguiente = 0;
  await Promise.all(Array.from({ length: Math.min(3, personas.length) }, async () => {
    while (siguiente < personas.length) {
      const i = siguiente++;
      datos[i] = await leerCliente(personas[i], o.periodo.desde, o.periodo.hasta);
      o.onProgreso?.(++hechos, personas.length);
    }
  }));
  datos.sort((a, b) => (n0(b.c.cargadoTotalCop) + n0(b.c.convertidoCop)) - (n0(a.c.cargadoTotalCop) + n0(a.c.convertidoCop)));
  // Un cliente sin operaciones ni movimientos en el rango no lleva hoja: el
  // archivo es del período elegido y nada más.
  for (let i = datos.length - 1; i >= 0; i--) {
    if (!datos[i].detalle.length && !datos[i].movs.length && !datos[i].errores.length) datos.splice(i, 1);
  }

  const hasta = o.periodo.hasta ? new Date(Date.parse(o.periodo.hasta) - 1).toISOString() : new Date().toISOString();
  const rangoTxt = o.periodo.desde ? `${nombreDia(diaDe(o.periodo.desde))} a ${nombreDia(diaDe(hasta))}` : 'todo el historial';
  const generado = new Date().toLocaleString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const periodoTxt = `${o.periodo.nombre} (${rangoTxt}) · generado el ${generado}`;

  const alertas = datos.map(alertasDe);
  const avisos = datos.flatMap(d => d.errores.map(e => `${d.c.nombre}: ${e}`));

  // ── Resumen ──
  const R = new Lienzo();
  R.encabezado('Contabilidad Lincoin', periodoTxt);
  const T = (campo: string) => datos.reduce((s, d) => s + n0(d.c[campo]), 0);
  const util = T('utilidadCargues') + T('utilidadConversiones');
  const todos = datos.flatMap(d => d.detalle);
  const tasas = tasasPromedio(todos);
  const movsTodos = datos.flatMap(d => d.movs.map(t => ({ t, d })));
  const inicioBloque = R.fila;
  R.seccion('Totales del período', 2);
  R.indicadores([
    ['Clientes', datos.length, 'kpiEntero'],
    ['Cargues vigentes', T('cargues'), 'kpiEntero'],
    ['Cargues anulados', T('anulados'), 'kpiEntero'],
    ['USDT que entró', T('usdCargado'), 'kpiUsd'],
    ['USDT que llegó', datos.reduce((s, d) => s + n0(d.c.usdLlego ?? d.c.usdCargado), 0), 'kpiUsd'],
    ['Recibido por la venta (COP)', T('cargadoTotalCop'), 'kpiCop'],
    ['Tasa promedio de venta', tasas.venta, 'kpiTasa'],
    ['Acreditado a clientes (COP)', T('cargadoCop'), 'kpiCop'],
    ['Tasa promedio al cliente', tasas.cliente, 'kpiTasa'],
    ['Comisión Bre-B (COP)', T('comisionBrebCop'), 'kpiCop'],
    ['Utilidad de cargues', T('utilidadCargues'), 'kpiCop'],
    ['Conversiones', T('conversiones'), 'kpiEntero'],
    ['Convertido (COP)', T('convertidoCop'), 'kpiCop'],
    ['USD convertido', T('usdConvertido'), 'kpiUsd'],
    ['Utilidad de conversiones', T('utilidadConversiones'), 'kpiCop'],
    ['Utilidad neta Lincoin', util, 'kpiCop'],
    ['Ganancias', T('gananciaCop'), 'kpiCop'],
    ['Pérdidas', T('perdidaCop'), 'kpiCop'],
    ['Operaciones en pérdida', T('enPerdida'), 'kpiEntero'],
    ['Utilidad estimada (mesa OTC)', T('utilidadEstimada'), 'kpiCop'],
    ['Facturas de Lincoin emitidas', T('facturadas'), 'kpiEntero'],
    ['Facturado por Lincoin (COP)', T('facturadoCop'), 'kpiCop'],
    ['Facturas emitidas por las empresas', datos.reduce((s, d) => s + d.facturasEmp.filter(validaEmp).length, 0), 'kpiEntero'],
    ['Por facturar', T('porFacturar'), 'kpiEntero'],
    ['Facturas con error', T('facturasConError'), 'kpiEntero'],
    ['Ajustes sin vincular', T('ajustes'), 'kpiEntero'],
    ['Ajustes sin vincular (COP)', T('ajustadoCop'), 'kpiCop'],
    ['Movimientos de las cuentas', movsTodos.length, 'kpiEntero'],
    ['Anotaciones por revisar', alertas.reduce((s, a) => s + a.length, 0), 'kpiEntero'],
  ]);
  const ALTO_G = 16;
  const filaG = inicioBloque + 1;
  R.hasta(Math.max(R.fila, filaG + 2 * ALTO_G + 1) + 1);

  // Facturación por modelo: lo que la contadora tiene que separar.
  const deModelo = (m: string) => datos.filter(d => modeloDe(d.c) === m);
  const sumaDe = (ds: DatosCliente[], campo: string) => ds.reduce((s, d) => s + n0(d.c[campo]), 0);
  const col = deModelo('colombia'), ext = deModelo('exterior');
  R.seccion('Facturación por modelo', 2);
  R.indicadores([
    ['Colombia · clientes (factura diaria)', col.length, 'kpiEntero'],
    ['Colombia · facturas diarias emitidas', sumaDe(col, 'facturasDiarias'), 'kpiEntero'],
    ['Colombia · facturado (COP)', sumaDe(col, 'facturadoCop'), 'kpiCop'],
    ['Colombia · operaciones por facturar', sumaDe(col, 'porFacturar'), 'kpiEntero'],
    ['Exterior · clientes (por movimiento)', ext.length, 'kpiEntero'],
    ['Exterior · facturas emitidas', sumaDe(ext, 'facturadas'), 'kpiEntero'],
    ['Exterior · facturado (COP)', sumaDe(ext, 'facturadoCop'), 'kpiCop'],
    ['Exterior · operaciones por facturar', sumaDe(ext, 'porFacturar'), 'kpiEntero'],
  ]);
  R.parrafo('Exterior (empresas de otros países, que no facturan en Colombia): Lincoin les factura cada movimiento; el detalle está en la hoja «Exterior por movimiento», ya facturado. Colombia: una factura por cliente y por día, emitida el día siguiente con todo lo que movió ese día (terceros + comisión de Lincoin con IVA); el detalle está en la hoja «Facturas diarias (Colombia)».', 'nota', 12, 150);

  // Por cliente: primero Colombia, después exterior; dentro, por volumen.
  R.seccion('Por cliente', 12);
  const datosCli = [...datos].sort((a, b) => (modeloDe(a.c) === modeloDe(b.c) ? 0 : modeloDe(a.c) === 'colombia' ? -1 : 1));
  const filasCli = datosCli.map(d => {
    const k = d.c;
    const u = n0(k.utilidadCargues) + n0(k.utilidadConversiones);
    return [c(k.nombre, 'texto'), c(k.documento ?? '', 'texto'), c(k.email ?? '', 'texto'), c(NOMBRE_MODELO[modeloDe(k)], 'texto'), c(n0(k.cargues), 'entero'), c(n0(k.anulados), 'entero'),
      c(n0(k.usdCargado), 'usd'), c(n0(k.cargadoTotalCop), 'cop'), c(n0(k.cargadoCop), 'cop'), c(n0(k.utilidadCargues), 'copUtil'),
      c(n0(k.conversiones), 'entero'), c(n0(k.convertidoCop), 'cop'), c(n0(k.utilidadConversiones), 'copUtil'), c(u, 'copUtil'),
      c(util ? u / util : null, 'pct'), c(n0(k.enPerdida), 'entero'), c(n0(k.ajustes), 'entero'), c(n0(k.facturadas), 'entero'),
      c(n0(k.facturadoCop), 'cop'), c(n0(k.porFacturar), 'entero'), c(d.movs.length, 'entero'), c(aFecha(k.ultima), 'fechaHora')];
  });
  const sumaCampo = (campo: string) => datos.reduce((s, d) => s + n0(d.c[campo]), 0);
  const tCli = tabla(R, ['Cliente', 'Documento', 'Correo', 'Facturación', 'Cargues', 'Anulados', 'USDT entró', 'Recibido COP', 'Acreditado COP', 'Utilidad cargues', 'Conversiones', 'Convertido COP', 'Utilidad conversiones', 'Utilidad neta', '% de la utilidad', 'En pérdida', 'Ajustes sin vincular', 'Facturas emitidas', 'Facturado COP', 'Por facturar', 'Movimientos', 'Última operación'],
    filasCli, { etiqueta: 'Total', columnas: new Map([
      [4, suma('totalEntero', sumaCampo('cargues'))], [5, suma('totalEntero', sumaCampo('anulados'))], [6, suma('totalUsd', sumaCampo('usdCargado'))],
      [7, suma('totalCop', sumaCampo('cargadoTotalCop'))], [8, suma('totalCop', sumaCampo('cargadoCop'))], [9, suma('totalCop', sumaCampo('utilidadCargues'))],
      [10, suma('totalEntero', sumaCampo('conversiones'))], [11, suma('totalCop', sumaCampo('convertidoCop'))], [12, suma('totalCop', sumaCampo('utilidadConversiones'))],
      [13, suma('totalCop', util)], [14, suma('totalPct', util ? 1 : null)], [15, suma('totalEntero', sumaCampo('enPerdida'))], [16, suma('totalEntero', sumaCampo('ajustes'))],
      [17, suma('totalEntero', sumaCampo('facturadas'))], [18, suma('totalCop', sumaCampo('facturadoCop'))], [19, suma('totalEntero', sumaCampo('porFacturar'))],
      [20, suma('totalEntero', movsTodos.length)],
    ]) });
  if (datos.length >= 2) {
    R.graficos.push({ tipo: 'barras', titulo: 'Utilidad neta por cliente (COP)', serie: 'Utilidad neta', colCategorias: 0, colValores: 13, desdeFila: tCli.desde, hastaFila: tCli.hasta, formato: FMT_COP, color: VERDE, col: 3, fila: filaG, ancho: 7, alto: ALTO_G });
    R.graficos.push({ tipo: 'barras', titulo: 'Acreditado por cliente (COP)', serie: 'Acreditado', colCategorias: 0, colValores: 8, desdeFila: tCli.desde, hastaFila: tCli.hasta, formato: FMT_COP, color: '15181A', col: 3, fila: filaG + ALTO_G + 1, ancho: 7, alto: ALTO_G });
  }

  // Por riel (cargues).
  const porRiel = [...agrupar(todos, d => String(d.riel || 'Sin riel'), true).entries()].sort((a, b) => b[1].acreditado - a[1].acreditado);
  if (porRiel.length) {
    R.seccion('Cargues por riel', 8);
    const totAcr = porRiel.reduce((s, [, g]) => s + g.acreditado, 0);
    const t = tabla(R, ['Riel', 'Cargues', 'USDT', 'Recibido COP', 'Acreditado COP', 'Utilidad COP', '% del acreditado'],
      porRiel.map(([r, g]) => [c(r, 'texto'), c(g.n, 'entero'), c(g.usd, 'usd'), c(g.recibido, 'cop'), c(g.acreditado, 'cop'), c(g.utilidad, 'copUtil'), c(totAcr ? g.acreditado / totAcr : null, 'pct')]),
      { etiqueta: 'Total', columnas: new Map([[1, suma('totalEntero', porRiel.reduce((s, [, g]) => s + g.n, 0))], [2, suma('totalUsd', porRiel.reduce((s, [, g]) => s + g.usd, 0))], [3, suma('totalCop', porRiel.reduce((s, [, g]) => s + g.recibido, 0))], [4, suma('totalCop', totAcr)], [5, suma('totalCop', porRiel.reduce((s, [, g]) => s + g.utilidad, 0))], [6, suma('totalPct', totAcr ? 1 : null)]]) });
    if (porRiel.length >= 2) R.graficos.push({ tipo: 'barras', titulo: 'Acreditado por riel (COP)', serie: 'Acreditado', colCategorias: 0, colValores: 4, desdeFila: t.desde, hastaFila: t.hasta, formato: FMT_COP, color: '15181A', col: 11, fila: filaG + ALTO_G + 1, ancho: 7, alto: ALTO_G });
  }

  // Por mes, o por día si todo es de un mes.
  const meses = new Set(todos.filter(d => d.liq && !d.liq.anulado).map(d => mesDe(String(d.created_at))));
  const porDia = meses.size <= 1;
  const tiempo = [...agrupar(todos, d => (porDia ? diaDe : mesDe)(String(d.created_at))).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (tiempo.length) {
    R.seccion(porDia ? 'Por día' : 'Por mes', 8);
    const t = tabla(R, [porDia ? 'Día' : 'Mes', 'Cargues', 'USDT', 'Recibido COP', 'Acreditado COP', 'Conversiones', 'Convertido COP', 'Utilidad COP'],
      tiempo.map(([p, g]) => [c(porDia ? nombreDia(p) : nombreMes(p), 'texto'), c(g.n, 'entero'), c(g.usd, 'usd'), c(g.recibido, 'cop'), c(g.acreditado, 'cop'), c(g.conversiones, 'entero'), c(g.convertido, 'cop'), c(g.utilidad, 'copUtil')]),
      { etiqueta: 'Total', columnas: new Map([[1, suma('totalEntero', tiempo.reduce((s, [, g]) => s + g.n, 0))], [2, suma('totalUsd', tiempo.reduce((s, [, g]) => s + g.usd, 0))], [3, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.recibido, 0))], [4, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.acreditado, 0))], [5, suma('totalEntero', tiempo.reduce((s, [, g]) => s + g.conversiones, 0))], [6, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.convertido, 0))], [7, suma('totalCop', tiempo.reduce((s, [, g]) => s + g.utilidad, 0))]]) });
    if (tiempo.length >= 2) R.graficos.push({ tipo: 'columnas', titulo: `Utilidad ${porDia ? 'por día' : 'por mes'} (COP)`, serie: 'Utilidad', colCategorias: 0, colValores: 7, desdeFila: t.desde, hastaFila: t.hasta, formato: FMT_COP, color: VERDE, col: 11, fila: filaG, ancho: 7, alto: ALTO_G });
  }
  R.parrafo('Los totales no incluyen los cargues anulados ni sus reversas. La utilidad neta es lo recibido por la venta menos lo acreditado al cliente (en conversiones, la diferencia de tasa), con las pérdidas restadas. El detalle de cada cliente está en su hoja; las fórmulas de los totales se recalculan al abrir.', 'nota', 12, 170);

  // ── Anotaciones ──
  const A = new Lienzo();
  A.encabezado('Anotaciones', periodoTxt);
  A.seccion('Lo que hay que revisar', 5);
  const filasAl = datos.flatMap((d, i) => alertas[i].map(x => [c(d.c.nombre, 'textoAjustado'), c(x.tipo, 'textoAjustado'), c(x.detalle, 'textoAjustado'), c(x.monto, 'cop')]));
  if (filasAl.length) {
    const t = tabla(A, ['Cliente', 'Qué', 'Detalle', 'Monto COP'], filasAl);
    for (let r = t.desde; r <= t.hasta; r++) A.altos[r] = Math.max(15, 14 * Math.ceil(String((A.filas[r][2] as any)?.v ?? '').length / 95) + 4);
  } else A.parrafo('Nada pendiente en el período.', 'nota', 4);
  A.seccion('Cómo leer este archivo', 5);
  for (const [k, v] of [
    ['Recibido por la venta', 'Lo que se recibió en pesos por vender los USDT que mandó el cliente.'],
    ['Acreditado al cliente', 'Lo que se le cargó al saldo del cliente en Lincoin.'],
    ['Utilidad', 'Recibido menos acreditado (y menos la comisión Bre-B si aplica). En conversiones, la diferencia de tasa. Puede ser negativa: eso es una pérdida.'],
    ['Tasa de venta / tasa al cliente', 'Recibido sobre los USDT que llegaron / acreditado (más comisión Bre-B) sobre los USDT que entraron. En el total, solo cargues.'],
    ['Anulado', 'Cargue revertido completo por un débito vinculado: no suma ni deja utilidad, y su débito no se resta aparte.'],
    ['Corregido', 'Cargue revertido en parte por un débito vinculado: suma lo que quedó.'],
    ['Ajuste sin vincular', 'Débito que no se ha asociado a un cargue. No suma en los totales del cliente hasta vincularlo.'],
    ['Utilidad estimada', 'Calculada con la tasa de la mesa OTC porque la operación no guardó la suya.'],
    ['Facturación Colombia', 'Empresas de Colombia: una factura por cliente y por día, emitida el día siguiente con todo lo que movió (terceros + comisión con IVA). Hoja «Facturas diarias (Colombia)».'],
    ['Facturación exterior', 'Empresas de otros países: una factura por cada movimiento, ya emitida por Lincoin. Hoja «Exterior por movimiento».'],
    ['Facturas de las empresas', 'Las que cada empresa emitió en su propio Siigo por sus movimientos (factura de venta o documento soporte), con número, estado, DIAN y CUFE. Hoja «Facturas de las empresas» y columnas en «Movimientos».'],
    ['Movimientos de la cuenta', 'Envíos, pagos, retiros, cargues y conversiones de la cuenta en el período. Lo rechazado o fallido no movió plata.'],
    ['Fechas', 'En la hora del computador que descargó el archivo. Los meses y días de los totales son los de Colombia.'],
  ]) {
    const r = A.agregar([c(k, 'etiqueta'), c(null, 'etiqueta'), c(v, 'textoAjustado')]);
    A.combinar.push(`${refCelda(0, r)}:${refCelda(1, r)}`);
  }

  // ── Operaciones (todas) ──
  const filasTodas: CeldaX[][] = [];
  for (const d of datos) {
    const fechaDeId = (id: string) => { const x = d.detalle.find(y => String(y.id) === id); return x ? fechaCorta(x.created_at) : ''; };
    for (const op of [...d.detalle].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
      const { valores, anotaciones } = filaOperacion(op, fechaDeId, modeloDe(d.c));
      valores[IDX_ANOTACIONES] = anotaciones.join(' · ');
      filasTodas.push([c(d.c.nombre, 'texto'), c(NOMBRE_MODELO[modeloDe(d.c)], 'texto'), ...valores.map((v, i) => c(v, ESTILOS_OPS[i]))]);
    }
  }
  const hojaOps: Hoja = {
    nombre: 'Operaciones', color: '6B716C', cabecera: null, fijar: 1, imprimirAncho: true,
    filas: [['Cliente', 'Facturación', ...COLS_OPS].map(h => c(h, 'th')), ...filasTodas],
    filtro: filasTodas.length ? `A1:${refCelda(COLS_OPS.length + 1, filasTodas.length)}` : null,
    altos: { 0: 30 },
    anchos: [28, 24, 18, 22, 30, 14, 12, 12, 12, 16, 12, 16, 14, 14, 16, 18, 26, 18, 22, 22, 54, 38],
  };
  altoPorAnotaciones(hojaOps.altos!, hojaOps.filas, 1, filasTodas.length, 18);

  // ── Facturas diarias (Colombia) ──
  // Una fila por cliente y por día: lo que va (o fue) en la factura diaria.
  // Lo que no entra (utilidad estimada o sin dato, sin utilidad) se cuenta
  // aparte: se confirma y se factura suelto desde Contabilidad.
  const D = new Lienzo();
  D.encabezado('Facturas diarias · clientes de Colombia', periodoTxt);
  D.parrafo('Una factura por cliente y por día, emitida el día siguiente (día vencido) con todo lo que el cliente movió ese día: ingresos recibidos para terceros + comisión de Lincoin (IVA incluido). La emite sola el sistema en Siigo.', 'nota', 10, 150);
  const filasDia: CeldaX[][] = [];
  for (const d of col) {
    // orden: la factura del día (1) antes que sus complementarias (2, 3…), y
    // lo que todavía no sale (hoy) al final del día — así la contadora lee
    // cada día de arriba abajo en el orden en que se emitió.
    const grupos = new Map<string, { dia: string; orden: number; n: number; terceros: number; comision: number; total: number; estado: string; numero: string; complementaria: string }>();
    const fueraPorDia = new Map<string, number>();
    for (const op of d.detalle) {
      if (op.type === 'adjustment' || !op.liq || op.liq.anulado || !op.liq.facturable) continue;
      const dia = op.factura?.diaria ?? diaDe(String(op.created_at));
      const enDiaria = !!op.factura?.diaria || (!op.factura && vaEnDiaria(op));
      if (!enDiaria) {
        // Con factura propia (las por movimiento de antes del cambio de
        // modelo) ya está facturada; sin factura es que no entró a la diaria.
        if (!op.factura) fueraPorDia.set(dia, (fueraPorDia.get(dia) ?? 0) + 1);
        continue;
      }
      const clave = op.factura?.diaria ? String(op.factura.clave ?? dia) : `pend:${dia}`;
      const nComp = op.factura?.diaria ? Number(String(op.factura.clave ?? '').split(':')[3] ?? 1) || 1 : 0;
      const g = grupos.get(clave) ?? { dia, orden: op.factura?.diaria ? nComp : 999, n: 0, terceros: 0, comision: 0, total: 0, estado: op.factura?.diaria ? (ESTADO_FACTURA[op.factura.estado] ?? op.factura.estado) : 'Por emitir (sale al día siguiente)', numero: op.factura?.diaria ? txt(op.factura.numero) : '', complementaria: nComp > 1 ? `complementaria ${nComp}` : '' };
      g.n++; g.terceros += n0(op.liq.tercerosCop); g.comision += n0(op.liq.utilidadCop); g.total += n0(op.liq.totalCop);
      grupos.set(clave, g);
    }
    const notaFuera = (k: number) => `${k} operación${k === 1 ? '' : 'es'} del día fuera de la diaria (utilidad sin confirmar o sin comisión)`;
    const dias = Array.from(new Set([...[...grupos.values()].map(g => g.dia), ...fueraPorDia.keys()])).sort();
    for (const dia of dias) {
      const delDia = [...grupos.values()].filter(g => g.dia === dia).sort((a, b) => a.orden - b.orden);
      const k = fueraPorDia.get(dia) ?? 0;
      if (!delDia.length) {
        filasDia.push([c(d.c.nombre, 'texto'), c(d.c.documento ?? '', 'texto'), c(nombreDia(dia), 'texto'), c(0, 'entero'), c(0, 'cop'), c(0, 'cop'), c(0, 'cop'),
          c('Sin factura diaria', 'texto'), c('', 'texto'), c(notaFuera(k), 'textoAjustado')]);
        continue;
      }
      delDia.forEach((g, i) => {
        filasDia.push([c(d.c.nombre, 'texto'), c(d.c.documento ?? '', 'texto'), c(nombreDia(g.dia), 'texto'), c(g.n, 'entero'), c(g.terceros, 'cop'), c(g.comision, 'cop'), c(g.total, 'cop'),
          c(g.estado, 'texto'), c(g.numero, 'texto'),
          c([g.complementaria, i === 0 && k ? notaFuera(k) : ''].filter(Boolean).join(' · '), 'textoAjustado')]);
      });
    }
  }
  if (filasDia.length) {
    tabla(D, ['Cliente', 'NIT / documento', 'Día', 'Operaciones', 'Terceros COP', 'Comisión Lincoin COP (IVA incl.)', 'Total COP', 'Factura', 'Nº factura', 'Notas'], filasDia,
      { etiqueta: 'Total', columnas: new Map([[3, suma('totalEntero', filasDia.reduce((s, f) => s + n0((f[3] as any).v), 0))], [4, suma('totalCop', filasDia.reduce((s, f) => s + n0((f[4] as any).v), 0))], [5, suma('totalCop', filasDia.reduce((s, f) => s + n0((f[5] as any).v), 0))], [6, suma('totalCop', filasDia.reduce((s, f) => s + n0((f[6] as any).v), 0))]]) });
  } else D.parrafo('Ningún cliente de Colombia con operaciones por facturar en el período.', 'nota', 6);

  // ── Exterior: una factura por movimiento ──
  const X = new Lienzo();
  X.encabezado('Exterior · facturado por movimiento', periodoTxt);
  X.parrafo('Empresas de otros países (Perú, Brasil…), que no facturan en Colombia: Lincoin les factura cada movimiento. Esta hoja es lo ya facturado (o por facturar) operación por operación.', 'nota', 10, 150);
  const filasExt: CeldaX[][] = [];
  for (const d of ext) {
    for (const op of [...d.detalle].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
      if (op.type === 'adjustment' || !op.liq || op.liq.anulado || !op.liq.facturable) continue;
      const f = op.factura;
      filasExt.push([c(d.c.nombre, 'texto'), c(d.c.pais ?? '', 'texto'), c(d.c.documento ?? '', 'texto'), c(aFecha(op.created_at), 'fechaHora'),
        c(`${op.type === 'convert' ? 'Conversión' : 'Cargue'}${op.ref ? ` · ${op.ref}` : ''}`, 'texto'),
        c(num(op.liq.tercerosCop), 'cop'), c(num(op.liq.utilidadCop), 'copUtil'), c(num(op.liq.totalCop), 'cop'),
        c(f?.estado ? (ESTADO_FACTURA[f.estado] ?? f.estado) : 'Sin factura', 'texto'), c(txt(f?.numero), 'texto'), c(String(op.id), 'texto')]);
    }
  }
  if (filasExt.length) {
    tabla(X, ['Cliente', 'País', 'Documento', 'Fecha', 'Operación', 'Terceros COP', 'Comisión Lincoin COP', 'Total COP', 'Factura', 'Nº factura', 'Id'], filasExt,
      { etiqueta: 'Total', columnas: new Map([[5, suma('totalCop', filasExt.reduce((s, f) => s + n0((f[5] as any).v), 0))], [6, suma('totalCop', filasExt.reduce((s, f) => s + n0((f[6] as any).v), 0))], [7, suma('totalCop', filasExt.reduce((s, f) => s + n0((f[7] as any).v), 0))]]) });
  } else X.parrafo('Ningún cliente del exterior con operaciones en el período.', 'nota', 6);

  // ── Facturas de las empresas (22 dic) ──
  // Las que cada empresa emitió en SU Siigo por sus movimientos (comprobantes):
  // factura de venta cuando le pagan, documento soporte cuando paga. Pedido
  // del dueño: "que estén las columnas de las facturas que emitió cada
  // empresa". Primero un resumen por empresa y luego una por una.
  const F = new Lienzo();
  F.encabezado('Facturas que emitieron las empresas', periodoTxt);
  F.parrafo('Las facturas que cada empresa emitió en su propio Siigo por sus movimientos del período: factura de venta cuando le pagan, documento soporte cuando paga. No son facturas de Lincoin (esas están en «Facturas diarias (Colombia)» y «Exterior por movimiento»). La fecha del período es la del movimiento. DIAN: Enviada, Sin enviar (Siigo no la mandó todavía) o Rechazada (no vale).', 'nota', 10, 150);
  const esCopF = (f: any) => /^COP/i.test(String(f?.moneda ?? 'COP'));
  const conFact = datos.filter(d => d.facturasEmp.length);
  if (conFact.length) {
    F.seccion('Por empresa', 9);
    const filasRes = conFact.map(d => {
      const fs = d.facturasEmp;
      // Emitidas = válidas: una rechazada por la DIAN nunca valió y va aparte.
      const em = fs.filter(validaEmp);
      return [c(d.c.nombre, 'texto'), c(d.c.documento ?? '', 'texto'), c(em.length, 'entero'),
        c(em.filter(esCopF).reduce((x, f) => x + n0(f.monto), 0), 'cop'),
        c(fs.filter(f => f.estado === 'emitida' && f.dian === 'rechazada').length, 'entero'), c(em.filter(f => f.dian === 'sin_enviar').length, 'entero'),
        c(fs.filter(f => f.estado === 'anulada').length, 'entero'), c(fs.filter(f => f.estado === 'error').length, 'entero'),
        c(fs.filter(f => !['emitida', 'anulada', 'error'].includes(String(f.estado))).length, 'entero')];
    });
    const totalCol = (i: number) => filasRes.reduce((x, f) => x + n0((f[i] as any).v), 0);
    tabla(F, ['Empresa', 'NIT / documento', 'Emitidas (válidas)', 'Monto emitido COP', 'Rechazadas por la DIAN', 'Sin enviar a la DIAN', 'Anuladas', 'Con error', 'Otras (en curso, restringidas…)'], filasRes,
      { etiqueta: 'Total', columnas: new Map([[2, suma('totalEntero', totalCol(2))], [3, suma('totalCop', totalCol(3))], [4, suma('totalEntero', totalCol(4))], [5, suma('totalEntero', totalCol(5))], [6, suma('totalEntero', totalCol(6))], [7, suma('totalEntero', totalCol(7))], [8, suma('totalEntero', totalCol(8))]]) });
    F.seccion('Una por una', 16);
    const filasF = conFact.flatMap(d => [...d.facturasEmp]
      .sort((a, b) => String(a.movimientoAt).localeCompare(String(b.movimientoAt)))
      .map(f => [c(d.c.nombre, 'texto'), c(d.c.documento ?? '', 'texto'), c(aFecha(f.movimientoAt), 'fechaHora'), c(aFecha(f.at), 'fechaHora'),
        c(tipoFacturaEmp(f), 'texto'), c(txt(f.numero), 'texto'), c(estadoFacturaEmp(f), 'texto'), c(dianDe(f), 'texto'),
        c(txt(f.contraparte), 'texto'), c(num(f.monto), esCopF(f) ? 'cop' : 'usd'), c(txt(f.moneda), 'texto'), c(txt(f.comprobante), 'texto'),
        c(TIPOS[txt(f.tipoMov)] ?? txt(f.tipoMov), 'texto'), c(txt(f.cufe), 'texto'), c(txt(f.error), 'textoAjustado'), c(txt(f.transactionId), 'texto')]));
    tabla(F, ['Empresa', 'NIT / documento', 'Fecha del movimiento', 'Fecha de la factura', 'Tipo de documento', 'Nº factura', 'Estado', 'DIAN', 'Tercero', 'Monto', 'Moneda', 'Comprobante', 'Movimiento', 'CUFE', 'Error', 'Id del movimiento'], filasF);
  } else F.parrafo('Ninguna empresa emitió facturas por sus movimientos en el período (o su facturación no está activa).', 'nota', 6);

  // ── Movimientos (todos) ──
  const filasMovs = movsTodos.map(({ t, d }) => [c(d.c.nombre, 'texto'), ...filaMov(t).map((v, i) => c(v, ESTILOS_MOVS[i]))]);
  const hojaMovs: Hoja = {
    nombre: 'Movimientos', color: '6B716C', cabecera: null, fijar: 1, imprimirAncho: true,
    filas: [['Cliente', ...COLS_MOVS].map(h => c(h, 'th')), ...filasMovs],
    filtro: filasMovs.length ? `A1:${refCelda(COLS_MOVS.length, filasMovs.length)}` : null,
    altos: { 0: 30 },
    anchos: [28, 18, 20, 11, 12, 24, 16, 12, 30, 16, 22, 22, 24, 30, 30, 30, 14, 22, 18, 18, 18, 12, 40, 38],
  };

  const hojas: Hoja[] = [
    { nombre: 'Resumen', filas: R.filas, combinar: R.combinar, altos: R.altos, graficos: R.graficos, cabecera: null, fijar: 3, color: '15181A', imprimirAncho: true,
      anchos: [32, 20, 28, 16, 16, 16, 17, 17, 16, 16, 17, 16, 16, 13, 12, 13, 13, 17, 12, 13, 18] },
    { nombre: 'Anotaciones', filas: A.filas, combinar: A.combinar, altos: A.altos, cabecera: null, fijar: 3, color: 'B45309', imprimirAncho: true, anchos: [30, 28, 90, 16, 12] },
    { nombre: 'Facturas diarias (Colombia)', filas: D.filas, combinar: D.combinar, altos: D.altos, cabecera: null, fijar: 3, color: '22A35C', imprimirAncho: true, anchos: [30, 18, 16, 13, 18, 22, 18, 22, 16, 50] },
    { nombre: 'Exterior por movimiento', filas: X.filas, combinar: X.combinar, altos: X.altos, cabecera: null, fijar: 3, color: '2775CA', imprimirAncho: true, anchos: [30, 14, 18, 18, 20, 18, 18, 18, 18, 16, 38] },
    { nombre: 'Facturas de las empresas', filas: F.filas, combinar: F.combinar, altos: F.altos, cabecera: null, fijar: 3, color: '6D28D9', imprimirAncho: true, anchos: [30, 18, 18, 18, 18, 18, 22, 22, 28, 16, 10, 14, 16, 34, 40, 38] },
    hojaOps,
    hojaMovs,
    ...datos.map((d, i) => hojaCliente(d, periodoTxt, alertas[i].map(x => `${x.tipo}: ${x.detalle}`))),
  ];
  return { hojas, avisos };
}

/** Arma el informe y lo descarga. */
export async function descargarReporteContabilidad(o: OpcionesReporte): Promise<{ avisos: string[] }> {
  const { hojas, avisos } = await armarReporteContabilidad(o);
  const bytes = armarXlsx(hojas);
  const unico = o.clientes.length === 1 ? String(o.clientes[0]?.nombre ?? 'cliente') : o.periodo.nombre;
  const slug = unico.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'contabilidad';
  const url = URL.createObjectURL(new Blob([bytes], { type: MIME_XLSX }));
  const el = document.createElement('a');
  el.href = url;
  el.download = `lincoin-contabilidad-${slug}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return { avisos };
}
