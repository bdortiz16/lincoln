import React, { useEffect, useMemo, useRef, useState } from 'react';
import { pedirMouv, pedirAdmin } from './adminApi';
import { useMovimientosCliente } from './useMovimientosCliente';
import { descargarMovimientosCliente, direccionDe, TIPOS } from './excelMovimientosCliente';
import { descargarXlsx } from '../lib/xlsx';
import { CuentaBrasilCliente, SolicitudesBrasil } from './AdminCuentasBrasil';
import { useDatabase } from '../context/DatabaseContext';
import { nombreCuenta, cuentaAchDe, esBrebTx } from '../lib/nombreCuenta';
import { dibujarComprobante, montoComprobante, type CampoComprobante } from '../lib/comprobanteImagen';
import { tipoDocumentoMostrado } from '../lib/textoCliente';
import { BanderaPais } from './BanderaPais';
import { banderaExterior } from '../lib/banderaPais';

// ─────────────────────────────────────────────────────────────
// AdminClientes — maestro-detalle.
//
// La lista simple anterior mostraba QUIÉNES son los clientes pero no dejaba
// operar sobre ellos: para cada cosa había que abrir otra pantalla. Acá la
// lista y el detalle conviven, así que seleccionar un cliente y actuar sobre
// él es un solo gesto.
//
// Reglas de marca del proyecto, en corto:
//   · Archivo en todo. Monospace SOLO para ids, referencias y direcciones.
//   · El verde es puntual —pills, toggles, barras, pestaña activa—, nunca un
//     fondo grande ni un botón relleno.
//   · Las pills son borde + texto, nunca relleno.
//   · Suspender no va en rojo: el rojo se reserva para lo que ya salió mal,
//     no para una acción que el admin todavía está considerando.
// ─────────────────────────────────────────────────────────────

// ¿El movimiento SUMA al saldo del cliente? La lista vieja solo conocía
// deposit/receive/payin/gasfree_credit, y el cargue de saldo ('load'), que es
// casi todo lo que entra a una empresa, salía con flecha de salida y signo
// menos (6 nov). Se usa la misma regla que el Excel del cliente
// (direccionDe): load, depósitos OTC y pagos recibidos entran, y un ajuste
// entra o sale según su dirección. Se suman los tipos que solo conocía esta
// pantalla.
const entraAlSaldo = (t: any): boolean =>
  direccionDe(t) === 'Entrada' || ['receive', 'payin', 'gasfree_credit'].includes(String(t?.type));

const C = {
  doc: '#070808', chrome: '#0A0C0B', card: '#0C0E0D', elev: '#121413',
  b1: 'rgba(255,255,255,0.07)', b2: 'rgba(255,255,255,0.12)',
  text: '#F4F4F2', sub: '#878E88', dim: 'rgba(244,244,242,0.45)',
  green: '#4ADE80', amber: '#FBBF24', red: '#F87171',
};
const FONT = "Archivo, system-ui, sans-serif";
const MONO = 'ui-monospace, Menlo, monospace';

// Formato es-CO: miles con espacio fino y coma decimal.
const num = (n: number, dec = 2) =>
  (Number(n) || 0).toLocaleString('es-CO', { minimumFractionDigits: dec, maximumFractionDigits: dec }).replace(/\./g, ' ').replace(/,/g, ',');
const money = (n: number, dec = 2) => num(n, dec);

const iniciales = (s: string) =>
  String(s ?? '').trim().split(/\s+/).slice(0, 2).map(x => x[0] ?? '').join('').toUpperCase() || '—';

const fecha = (d?: string | number) => {
  if (!d) return '—';
  try { return new Date(d).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return '—'; }
};
const fechaHora = (d?: string | number) => {
  if (!d) return '—';
  try { return new Date(d).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return '—'; }
};

// ── Piezas ───────────────────────────────────────────────────────────────
const Pill: React.FC<{ tono?: 'ok' | 'neutro' | 'curso' | 'mal'; children: React.ReactNode }> = ({ tono = 'neutro', children }) => {
  const m = {
    ok: { borde: 'rgba(74,222,128,0.3)', color: C.green },
    neutro: { borde: 'rgba(255,255,255,0.14)', color: C.sub },
    curso: { borde: 'rgba(255,255,255,0.14)', color: 'rgba(244,244,242,0.7)' },
    mal: { borde: 'rgba(248,113,113,0.3)', color: C.red },
  }[tono];
  return (
    <span style={{
      border: `1px solid ${m.borde}`, color: m.color, borderRadius: 999,
      padding: '3px 9px', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.6px', whiteSpace: 'nowrap',
    }}>{children}</span>
  );
};

const Toggle: React.FC<{ on: boolean; onClick: () => void; label: string }> = ({ on, onClick, label }) => (
  <button role="switch" aria-checked={on} aria-label={label} onClick={onClick}
    style={{
      width: 36, height: 20, borderRadius: 999, flexShrink: 0, position: 'relative', cursor: 'pointer',
      background: on ? 'rgba(74,222,128,0.25)' : 'rgba(255,255,255,0.1)',
      border: `1px solid ${on ? 'rgba(74,222,128,0.4)' : C.b2}`, transition: 'background 150ms',
    }}>
    <span style={{
      position: 'absolute', top: 2, left: on ? 17 : 2, width: 14, height: 14, borderRadius: '50%',
      background: on ? C.green : C.sub, transition: 'left 150ms',
    }} />
  </button>
);

const Barra: React.FC<{ usado: number; tope: number }> = ({ usado, tope }) => {
  const pct = tope > 0 ? Math.min(100, Math.round((usado / tope) * 100)) : 0;
  return (
    <div style={{ height: 4, borderRadius: 2, background: 'rgba(255,255,255,0.08)', marginTop: 8, overflow: 'hidden' }}>
      <div style={{ height: '100%', width: `${pct}%`, background: C.green, borderRadius: 2 }} />
    </div>
  );
};

const Tarjeta: React.FC<{ children: React.ReactNode; style?: React.CSSProperties }> = ({ children, style }) => (
  <div style={{ background: C.card, border: `1px solid ${C.b1}`, borderRadius: 13, padding: '15px 16px', ...style }}>{children}</div>
);

const Etiqueta: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: 0 }}>{children}</p>
);

// Iconos de trazo, monocromos, 20×20. Sin relleno y sin color propio: heredan
// el del texto, así una misma pieza sirve en cualquier fondo.
const Ico: React.FC<{ d: string; size?: number }> = ({ d, size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const I = {
  buscar: 'M9 15.5a6.5 6.5 0 100-13 6.5 6.5 0 000 13zM17.5 17.5l-4-4',
  refrescar: 'M17 10a7 7 0 11-2-4.9M17 3.5V7h-3.5',
  mas: 'M10 4v12M4 10h12',
  abajo: 'M10 4v12M5.5 10.5L10 15l4.5-4.5',
  arriba: 'M10 16V4M5.5 9.5L10 5l4.5 4.5',
  cambio: 'M4 7h12l-3-3M16 13H4l3 3',
  persona: 'M10 10a3 3 0 100-6 3 3 0 000 6zM4 16.5c0-2.5 2.7-4 6-4s6 1.5 6 4',
  copiar: 'M7 7V4.5h8.5V13H13M4.5 7H13v8.5H4.5z',
  flecha: 'M4 10h11M11 6l4 4-4 4',
  puntos: 'M10 5.5v.01M10 10v.01M10 14.5v.01',
  lapiz: 'M13.5 3.5l3 3L7 16H4v-3z',
};

// ── La vista ─────────────────────────────────────────────────────────────
// ── Cómo se le factura (factura de Lincoin) ──────────────────
// Colombia → una factura por día (día vencido) con todo lo que movió;
// exterior (Perú, Brasil…) → una por movimiento, porque no facturan en
// Colombia. Por defecto lo decide el país del registro; acá se ajusta.
// Separa Contabilidad y el Excel que va para la contadora.
// País de la empresa → modelo de facturación. Igual que modeloPorPais del
// servidor (_shared/modelo-factura.ts): sin país cuenta como Colombia.
type ModeloCli = { modelo: 'colombia' | 'exterior'; pais: string | null; manual: boolean };
const esColombia = (p: unknown) => {
  const s = String(p ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  return !s || ['colombia', 'co', 'col', 'republica de colombia'].includes(s);
};
const PAISES_EXTERIOR = ['Perú', 'Brasil', 'Chile', 'Ecuador', 'México', 'Panamá', 'Argentina', 'Venezuela', 'Bolivia', 'Paraguay', 'Uruguay', 'Estados Unidos', 'España'];

// El modelo del cliente lo lee el panel una vez y lo comparten la cabecera,
// Editar cliente y este control: si cada uno lo leyera por su lado, cambiarlo
// en uno dejaba a los otros mostrando el valor viejo.
const ModeloFactura: React.FC<{ userId: string; m: ModeloCli | null; error: string | null; onCambio: (m: ModeloCli) => void; showToast?: (t: string, ms?: number, tipo?: string) => void }> = ({ userId, m, error, onCambio, showToast }) => {
  const [guardando, setGuardando] = useState(false);
  const valor = !m ? '' : m.manual ? m.modelo : 'auto';
  const cambiar = async (v: string) => {
    if (!m || v === valor) return;
    setGuardando(true);
    const r: any = await pedirAdmin({ action: 'cliente_modelo_factura_set', userId, modelo: v });
    setGuardando(false);
    if (r?.ok) {
      onCambio({ modelo: r.modelo, pais: r.pais ?? null, manual: !!r.manual });
      showToast?.(`Facturación: ${r.nombre}.`);
    } else showToast?.(r?.permisoDenegado ? 'Tu rol no permite cambiar la facturación.' : (r?.error ?? 'No se pudo guardar.'), 7000, 'error');
  };
  const porPais = m ? (m.pais ? m.pais : 'sin país: el país se pone en Editar') : '';
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderTop: `1px solid ${C.b1}` }}>
      <div style={{ minWidth: 0 }}>
        <p style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>Facturación Lincoin</p>
        <p style={{ fontSize: 11.5, color: C.sub, margin: 0 }}>
          {error ? error : !m ? 'Cargando…' : m.modelo === 'colombia' ? 'Una factura por día, al día siguiente' : 'Una factura por movimiento'}
          {m && !m.manual ? ` · según el país (${porPais})` : m?.manual ? ' · ajustado a mano' : ''}
        </p>
      </div>
      <select value={valor} disabled={!m || guardando} onChange={e => cambiar(e.target.value)} aria-label="Facturación Lincoin"
        style={{ height: 34, borderRadius: 9, border: `1px solid ${C.b2}`, background: C.elev, color: C.text, fontSize: 12.5, fontWeight: 600, padding: '0 8px', fontFamily: FONT, maxWidth: 190 }}>
        <option value="auto">Según el país{m && !m.manual ? ` (${m.modelo === 'colombia' ? 'Colombia' : 'exterior'})` : ''}</option>
        <option value="colombia">Colombia · diaria</option>
        <option value="exterior">Exterior · por movimiento</option>
      </select>
    </div>
  );
};

export const AdminClientes: React.FC<{
  showToast?: (t: string, ms?: number, tipo?: string) => void;
  // Herramientas que ya existían en el panel y siguen viviendo allá porque
  // dependen de su propio estado. Se reciben en vez de reimplementarse: una
  // segunda copia de algo que mueve dinero se desincroniza y nadie se entera.
  onSincronizarCripto?: (userId: string, userName: string) => void | Promise<void>;
  onLiberarCorreo?: () => void;
  // Cuentas Brasil es Gowd (PIX): el rol Tesorería solo opera Colombia y
  // Estados Unidos, así que no se le ofrece.
  sinBrasil?: boolean;
}> = ({ showToast, onSincronizarCripto, onLiberarCorreo, sinBrasil }) => {
  const {
    getAllUsers, getTransactionHistory, refreshData,
    verifyUser, toggleUserBlock, updateUserProfile, updateUserRawData, deleteUser,
    buscarUsuarios, asegurarUsuarios, resumenUsuarios,
  } = useDatabase() as any;

  const todos = (getAllUsers() ?? []).filter((u: any) => u.role !== 'admin');
  const movimientos = getTransactionHistory() ?? [];

  const [busqueda, setBusqueda] = useState('');
  const [busquedaViva, setBusquedaViva] = useState('');
  const [chip, setChip] = useState<'todos' | 'empresas' | 'personas' | 'contadores' | 'pendientes'>('todos');
  // Qué es cada cuenta: Empresa (rol business), Contador (rol contador, o con
  // acceso aprobado o pedido a la contabilidad de alguna empresa) u Operador.
  // Desde el 1 nov 2026 no hay registro de personas naturales: las cuentas
  // que no son empresa ni contador son OPERADORES (personas del equipo de una
  // empresa). Internamente el tipo sigue llamándose 'persona' (así lo
  // devuelve la base), pero en pantalla dice Operador.
  const idsContadores = useMemo(() => {
    const set = new Set<string>();
    for (const u of todos as any[]) {
      if (u.role === 'contador') set.add(String(u.id));
      if (u.role !== 'business') continue;
      const raw = u.raw_data ?? u;
      for (const k of ['contadores', 'contadoresSolicitudes']) {
        const l = Array.isArray(raw?.[k]) ? raw[k] : Array.isArray(u?.[k]) ? u[k] : [];
        for (const c of l) if (c?.id) set.add(String(c.id));
      }
    }
    return set;
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [todos.length, todos]);
  // El tipo lo dice el servidor cuando la cuenta vino de una búsqueda (sabe
  // de los contadores de TODAS las empresas); si no, se deduce de lo cargado.
  const tipoDe = (u: any): 'empresa' | 'contador' | 'persona' => u?.tipoCuenta === 'empresa' || u?.tipoCuenta === 'contador' || u?.tipoCuenta === 'persona' ? u.tipoCuenta
    : u?.role === 'business' ? 'empresa' : idsContadores.has(String(u?.id)) ? 'contador' : 'persona';
  const ROT_TIPO = { empresa: 'EMPRESA', contador: 'CONTADOR', persona: 'OPERADOR' } as const;
  const [selId, setSelId] = useState<string | null>(null);
  const [tab, setTab] = useState<'resumen' | 'movimientos' | 'envios' | 'kyc' | 'brasil' | 'limites' | 'auditoria'>('resumen');
  const [brasilAbierto, setBrasilAbierto] = useState(false);
  const [sincronizando, setSincronizando] = useState(false);
  // El resultado de la última sincronización, FIJO en pantalla.
  // Estaba solo en un toast: se esfumaba antes de poder leerlo, y justo en el
  // caso en que hace falta -- cuando el proveedor dice una cosa y nosotros
  // otra -- lo que se necesita es poder mirarlo con calma y copiarlo.
  const [diagSync, setDiagSync] = useState<any>(null);
  // Varias consultas a la vez: antes había UN "consultando" y UN resultado,
  // así que tocar Consultar en otro envío cortaba el primero (3 nov). Ahora
  // cada envío lleva su consulta y su resultado.
  const [sondeando, setSondeando] = useState<string[]>([]);
  const [sondas, setSondas] = useState<any[]>([]);

  // Preguntarle al proveedor por UN movimiento. Solo lee: no cambia estados ni
  // toca saldos. Es la pregunta más simple que se puede hacer, y es la que
  // faltaba -- cada hipótesis sobre por qué un envío seguía "En curso" costaba
  // una vuelta entera de ida y vuelta.
  const sondear = async (txId: string) => {
    const id = String(txId);
    setSondeando(v => v.includes(id) ? v : [...v, id]);
    const r = await pedirMouv({ action: 'sondear_dispersion', txId }).catch((e: any) => ({ ok: false, message: String(e?.message ?? e) }));
    setSondeando(v => v.filter(x => x !== id));
    // El más nuevo arriba; si ya estaba ese envío, se reemplaza.
    setSondas(v => [{ ...r, txId: r?.txId ?? txId }, ...v.filter(x => String(x?.txId) !== id)]);
    if (!r?.ok) showToast?.(r?.message ?? 'No se pudo consultar al proveedor.', 7000);
  };
  const cerrarSonda = (txId: unknown) => setSondas(v => v.filter(x => String(x?.txId) !== String(txId)));
  // Devolver un envío de Finity que Finity rechazó y Lincoin dejó Completado
  // (3 nov). force_return: CAS anti doble reembolso y queda auditado.
  const [reembolsando, setReembolsando] = useState<string | null>(null);
  const reembolsarSonda = async (sonda: any) => {
    if (!sonda?.txId || reembolsando) return;
    const motivo = window.prompt(
      `Devolver al cliente el monto y la comisión de este envío, y marcarlo como rechazado.\n\n` +
      `Hazlo SOLO si en el portal de Finity aparece rechazado (FAILED). Si se pagó, el cliente cobraría dos veces.\n\nMotivo (queda en la auditoría):`,
      `Rechazado por Finity · ref ${sonda.providerRef ?? '—'}`);
    if (!motivo) return;
    setReembolsando(String(sonda.txId));
    const r = await pedirMouv({ action: 'force_return', txId: sonda.txId, reason: motivo }).catch((e: any) => ({ ok: false, message: String(e?.message ?? e) }));
    setReembolsando(null);
    if (r?.ok) {
      showToast?.(r.already ? 'Ya estaba devuelto.' : `Devueltos ${Number(r.refundCop ?? 0).toLocaleString('es-CO')} al cliente.`, 7000);
      cerrarSonda(sonda.txId);
      // La lista de envíos de la ficha se vuelve a leer: antes seguía diciendo
      // "Completado" después de devolver, porque mostraba lo cargado antes.
      histSel.recargar?.();
      refreshData?.();
    }
    else showToast?.(r?.message ?? (r?.error ? `No se pudo: ${r.error}` : 'No se pudo devolver.'), 8000);
  };
  const [menu, setMenu] = useState(false);
  const [confirmar, setConfirmar] = useState<{ titulo: string; cuerpo: string; nombre: string; accion: () => void } | null>(null);
  // Restablecer el 2FA de un cliente que perdió su app: primero un código al
  // correo del titular (él se lo lee a quien lo atiende), después el código
  // 2FA de quien opera. Nunca se ve ni se entrega el secreto.
  const [mfaReset, setMfaReset] = useState<{ paso: 'enviar' | 'codigo'; correo: string; codigo: string; busy: boolean; err: string } | null>(null);
  const [escrito, setEscrito] = useState('');
  const [nota, setNota] = useState('');
  const [editando, setEditando] = useState(false);
  const [edNombre, setEdNombre] = useState('');
  const [edRol, setEdRol] = useState<'personal' | 'business'>('business');
  // País de la empresa en Editar cliente: decide la facturación de Lincoin
  // (Colombia → factura diaria; exterior → por movimiento).
  const [edOrigen, setEdOrigen] = useState<'colombia' | 'exterior'>('colombia');
  const [edPais, setEdPais] = useState('');
  // ¿Tocó el país o el origen? Solo entonces se guarda el país. Antes, con la
  // facturación ajustada a mano, corregir solo el nombre reescribía el país y
  // borraba el ajuste (revisión del 6 nov).
  const [edPaisTocado, setEdPaisTocado] = useState(false);
  // Correo de ACCESO: con lo que el cliente entra y adonde le llegan los
  // códigos. Se cambia por su propia acción del servidor (solo el dueño, con
  // código 2FA), nunca con el resto del perfil.
  const [edCorreo, setEdCorreo] = useState('');
  const [edGuardando, setEdGuardando] = useState(false);
  const [modeloCli, setModeloCli] = useState<ModeloCli | null>(null);
  const [modeloErr, setModeloErr] = useState<string | null>(null);
  const [angosta, setAngosta] = useState(false);
  const [listaAbierta, setListaAbierta] = useState(true);

  // Búsqueda con retardo: filtrar en cada tecla sobre cientos de cuentas
  // traba la escritura, y el usuario ve la lista saltando mientras teclea.
  const tdebounce = useRef<any>(null);
  useEffect(() => {
    clearTimeout(tdebounce.current);
    tdebounce.current = setTimeout(() => setBusquedaViva(busqueda), 250);
    return () => clearTimeout(tdebounce.current);
  }, [busqueda]);

  // Bajo ~1200 px la lista estorba al lado del detalle: pasa a ser una capa
  // que se abre y se cierra.
  useEffect(() => {
    const mirar = () => setAngosta(window.innerWidth < 1200);
    mirar();
    window.addEventListener('resize', mirar);
    return () => window.removeEventListener('resize', mirar);
  }, []);

  // Enlace directo: el id viaja en la dirección, así un caso se puede
  // compartir con alguien del equipo sin explicarle dónde buscarlo.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const id = p.get('cliente');
    if (id) setSelId(id);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, []);
  const elegir = (id: string) => {
    setSelId(id); setTab('resumen'); setMenu(false);
    if (angosta) setListaAbierta(false);
    const p = new URLSearchParams(window.location.search);
    p.set('cliente', id);
    window.history.replaceState({}, '', `${window.location.pathname}?${p.toString()}`);
  };

  const bloqueado = (u: any) => u?.isBlocked === true || u?.raw_data?.isBlocked === true || u?.blacklisted === true;
  const pendiente = (u: any) => u?.kycStatus === 'pending' || u?.kycStatus === 'in_review';
  const verificado = (u: any) => u?.kycStatus === 'verified' || u?.kycStatus === 'approved';

  // ── La lista la arma el servidor, por páginas ─────────────────────────
  // Con decenas de miles de cuentas no se puede tener la base entera en el
  // navegador, ni dibujarla: se busca en el servidor (nombre, correo, razón
  // social, NIT, documento, ID Lincoin o id) y llega de a 50. Cada fila se
  // pinta con la versión más fresca que tenga el panel.
  const POR_PAGINA = 50;
  type Resultado = { ids: string[]; filas: Record<string, any>; total: number; conteos: any; cargando: boolean; error: string | null; pagina: number; sinFuncionBase: boolean };
  const [res, setRes] = useState<Resultado>({ ids: [], filas: {}, total: 0, conteos: null, cargando: true, error: null, pagina: 0, sinFuncionBase: false });
  const pedidoRef = useRef(0);
  const cargarPagina = async (pagina: number, reemplazar: boolean) => {
    if (typeof buscarUsuarios !== 'function') return;
    const n = ++pedidoRef.current;
    setRes(r => ({ ...r, cargando: true, error: null }));
    const r = await buscarUsuarios({ q: busquedaViva.trim(), tipo: chip, pagina, porPagina: POR_PAGINA });
    if (n !== pedidoRef.current) return;   // llegó tarde: ya se pidió otra cosa
    // Servidor sin la búsqueda (versión vieja todavía desplegada): se filtra
    // lo que ya está cargado, como antes, y se dice.
    if (!r?.ok) { setRes(x => ({ ...x, cargando: false, error: `${r?.error ?? 'No se pudo buscar.'} Se muestra solo lo cargado en el panel.`, ids: [], filas: {}, total: 0 })); return; }
    setRes(x => {
      const filas = reemplazar ? {} : { ...x.filas };
      for (const u of r.usuarios) filas[u.id] = u;
      const nuevos = r.usuarios.map((u: any) => u.id);
      const ids = reemplazar ? nuevos : [...x.ids, ...nuevos.filter((id: string) => !x.ids.includes(id))];
      return { ids, filas, total: r.total, conteos: r.conteos ?? (reemplazar ? null : x.conteos), cargando: false, error: null, pagina, sinFuncionBase: !!r.sinFuncionBase };
    });
  };
  useEffect(() => { cargarPagina(0, true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [busquedaViva, chip]);
  const porId = useMemo(() => new Map<string, any>(todos.map((u: any) => [u.id, u])), [todos]);
  const listaLocal = useMemo(() => {
    if (!res.error) return [];
    const q = busquedaViva.trim().toLowerCase();
    return todos.filter((u: any) => {
      if (chip === 'empresas' && tipoDe(u) !== 'empresa') return false;
      if (chip === 'personas' && tipoDe(u) !== 'persona') return false;
      if (chip === 'contadores' && tipoDe(u) !== 'contador') return false;
      if (chip === 'pendientes' && !pendiente(u)) return false;
      if (!q) return true;
      const raw = u.raw_data ?? {};
      return [u.name, u.email, u.id, raw.nit, raw.documentNumber, u.document_number].some(x => String(x ?? '').toLowerCase().includes(q));
    }).slice(0, 300);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [res.error, todos, busquedaViva, chip, idsContadores]);
  const lista = res.error ? listaLocal : res.ids.map(id => porId.get(id) ?? res.filas[id]).filter(Boolean);

  // El seleccionado se lee SIEMPRE de la lista viva: cualquier refresco se
  // refleja al instante en los saldos que se están mirando. Si llegó por
  // enlace y no está cargado, se pide al servidor.
  const sel: any = selId ? porId.get(selId) ?? res.filas[selId] ?? null : null;
  useEffect(() => {
    let vivo = true;
    setModeloCli(null); setModeloErr(null);
    if (!selId) return;
    pedirAdmin({ action: 'cliente_modelo_factura', userId: selId }).then((r: any) => {
      if (!vivo) return;
      if (r?.ok) setModeloCli({ modelo: r.modelo, pais: r.pais ?? null, manual: !!r.manual });
      else setModeloErr(r?.permisoDenegado ? 'Tu rol no ve la facturación.' : (r?.error ?? 'No se pudo leer.'));
    }).catch(() => { if (vivo) setModeloErr('No se pudo leer.'); });
    return () => { vivo = false; };
  }, [selId]);
  useEffect(() => {
    if (selId && !sel && typeof asegurarUsuarios === 'function') asegurarUsuarios([selId]);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [selId, !!sel]);

  const saldo = (u: any, cur: string) => Number(u?.balances?.[cur] ?? 0);
  const totalUsd = (u: any) => {
    const cop = saldo(u, 'COP');
    // Sin tasa viva se usa una de referencia conservadora, y se dice que es
    // aproximado: un total inventado con precisión falsa es peor que uno
    // redondo y honesto.
    const tasa = Number((u?.raw_data ?? {}).usdCopRate ?? 3950);
    return saldo(u, 'USDT') + saldo(u, 'USDC') + (tasa > 0 ? cop / tasa : 0);
  };

  // El cliente abierto trae su historial COMPLETO del servidor (la carga
  // general del panel solo tiene los 200 movimientos más recientes de toda la
  // plataforma); los demás usan lo que ya hay en memoria.
  const histSel = useMovimientosCliente(selId, movimientos);
  const movsDe = (id: string) => (id === selId ? histSel.movimientos : movimientos.filter((t: any) => t.userId === id))
    .slice()
    .sort((a: any, b: any) => new Date(b.createdAt ?? b.created_at ?? b.date ?? 0).getTime() - new Date(a.createdAt ?? a.created_at ?? a.date ?? 0).getTime());

  // PREGUNTARLE AL PROVEEDOR, NO SOLO RELEER LA BASE.
  //
  // Esto antes solo llamaba a refreshData() y decía "Saldos y estado
  // actualizados". No actualizaba ningún estado: volvía a leer lo mismo que ya
  // estaba guardado. Es el botón que uno aprieta cuando Mouv dice Exitoso y
  // Lincoin dice Procesando -- justo el caso en el que no hacía nada.
  //
  // Ahora concilia de verdad contra Mouv, los dos rieles, y DICE QUÉ PASÓ:
  // cuántos movimientos revisó y cuántos cambiaron. Si revisó cero, eso
  // también es información -- significa que ninguno entró en el filtro, y es
  // el dato que hace falta para saber por dónde seguir.
  const sincronizar = async () => {
    setSincronizando(true);
    try {
      // Y las Cuentas 3 y 4 (Coinsenda), que tienen su propia conciliación:
      // además de los envíos en curso, relee los ya pagados por si el banco
      // los devolvió después. Este botón no la llamaba.
      const [breb, ach, c3] = await Promise.all([
        pedirMouv({ action: 'reconcile_breb', userId: sel?.id }),
        pedirMouv({ action: 'reconcile_ach',  userId: sel?.id }),
        pedirMouv({ action: 'reconcile_cuenta3', userId: sel?.id }),
      ]);
      await refreshData?.();

      setDiagSync({ at: new Date().toISOString(), breb, ach, c3 });

      const revisados = Number(breb?.checked ?? 0) + Number(ach?.checked ?? 0) + Number(c3?.checked ?? 0);
      // Solo cuenta lo que CAMBIÓ de verdad (lista cerrada). Antes se excluía
      // 'sin_cambios', un valor que el servidor nunca devuelve, y todo lo
      // demás (sigue en curso, sigue completado, error…) salía como
      // "actualizado": "3 de 3 actualizados" sin que cambiara nada
      // (revisión del 6 nov).
      const CAMBIO = new Set(['refunded', 'completed', 'reversado', 'reversado_con_deuda', 'reversado_nunca_acreditado']);
      const cambios = [...(breb?.results ?? []), ...(ach?.results ?? []), ...(c3?.results ?? [])]
        .filter((r: any) => CAMBIO.has(String(r?.result ?? ''))).length;

      // El mensaje dice lo que de verdad pasó. "Actualizado" cuando no se
      // actualizó nada es cómo este botón escondió el problema durante meses.
      if (!breb?.ok && !ach?.ok && !c3?.ok) {
        showToast?.(breb?.message ?? ach?.message ?? c3?.message ?? 'No se pudo consultar al proveedor.', 7000);
      } else if (revisados === 0) {
        showToast?.('Se consultó al proveedor y no había movimientos en la ventana de conciliación para este cliente.', 8000);
      } else if (cambios === 0) {
        showToast?.(`Se revisaron ${revisados} movimientos contra el proveedor. Ninguno cambió de estado.`, 7000);
      } else {
        showToast?.(`${cambios} de ${revisados} movimientos actualizados desde el proveedor.`, 7000);
      }
    } catch (e: any) {
      showToast?.(`No se pudo sincronizar: ${String(e?.message ?? e)}`, 7000);
    }
    setSincronizando(false);
  };

  const guardarNota = async () => {
    if (!sel || !nota.trim()) return;
    const previas = Array.isArray(sel.raw_data?.notasInternas) ? sel.raw_data.notasInternas : [];
    const nueva = { texto: nota.trim(), autor: 'Admin', at: new Date().toISOString() };
    await updateUserRawData?.(sel.id, { notasInternas: [nueva, ...previas].slice(0, 50) });
    setNota('');
    await refreshData?.();
  };

  // Los cambios de la ficha avisan si el servidor dijo que no: antes el
  // error se perdía y el interruptor volvía solo, sin ningún mensaje
  // (revisión del 6 nov).
  const alternar = async (campo: string, valor: boolean, etiqueta: string) => {
    if (!sel) return;
    try {
      await updateUserProfile?.(sel.id, { [campo]: valor });
    } catch (e: any) {
      showToast?.(`No se pudo cambiar ${etiqueta.toLowerCase()}: ${String(e?.message ?? e)}`, 8000, 'error');
      return;
    }
    await refreshData?.();
    showToast?.(`${etiqueta} ${valor ? 'activado' : 'desactivado'}.`);
  };

  // ── Estilos compartidos ────────────────────────────────────────────────
  const btnSec: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: 6, background: 'transparent',
    border: `1px solid ${C.b2}`, color: C.text, borderRadius: 9, padding: '8px 14px',
    fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: FONT,
  };
  const btnPri: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: 6, background: C.text,
    border: 'none', color: '#0A0A0A', borderRadius: 9, padding: '8px 15px',
    fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: FONT,
  };
  const chipStyle = (activo: boolean): React.CSSProperties => ({
    border: `1px solid ${activo ? 'rgba(74,222,128,0.35)' : C.b2}`,
    background: activo ? 'rgba(74,222,128,0.07)' : 'transparent',
    color: activo ? C.text : C.sub,
    borderRadius: 999, padding: '6px 12px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: FONT, whiteSpace: 'nowrap',
  });

  // Conteos de TODA la base (los manda el servidor); sin ellos, lo cargado.
  const nCuentas = resumenUsuarios?.clientes ?? todos.length;
  const nVerificadas = resumenUsuarios?.verificados ?? todos.filter(verificado).length;
  const nPendientes = resumenUsuarios?.pendientes ?? todos.filter(pendiente).length;
  const conteo = (k: string) => res.conteos && typeof res.conteos[k] === 'number' ? ` · ${Number(res.conteos[k]).toLocaleString('es-CO')}` : '';

  return (
    <div style={{ fontFamily: FONT, color: C.text }}>
      {/* ── Topbar ── */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <div>
          <h2 style={{ fontSize: 19, fontWeight: 800, letterSpacing: '-0.4px', margin: 0 }}>Clientes</h2>
          <p style={{ fontSize: 12, color: C.sub, margin: '3px 0 0' }}>
            {nCuentas.toLocaleString('es-CO')} cuenta{nCuentas === 1 ? '' : 's'} · {nVerificadas.toLocaleString('es-CO')} verificada{nVerificadas === 1 ? '' : 's'} · {nPendientes.toLocaleString('es-CO')} pendiente{nPendientes === 1 ? '' : 's'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {angosta && (
            <button onClick={() => setListaAbierta(v => !v)} style={btnSec}>
              {listaAbierta ? 'Ocultar lista' : 'Ver lista'}
            </button>
          )}
          <button onClick={sincronizar} disabled={sincronizando || !sel} style={{ ...btnSec, opacity: sincronizando || !sel ? 0.6 : 1 }}>
            <span style={{ display: 'inline-flex', animation: sincronizando ? 'spin 1s linear infinite' : 'none' }}><Ico d={I.refrescar} /></span>
            {sincronizando ? 'Sincronizando…' : 'Sincronizar'}
          </button>
          {onLiberarCorreo && (
            <button onClick={onLiberarCorreo} style={btnSec}>Liberar correo</button>
          )}
          {!sinBrasil && <button onClick={() => setBrasilAbierto(true)} style={btnSec}>Cuentas Brasil</button>}
          <button onClick={() => showToast?.('Invitar cliente: próximamente.')} style={btnPri}>
            <Ico d={I.mas} /> Invitar cliente
          </button>
        </div>
      </div>

      <div style={{
        display: 'grid',
        gridTemplateColumns: angosta ? '1fr' : '360px 1fr',
        gap: angosta ? 14 : 0,
        background: C.chrome, border: `1px solid ${C.b1}`, borderRadius: 16, overflow: 'hidden',
      }}>
        {/* ── Lista ── */}
        {(!angosta || listaAbierta) && (
          <div style={{ borderRight: angosta ? 'none' : `1px solid ${C.b1}`, padding: 14, minWidth: 0 }}>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: 12, top: 11, color: C.sub, pointerEvents: 'none' }}><Ico d={I.buscar} size={16} /></span>
              <input value={busqueda} onChange={e => setBusqueda(e.target.value)}
                placeholder="Nombre, correo, NIT o ID de cliente"
                style={{
                  width: '100%', height: 38, background: 'rgba(255,255,255,0.045)', border: `1px solid ${C.b1}`,
                  borderRadius: 10, padding: '0 12px 0 36px', color: C.text, fontSize: 13, outline: 'none', fontFamily: FONT,
                }} />
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 11 }}>
              <button onClick={() => setChip('todos')} style={chipStyle(chip === 'todos')}>Todos{conteo('todos')}</button>
              <button onClick={() => setChip('empresas')} style={chipStyle(chip === 'empresas')}>Empresas{conteo('empresas')}</button>
              <button onClick={() => setChip('personas')} style={chipStyle(chip === 'personas')}>Operadores{conteo('personas')}</button>
              <button onClick={() => setChip('contadores')} style={chipStyle(chip === 'contadores')}>Contadores{conteo('contadores')}</button>
              <button onClick={() => setChip('pendientes')} style={chipStyle(chip === 'pendientes')}>Pendientes{conteo('pendientes')}</button>
            </div>

            {res.error && <p style={{ fontSize: 12, color: '#F87171', margin: '10px 2px 0', lineHeight: 1.45 }}>{res.error}</p>}
            {res.sinFuncionBase && <p style={{ fontSize: 11.5, color: C.sub, margin: '10px 2px 0', lineHeight: 1.45 }}>Búsqueda simple: falta correr la migración 2026_zz12_escala_100k.sql para buscar también por documento, NIT e ID Lincoin.</p>}
            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 2, maxHeight: angosta ? 420 : 'calc(100vh - 260px)', overflowY: 'auto', opacity: res.cargando && lista.length ? 0.55 : 1 }}>
              {lista.length === 0 ? (
                <div style={{ padding: '32px 8px', textAlign: 'center' }}>
                  <p style={{ fontSize: 13, color: C.text, fontWeight: 600, margin: 0 }}>{res.cargando ? 'Buscando…' : 'Sin resultados'}</p>
                  {!res.cargando && <p style={{ fontSize: 12, color: C.sub, margin: '4px 0 0' }}>
                    {!busquedaViva.trim() && chip === 'todos' ? 'Todavía no hay clientes.' : 'Ninguna cuenta coincide con la búsqueda.'}
                  </p>}
                </div>
              ) : lista.map((u: any) => {
                const activo = u.id === selId;
                return (
                  <button key={u.id} onClick={() => elegir(u.id)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 11, width: '100%', textAlign: 'left',
                      background: activo ? 'rgba(255,255,255,0.055)' : 'transparent',
                      border: 'none', borderRadius: 11, padding: '10px 10px', cursor: 'pointer', fontFamily: FONT,
                    }}>
                    <div style={{
                      width: 38, height: 38, borderRadius: 10, flexShrink: 0,
                      background: 'linear-gradient(140deg, #2E3330, #1A1D1B)',
                      display: 'grid', placeItems: 'center', color: C.sub, fontWeight: 800, fontSize: 13,
                    }}>{iniciales(u.name || u.email)}</div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <p style={{ fontSize: 13.5, fontWeight: 700, color: C.text, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}><BanderaPais cliente={u} />{u.name || 'Sin nombre'}</p>
                      <p style={{ fontSize: 11.5, color: C.sub, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: '0.8px', color: tipoDe(u) === 'empresa' ? C.text : C.sub }}>{ROT_TIPO[tipoDe(u)]}</span> · {u.email}
                      </p>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      {bloqueado(u) ? <Pill tono="mal">SUSPENDIDA</Pill>
                        : verificado(u) ? <Pill tono="ok">VERIFICADO</Pill>
                          : <Pill>PENDIENTE</Pill>}
                      <p style={{ fontSize: 11, color: C.sub, margin: '4px 0 0' }}>${money(totalUsd(u))}</p>
                    </div>
                  </button>
                );
              })}
              {lista.length > 0 && (
                <div style={{ padding: '10px 8px 4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 11.5, color: C.sub }}>{lista.length.toLocaleString('es-CO')} de {(res.error ? lista.length : res.total).toLocaleString('es-CO')}</span>
                  {!res.error && res.ids.length < res.total && (
                    <button onClick={() => cargarPagina(res.pagina + 1, false)} disabled={res.cargando} style={{ ...btnSec, padding: '6px 12px', fontSize: 12, opacity: res.cargando ? 0.6 : 1 }}>
                      {res.cargando ? 'Cargando…' : `Ver ${Math.min(POR_PAGINA, res.total - res.ids.length)} más`}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Detalle ── */}
        <div style={{ padding: angosta ? 14 : 20, minWidth: 0 }}>
          {!sel ? (
            <div style={{ display: 'grid', placeItems: 'center', minHeight: 320, textAlign: 'center' }}>
              <div>
                <div style={{ width: 44, height: 44, borderRadius: 12, background: C.elev, border: `1px solid ${C.b1}`, display: 'grid', placeItems: 'center', color: C.sub, margin: '0 auto 12px' }}>
                  <Ico d={I.persona} size={20} />
                </div>
                <p style={{ fontSize: 14, fontWeight: 700, color: C.text, margin: 0 }}>Selecciona un cliente</p>
                <p style={{ fontSize: 12.5, color: C.sub, margin: '4px 0 0' }}>Su detalle, saldos y controles aparecen acá.</p>
              </div>
            </div>
          ) : (
            <>
              {/* Cabecera */}
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: 13, minWidth: 0 }}>
                  <div style={{
                    width: 52, height: 52, borderRadius: 13, flexShrink: 0,
                    background: 'linear-gradient(140deg, #2E3330, #1A1D1B)',
                    display: 'grid', placeItems: 'center', color: C.sub, fontWeight: 800, fontSize: 17,
                  }}>{iniciales(sel.name || sel.email)}</div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <h3 style={{ fontSize: 21, fontWeight: 800, letterSpacing: '-0.5px', margin: 0 }}>{sel.name || 'Sin nombre'}</h3>
                      {bloqueado(sel) ? <Pill tono="mal">SUSPENDIDA</Pill>
                        : verificado(sel) ? <Pill tono="ok">KYC VERIFICADO</Pill>
                          : <Pill>KYC PENDIENTE</Pill>}
                      <Pill>{ROT_TIPO[tipoDe(sel)]}</Pill>
                      {modeloCli && (
                        <span title={modeloCli.modelo === 'exterior' ? 'Empresa del exterior: Lincoin le factura cada movimiento' : 'Empresa de Colombia: una factura por día, al día siguiente'}>
                          <Pill tono={modeloCli.modelo === 'exterior' ? 'curso' : 'neutro'}>
                            {modeloCli.modelo === 'exterior'
                              ? `${modeloCli.pais && banderaExterior(modeloCli.pais) ? `${banderaExterior(modeloCli.pais)} ` : ''}EXTERIOR${modeloCli.pais && !esColombia(modeloCli.pais) ? ` · ${modeloCli.pais.toUpperCase()}` : ''}`
                              : modeloCli.pais ? 'COLOMBIA' : 'COLOMBIA · SIN PAÍS'}
                          </Pill>
                        </span>
                      )}
                    </div>
                    <p style={{ fontSize: 12.5, color: C.sub, margin: '4px 0 0' }}>
                      {sel.email} · Cliente desde {fecha(sel.createdAt ?? sel.created_at)} · Último acceso {fechaHora(sel.lastLogin ?? sel.raw_data?.lastLoginAt)}
                    </p>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, position: 'relative', flexWrap: 'wrap' }}>
                  <button onClick={() => {
                    setEdNombre(sel.name ?? ''); setEdRol(sel.role === 'business' ? 'business' : 'personal');
                    setEdCorreo(String(sel.email ?? ''));
                    // El selector arranca con el PAÍS real de la empresa; el
                    // modelo de facturación solo se usa si no hay país (una
                    // empresa colombiana facturada a mano como exterior no
                    // tiene que inventar un país extranjero para guardar).
                    const p = modeloCli?.pais ?? sel.companyCountry ?? null;
                    const ext = p ? !esColombia(p) : modeloCli?.modelo === 'exterior';
                    setEdOrigen(ext ? 'exterior' : 'colombia');
                    setEdPais(ext && p && !esColombia(p) ? String(p) : '');
                    setEdPaisTocado(false);
                    setEditando(true);
                  }} style={btnSec}><Ico d={I.lapiz} /> Editar</button>
                  <button onClick={sincronizar} disabled={sincronizando} style={{ ...btnSec, opacity: sincronizando ? 0.6 : 1 }}><Ico d={I.refrescar} /> Sincronizar</button>
                  <button onClick={() => setMenu(v => !v)} style={{ ...btnSec, padding: '8px 10px' }}><Ico d={I.puntos} /></button>
                  {menu && (
                    <div style={{ position: 'absolute', right: 0, top: '110%', zIndex: 30, background: C.elev, border: `1px solid ${C.b2}`, borderRadius: 10, overflow: 'hidden', minWidth: 210, boxShadow: '0 12px 30px rgba(0,0,0,0.5)' }}>
                      {[
                        { l: 'Ver como cliente', f: () => showToast?.('Vista como cliente: próximamente.') },
                        { l: 'Exportar datos', f: () => { navigator.clipboard?.writeText(JSON.stringify(sel, null, 2)); showToast?.('Datos del cliente copiados.'); } },
                        ...(onSincronizarCripto ? [{ l: 'Sincronizar depósitos cripto', f: () => onSincronizarCripto(sel.id, sel.name) }] : []),
                        { l: 'Restablecer 2FA…', f: () => setMfaReset({ paso: 'enviar', correo: '', codigo: '', busy: false, err: '' }) },
                        {
                          // La lista negra NO es un bloqueo más fuerte con otro
                          // nombre: el servidor rechaza toda operación de dinero
                          // y la cuenta desaparece de Cargues, GasFree y
                          // pendientes. Por eso va con el mismo peso que
                          // eliminar, y pide escribir el nombre.
                          l: sel.blacklisted ? 'Sacar de lista negra' : 'Enviar a lista negra…',
                          f: () => {
                            setEscrito('');
                            const entra = !sel.blacklisted;
                            setConfirmar({
                              titulo: entra ? 'Enviar a lista negra' : 'Sacar de la lista negra',
                              nombre: sel.name || sel.email,
                              cuerpo: entra
                                ? 'El servidor rechazará TODAS sus operaciones de dinero y la cuenta desaparecerá de Cargues, GasFree y pendientes. Es más que una suspensión.'
                                : 'La cuenta vuelve a las listas operativas. Seguirá suspendida si lo estaba.',
                              accion: async () => {
                                try {
                                  await updateUserProfile?.(sel.id, {
                                    blacklisted: entra,
                                    isBlocked: entra ? true : sel.isBlocked,
                                    blockReason: entra ? 'Lista negra — actividad maliciosa' : sel.blockReason,
                                    blacklistedAt: entra ? new Date().toISOString() : null,
                                  });
                                } catch (e: any) {
                                  showToast?.(`No se pudo cambiar la lista negra: ${String(e?.message ?? e)}`, 8000, 'error');
                                  return;
                                }
                                await refreshData?.();
                                showToast?.(entra ? 'Cuenta enviada a lista negra.' : 'Cuenta retirada de la lista negra.');
                              },
                            });
                          },
                        },
                      ].map(x => (
                        <button key={x.l} onClick={() => { setMenu(false); x.f(); }}
                          style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', fontSize: 12.5, color: C.text, background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: FONT }}>{x.l}</button>
                      ))}
                      <button onClick={() => {
                        setMenu(false); setEscrito('');
                        setConfirmar({
                          titulo: 'Eliminar la cuenta', nombre: sel.name || sel.email,
                          // Dice la verdad: delete_user borra también los movimientos
                          // de la cuenta. Una cuenta con saldo no se deja borrar.
                          cuerpo: 'Se borran la cuenta, su acceso y sus movimientos. Si tiene saldo no se puede eliminar: primero hay que devolverlo o moverlo. Esto no se puede deshacer.',
                          accion: async () => { const r = await deleteUser?.(sel.id); if (r?.error) { showToast?.(r.error); return; } setSelId(null); await refreshData?.(); showToast?.('Cuenta eliminada.'); },
                        });
                      }}
                        style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', fontSize: 12.5, color: C.red, background: 'transparent', border: 'none', borderTop: `1px solid ${C.b1}`, cursor: 'pointer', fontFamily: FONT }}>
                        Eliminar cuenta…
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Un KYC pendiente es lo primero que hay que resolver: va como
                  aviso arriba, no escondido en una pestaña. */}
              {pendiente(sel) && !bloqueado(sel) && (
                <div style={{ marginTop: 14, background: C.elev, border: '1px solid rgba(251,191,36,0.28)', borderRadius: 12, padding: '12px 15px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <p style={{ fontSize: 12.5, color: C.amber, margin: 0, lineHeight: 1.5 }}>
                    Esta cuenta está pendiente de verificación. Hasta aprobarla, sus operaciones quedan limitadas.
                  </p>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={async () => { const err = await verifyUser?.(sel.id, 'verified'); if (err) { showToast?.(`❌ ${err}`); return; } await refreshData?.(); showToast?.('Cliente verificado.'); }} style={btnPri}>Aprobar KYC</button>
                    <button
                      onClick={() => showToast?.('Todavía no está conectado: el reenvío de verificación hay que hacerlo desde soporte.', 7000)}
                      title="Aún no conectado"
                      style={{ ...btnSec, opacity: 0.55 }}>Reenviar verificación · pronto</button>
                  </div>
                </div>
              )}

              {/* Pestañas */}
              <div style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${C.b1}`, marginTop: 18, overflowX: 'auto' }}>
                {([
                  ['resumen', 'Resumen'], ['movimientos', 'Movimientos'], ['envios', 'Envíos y pagos'], ['kyc', 'KYC y documentos'],
                  ['brasil', 'Cuenta Brasil'], ['limites', 'Límites y comisiones'], ['auditoria', 'Auditoría'],
                ] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setTab(k)}
                    style={{
                      background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: FONT,
                      padding: '9px 12px', fontSize: 13, fontWeight: tab === k ? 700 : 500,
                      color: tab === k ? C.text : C.sub, whiteSpace: 'nowrap',
                      borderBottom: `2px solid ${tab === k ? C.green : 'transparent'}`, marginBottom: -1,
                    }}>{l}</button>
                ))}
              </div>

              {tab === 'resumen' && <Resumen sel={sel} movs={movsDe(sel.id)} saldo={saldo} totalUsd={totalUsd}
                alternar={alternar} bloqueado={bloqueado} setConfirmar={setConfirmar} setEscrito={setEscrito}
                toggleUserBlock={toggleUserBlock} refreshData={refreshData} showToast={showToast}
                nota={nota} setNota={setNota} guardarNota={guardarNota} setTab={setTab} angosta={angosta}
                modeloCli={modeloCli} modeloErr={modeloErr} setModeloCli={setModeloCli} />}

              {tab === 'movimientos' && <>
                {diagSync && <DiagnosticoSync d={diagSync} onCerrar={() => setDiagSync(null)} />}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                  <span style={{ fontSize: 12, color: histSel.error && !histSel.completo ? C.red : C.sub, fontFamily: FONT }}>
                    {histSel.cargando ? 'Trayendo el historial completo…'
                      // Si el historial completo no llegó, se DICE: lo que se ve
                      // es solo la ventana reciente del panel, no todo.
                      : histSel.error && !histSel.completo
                        ? `${movsDe(sel.id).length} movimientos · SOLO LOS RECIENTES (${histSel.error}) `
                        : `${movsDe(sel.id).length} movimientos${histSel.completo ? ' · historial completo' : histSel.truncado ? ' · solo los 10.000 más recientes' : ''}`}
                    {!histSel.cargando && histSel.error && !histSel.completo && (
                      <button onClick={() => histSel.recargar?.()} style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: C.text, background: 'transparent', border: 'none', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>Reintentar</button>
                    )}
                  </span>
                  <button onClick={() => {
                      // Un Excel parcial que parece completo es peor que ninguno.
                      if (!histSel.completo && !window.confirm('El historial completo no se pudo cargar: el Excel tendría SOLO los movimientos recientes. ¿Descargarlo igual?')) return;
                      descargarMovimientosCliente(String(sel.name ?? sel.company_name ?? sel.email ?? 'cliente'), movsDe(sel.id));
                    }}
                    disabled={histSel.cargando || movsDe(sel.id).length === 0}
                    className="lincoin-btn-white"
                    style={{ fontFamily: FONT, fontWeight: 700, fontSize: 12.5, padding: '8px 14px', borderRadius: 9, border: 'none', cursor: histSel.cargando ? 'wait' : 'pointer', opacity: histSel.cargando || movsDe(sel.id).length === 0 ? 0.5 : 1 }}>
                    {histSel.cargando ? 'Cargando historial…' : 'Descargar Excel'}
                  </button>
                </div>
                <Movimientos movs={movsDe(sel.id)} onSondear={sondear} sondeando={sondeando} emisor={emisorDe(sel)} />
              </>}
              {tab === 'envios' && <EnviosPagos sel={sel} movs={movsDe(sel.id)} cargando={histSel.cargando} completo={histSel.completo} truncado={histSel.truncado} onSondear={sondear} sondeando={sondeando} />}
              {/* El resultado de "Consultar" va en una ventana encima: antes solo se
                  dibujaba en la pestaña Movimientos, así que en Envíos y pagos el
                  botón consultaba y no se veía nada (3 nov). Y con la lista larga
                  quedaba arriba, fuera de la vista. */}
              {sondas.length > 0 && (
                <div className="fixed inset-0 z-[90] flex items-center justify-center" style={{ padding: 16, background: 'rgba(0,0,0,0.62)' }} onClick={() => !reembolsando && setSondas([])}>
                  <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Consultas al proveedor"
                    style={{ width: 600, maxWidth: '100%', maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto' }}>
                    {sondeando.length > 0 && (
                      <p style={{ margin: '0 0 10px', fontSize: 12, color: C.sub, fontFamily: FONT }}>Consultando {sondeando.length} {sondeando.length === 1 ? 'envío' : 'envíos'} más…</p>
                    )}
                    {sondas.map(r => (
                      <ResultadoSonda key={String(r?.txId)} r={r} onCerrar={() => cerrarSonda(r?.txId)}
                        onReembolsar={() => reembolsarSonda(r)} reembolsando={reembolsando === String(r?.txId)} />
                    ))}
                  </div>
                </div>
              )}
              {tab === 'kyc' && <Kyc sel={sel} verifyUser={verifyUser} refreshData={refreshData} showToast={showToast} verificado={verificado} />}
              {tab === 'brasil' && <CuentaBrasilCliente sel={sel} showToast={showToast} />}
              {tab === 'limites' && <Limites sel={sel} movs={movsDe(sel.id)} updateUserRawData={updateUserRawData} refreshData={refreshData} showToast={showToast} />}
              {tab === 'auditoria' && <Auditoria sel={sel} movs={movsDe(sel.id)} />}
            </>
          )}
        </div>
      </div>

      {brasilAbierto && (
        <SolicitudesBrasil onCerrar={() => setBrasilAbierto(false)}
          onAbrir={(id) => { setBrasilAbierto(false); elegir(id); setTab('brasil'); }} />
      )}

      {/* Doble confirmación escribiendo el nombre. Un "¿seguro?" se acepta sin
          leer; escribir el nombre obliga a mirar sobre quién se está actuando. */}
      {confirmar && (
        <div className="fixed inset-0 z-[60] p-4" style={{ background: 'rgba(4,5,4,0.78)', display: 'grid', placeItems: 'center' }}
          onClick={() => setConfirmar(null)}>
          <div onClick={e => e.stopPropagation()} role="alertdialog" aria-modal="true"
            style={{ maxWidth: 420, width: '100%', background: C.card, border: `1px solid ${C.b2}`, borderRadius: 18, overflow: 'hidden', fontFamily: FONT }}>
            <div style={{ padding: '22px 24px 18px' }}>
              <p style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-0.3px', color: C.text, margin: 0 }}>{confirmar.titulo}</p>
              <p style={{ fontSize: 12.5, color: C.sub, margin: '8px 0 0', lineHeight: 1.6 }}>{confirmar.cuerpo}</p>
              <p style={{ fontSize: 12, color: C.sub, margin: '14px 0 6px' }}>
                Escribe <b style={{ color: C.text }}>{confirmar.nombre}</b> para confirmar.
              </p>
              <input value={escrito} onChange={e => setEscrito(e.target.value)} autoFocus
                style={{ width: '100%', height: 42, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 10, padding: '0 13px', color: C.text, fontSize: 13.5, outline: 'none', fontFamily: FONT }} />
            </div>
            <div style={{ display: 'flex', gap: 9, padding: '0 24px 22px' }}>
              <button onClick={() => setConfirmar(null)} style={{ ...btnSec, flex: 1, height: 44, justifyContent: 'center' }}>Cancelar</button>
              <button
                disabled={escrito.trim() !== confirmar.nombre.trim()}
                onClick={() => { const f = confirmar.accion; setConfirmar(null); setEscrito(''); f(); }}
                style={{
                  flex: 1, height: 44, borderRadius: 9, fontFamily: FONT, fontSize: 13, fontWeight: 700,
                  background: 'transparent', border: `1px solid ${escrito.trim() === confirmar.nombre.trim() ? 'rgba(248,113,113,0.4)' : C.b1}`,
                  color: escrito.trim() === confirmar.nombre.trim() ? C.red : C.dim,
                  cursor: escrito.trim() === confirmar.nombre.trim() ? 'pointer' : 'not-allowed',
                }}>Confirmar</button>
            </div>
          </div>
        </div>
      )}

      {mfaReset && sel && (
        <div className="fixed inset-0 z-[60] p-4" style={{ background: 'rgba(4,5,4,0.78)', display: 'grid', placeItems: 'center' }}
          onClick={() => { if (!mfaReset.busy) setMfaReset(null); }}>
          <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true"
            style={{ maxWidth: 440, width: '100%', background: C.card, border: `1px solid ${C.b2}`, borderRadius: 18, padding: '22px 24px', fontFamily: FONT }}>
            <p style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-0.3px', margin: 0 }}>Restablecer 2FA</p>
            <p style={{ fontSize: 12.5, color: C.sub, margin: '8px 0 0', lineHeight: 1.55 }}>
              {mfaReset.paso === 'enviar'
                ? <>Para {sel.name || sel.email}. Le llega un código al <b style={{ color: C.text }}>correo de la cuenta</b> y el titular te lo lee. Así se comprueba que quien lo pide controla ese correo. Nunca pidas ni envíes el código de la app.</>
                : <>Enviamos el código a <b style={{ color: C.text }}>{mfaReset.correo || 'el correo de la cuenta'}</b>. Pídeselo al titular (vence en 10 minutos). Después te pedimos tu propio código 2FA.</>}
            </p>
            {mfaReset.paso === 'codigo' && (
              <input value={mfaReset.codigo} autoFocus inputMode="numeric" maxLength={6} placeholder="Código del titular"
                onChange={e => setMfaReset(m => m && { ...m, codigo: e.target.value.replace(/\D/g, '').slice(0, 6), err: '' })}
                style={{ width: '100%', height: 44, marginTop: 14, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 10, padding: '0 13px', color: C.text, fontSize: 18, letterSpacing: 6, textAlign: 'center', outline: 'none', fontFamily: FONT }} />
            )}
            {mfaReset.err && <p style={{ fontSize: 12, color: C.red, margin: '10px 0 0', lineHeight: 1.5 }}>{mfaReset.err}</p>}
            <p style={{ fontSize: 11, color: C.dim, margin: '12px 0 0', lineHeight: 1.5 }}>
              Al restablecerlo, el cliente entra con su contraseña y el código del correo, y le avisamos por correo. Para volver a enviar dinero tiene que activar el 2FA de nuevo.
            </p>
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button disabled={mfaReset.busy} onClick={() => setMfaReset(null)}
                style={{ flex: 1, height: 44, borderRadius: 9, fontFamily: FONT, fontSize: 13, fontWeight: 700, background: 'transparent', border: `1px solid ${C.b2}`, color: C.sub, cursor: 'pointer' }}>Cancelar</button>
              {mfaReset.paso === 'codigo' && (
                <button disabled={mfaReset.busy}
                  onClick={async () => {
                    setMfaReset(m => m && { ...m, busy: true, err: '' });
                    const r: any = await pedirAdmin({ action: 'cliente_mfa_codigo_titular', userId: sel.id });
                    setMfaReset(m => m && { ...m, busy: false, err: r?.ok ? (r.esperar ? `Ya se envió uno hace poco: espera ${r.esperar} s.` : '') : (r?.error ?? 'No se pudo reenviar.') });
                  }}
                  style={{ height: 44, padding: '0 12px', borderRadius: 9, fontFamily: FONT, fontSize: 12.5, fontWeight: 700, background: 'transparent', border: `1px solid ${C.b2}`, color: C.sub, cursor: 'pointer' }}>Reenviar</button>
              )}
              <button
                disabled={mfaReset.busy || (mfaReset.paso === 'codigo' && mfaReset.codigo.length !== 6)}
                onClick={async () => {
                  const uid = sel.id;
                  setMfaReset(m => m && { ...m, busy: true, err: '' });
                  if (mfaReset.paso === 'enviar') {
                    const r: any = await pedirAdmin({ action: 'cliente_mfa_codigo_titular', userId: uid });
                    if (!r?.ok) { setMfaReset(m => m && { ...m, busy: false, err: r?.permisoDenegado ? 'Solo Cumplimiento o el dueño pueden restablecer el 2FA de un cliente.' : (r?.error ?? 'No se pudo enviar el código.') }); return; }
                    setMfaReset(m => m && { ...m, busy: false, paso: 'codigo', correo: r.correo ?? '' });
                    return;
                  }
                  const r: any = await pedirAdmin({ action: 'cliente_mfa_restablecer', userId: uid, codigoTitular: mfaReset.codigo });
                  if (!r?.ok) { setMfaReset(m => m && { ...m, busy: false, err: r?.error ?? 'No se pudo restablecer.' }); return; }
                  setMfaReset(null);
                  await refreshData?.();
                  showToast?.('2FA restablecido. El cliente ya puede entrar con su contraseña y el código del correo.', 8000);
                }}
                style={{ flex: 1, height: 44, borderRadius: 9, fontFamily: FONT, fontSize: 13, fontWeight: 700, background: 'transparent', border: '1px solid rgba(248,113,113,0.4)', color: C.red, cursor: mfaReset.busy ? 'default' : 'pointer', opacity: mfaReset.busy || (mfaReset.paso === 'codigo' && mfaReset.codigo.length !== 6) ? 0.5 : 1 }}>
                {mfaReset.busy ? 'Un momento…' : mfaReset.paso === 'enviar' ? 'Enviar código al titular' : 'Restablecer'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Editar los datos de la cuenta. El rol no es cosmético: decide qué
          producto ve el cliente, así que va con su propia advertencia. */}
      {editando && sel && (
        <div className="fixed inset-0 z-[60] p-4" style={{ background: 'rgba(4,5,4,0.78)', display: 'grid', placeItems: 'center' }}
          onClick={() => setEditando(false)}>
          <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true"
            style={{ maxWidth: 420, width: '100%', maxHeight: '92vh', overflowY: 'auto', background: C.card, border: `1px solid ${C.b2}`, borderRadius: 18, padding: '22px 24px', fontFamily: FONT }}>
            <p style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-0.3px', margin: 0 }}>Editar cliente</p>
            <div style={{ marginTop: 16 }}>
              <Etiqueta>NOMBRE O RAZÓN SOCIAL</Etiqueta>
              <input value={edNombre} onChange={e => setEdNombre(e.target.value)}
                style={{ width: '100%', height: 42, marginTop: 6, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 10, padding: '0 13px', color: C.text, fontSize: 13.5, outline: 'none', fontFamily: FONT }} />
            </div>
            <div style={{ marginTop: 14 }}>
              <Etiqueta>CORREO DE ACCESO</Etiqueta>
              <input value={edCorreo} onChange={e => setEdCorreo(e.target.value)} type="email" autoComplete="off" spellCheck={false}
                style={{ width: '100%', height: 42, marginTop: 6, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 10, padding: '0 13px', color: C.text, fontSize: 13.5, outline: 'none', fontFamily: FONT }} />
              <p style={{ fontSize: 11, color: edCorreo.trim().toLowerCase() !== String(sel.email ?? '').trim().toLowerCase() ? C.amber : C.dim, margin: '7px 0 0', lineHeight: 1.5 }}>
                {edCorreo.trim().toLowerCase() !== String(sel.email ?? '').trim().toLowerCase()
                  ? 'El cliente entrará con este correo y ahí le llegarán los códigos; el anterior deja de servir y recibe un aviso. Pide tu código 2FA.'
                  : 'Con este correo entra el cliente. Si ya es de otra cuenta, elimina esa primero.'}
              </p>
            </div>
            <div style={{ marginTop: 14 }}>
              <Etiqueta>TIPO DE CUENTA</Etiqueta>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                {(['business', 'personal'] as const).map(rr => (
                  <button key={rr} onClick={() => setEdRol(rr)}
                    style={{
                      flex: 1, height: 40, borderRadius: 9, fontFamily: FONT, fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
                      background: edRol === rr ? 'rgba(74,222,128,0.07)' : 'transparent',
                      border: `1px solid ${edRol === rr ? 'rgba(74,222,128,0.35)' : C.b2}`,
                      color: edRol === rr ? C.text : C.sub,
                    }}>{rr === 'business' ? 'Empresa' : 'Operador'}</button>
                ))}
              </div>
              <p style={{ fontSize: 11, color: C.dim, margin: '7px 0 0', lineHeight: 1.5 }}>
                El tipo decide qué producto ve el cliente al entrar. Cambiarlo a la ligera lo deja en una app que no le corresponde.
              </p>
            </div>
            <div style={{ marginTop: 14 }}>
              <Etiqueta>PAÍS DE LA EMPRESA</Etiqueta>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                {(['colombia', 'exterior'] as const).map(o => (
                  <button key={o} onClick={() => { setEdOrigen(o); setEdPaisTocado(true); }} disabled={!modeloCli}
                    style={{
                      flex: 1, height: 40, borderRadius: 9, fontFamily: FONT, fontSize: 12.5, fontWeight: 700, cursor: modeloCli ? 'pointer' : 'not-allowed',
                      background: edOrigen === o ? 'rgba(74,222,128,0.07)' : 'transparent',
                      border: `1px solid ${edOrigen === o ? 'rgba(74,222,128,0.35)' : C.b2}`,
                      color: edOrigen === o ? C.text : C.sub, opacity: modeloCli ? 1 : 0.5,
                    }}>{o === 'colombia' ? 'Colombia' : 'Exterior'}</button>
                ))}
              </div>
              {edOrigen === 'exterior' && (
                <>
                  <select value={PAISES_EXTERIOR.includes(edPais) ? edPais : edPais ? '__otro' : ''} disabled={!modeloCli}
                    onChange={e => { setEdPais(e.target.value === '__otro' ? ' ' : e.target.value); setEdPaisTocado(true); }} aria-label="País de la empresa"
                    style={{ width: '100%', height: 40, marginTop: 8, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 10, padding: '0 10px', color: edPais ? C.text : C.sub, fontSize: 13, fontFamily: FONT }}>
                    <option value="">Elige el país…</option>
                    {/* El valor guardado sigue siendo el nombre ("Brasil"): la
                        bandera es solo para elegirlo más rápido. */}
                    {PAISES_EXTERIOR.map(p => <option key={p} value={p}>{banderaExterior(p) ? `${banderaExterior(p)}  ${p}` : p}</option>)}
                    <option value="__otro">Otro país…</option>
                  </select>
                  {edPais && !PAISES_EXTERIOR.includes(edPais) && (
                    <input value={edPais.trimStart()} onChange={e => { setEdPais(e.target.value || ' '); setEdPaisTocado(true); }} placeholder="Escribe el país" autoFocus
                      style={{ width: '100%', height: 40, marginTop: 8, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 10, padding: '0 13px', color: C.text, fontSize: 13, outline: 'none', fontFamily: FONT }} />
                  )}
                </>
              )}
              <p style={{ fontSize: 11, color: modeloErr ? C.red : C.dim, margin: '7px 0 0', lineHeight: 1.5 }}>
                {modeloErr ? `No se puede cambiar el país: ${modeloErr}`
                  : !modeloCli ? 'Cargando…'
                    : edOrigen === 'exterior'
                      ? 'Empresa del exterior: Lincoin le factura cada movimiento (no factura en Colombia).'
                      : 'Empresa de Colombia: Lincoin le factura una vez al día, al día siguiente, con todo lo que movió.'}
                {modeloCli?.manual ? ' Al guardar el país se quita el ajuste a mano de Controles de cuenta.' : ''}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 9, marginTop: 20 }}>
              <button onClick={() => setEditando(false)} style={{ ...btnSec, flex: 1, height: 44, justifyContent: 'center' }}>Cancelar</button>
              <button
                disabled={!edNombre.trim() || edGuardando}
                onClick={async () => {
                  // El país va por su propia acción del servidor (con 2FA y
                  // auditoría): decide cómo se le factura. Solo si cambió.
                  const paisNuevo = edOrigen === 'colombia' ? 'Colombia' : edPais.trim();
                  if (edPaisTocado && edOrigen === 'exterior' && (!paisNuevo || esColombia(paisNuevo))) { showToast?.('Elige el país de la empresa del exterior.', 6000, 'error'); return; }
                  const paisAntes = modeloCli?.pais ?? null;
                  // Solo si TOCÓ el país: el ajuste manual de la facturación
                  // ya no se pierde por corregir el nombre.
                  const cambioPais = !!modeloCli && edPaisTocado && (
                    modeloCli.manual
                    || (edOrigen === 'colombia' ? !(paisAntes && esColombia(paisAntes)) : paisNuevo.toLowerCase() !== String(paisAntes ?? '').trim().toLowerCase())
                  );
                  const correoNuevo = edCorreo.trim().toLowerCase();
                  const cambioCorreo = !!correoNuevo && correoNuevo !== String(sel.email ?? '').trim().toLowerCase();
                  if (cambioCorreo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correoNuevo)) { showToast?.('Escribe un correo válido.', 6000, 'error'); return; }
                  setEdGuardando(true);
                  try {
                    if (cambioCorreo) {
                      const rc: any = await pedirAdmin({ action: 'cliente_cambiar_correo', userId: sel.id, email: correoNuevo });
                      if (!rc?.ok) { showToast?.(rc?.permisoDenegado ? 'Solo el dueño puede cambiar el correo de acceso de un cliente.' : (rc?.error ?? 'No se pudo cambiar el correo.'), 8000, 'error'); return; }
                      // El correo cambió, pero el Google del correo anterior quedó atado (p. ej. falta la migración zz29).
                      if (rc?.aviso) showToast?.(String(rc.aviso), 12000, 'error');
                    }
                    if (cambioPais) {
                      const r: any = await pedirAdmin({ action: 'cliente_modelo_factura_set', userId: sel.id, modelo: 'auto', pais: paisNuevo });
                      if (!r?.ok) { showToast?.(r?.permisoDenegado ? 'Tu rol no permite cambiar el país de la empresa.' : (r?.error ?? 'No se pudo guardar el país.'), 7000, 'error'); return; }
                      setModeloCli({ modelo: r.modelo, pais: r.pais ?? null, manual: !!r.manual });
                    }
                    // updateUserProfile LANZA si el servidor dice que no (rol sin
                    // permiso, red caída). Sin atraparlo la ventana se cerraba,
                    // el cambio se revertía solo y no salía ningún mensaje.
                    try {
                      await updateUserProfile?.(sel.id, { name: edNombre.trim(), role: edRol, ...(cambioPais ? { companyCountry: paisNuevo } : {}), ...(cambioCorreo ? { email: correoNuevo } : {}) });
                    } catch (e: any) {
                      showToast?.(`No se guardaron los cambios: ${String(e?.message ?? e)}`, 8000, 'error');
                      return;
                    }
                    setEditando(false);
                    await refreshData?.();
                    showToast?.([
                      'Cliente actualizado',
                      cambioCorreo ? `ahora entra con ${correoNuevo}` : '',
                      cambioPais ? (edOrigen === 'exterior' ? `exterior (${paisNuevo}): factura por movimiento` : 'Colombia: factura diaria') : '',
                    ].filter(Boolean).join(' · ') + '.');
                  } finally { setEdGuardando(false); }
                }}
                style={{ ...btnPri, flex: 1, height: 44, justifyContent: 'center', opacity: edNombre.trim() && !edGuardando ? 1 : 0.5 }}>
                {edGuardando ? 'Guardando…' : 'Guardar cambios'}
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
};

// ── Tab: Resumen ─────────────────────────────────────────────────────────
const Resumen: React.FC<any> = ({ sel, movs, saldo, totalUsd, alternar, bloqueado, setConfirmar, setEscrito, toggleUserBlock, refreshData, showToast, nota, setNota, guardarNota, setTab, angosta, modeloCli, modeloErr, setModeloCli }) => {
  const raw = sel.raw_data ?? {};
  const notas: any[] = Array.isArray(raw.notasInternas) ? raw.notasInternas : [];
  const btnSec: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, background: 'transparent',
    border: `1px solid ${C.b2}`, color: C.text, borderRadius: 9, padding: '10px 14px',
    fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: FONT, width: '100%',
  };

  const billeteras = [
    { t: 'USDT', sub: 'TRC-20', v: saldo(sel, 'USDT'), insignia: <span style={{ width: 24, height: 24, borderRadius: '50%', background: '#26A17B', color: '#fff', fontWeight: 800, fontSize: 11, display: 'grid', placeItems: 'center' }}>T</span>, eq: saldo(sel, 'USDT') },
    { t: 'USDC', sub: 'Circle', v: saldo(sel, 'USDC'), insignia: <span style={{ width: 24, height: 24, borderRadius: '50%', background: '#2775CA', color: '#fff', fontWeight: 800, fontSize: 11, display: 'grid', placeItems: 'center' }}>$</span>, eq: saldo(sel, 'USDC') },
    { t: 'COP', sub: 'Cuenta local', v: saldo(sel, 'COP'), insignia: <span style={{ width: 24, height: 24, borderRadius: '50%', display: 'block', background: 'linear-gradient(180deg,#FCD116 0 50%,#003893 50% 75%,#CE1126 75%)' }} />, eq: saldo(sel, 'COP') / Number(raw.usdCopRate ?? 3950) },
  ];

  return (
    <div style={{ marginTop: 18 }}>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${angosta ? 150 : 170}px, 1fr))`, gap: 11 }}>
        {billeteras.map(b => (
          <Tarjeta key={b.t}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {b.insignia}
              <div>
                <p style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>{b.t}</p>
              </div>
              <span style={{ fontSize: 11, color: C.sub, marginLeft: 'auto' }}>{b.sub}</span>
            </div>
            <p style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.5px', margin: '11px 0 0' }}>{money(b.v, b.t === 'COP' ? 0 : 2)}</p>
            <p style={{ fontSize: 11, color: C.sub, margin: '2px 0 0' }}>≈ ${money(b.eq)}</p>
          </Tarjeta>
        ))}
        <Tarjeta>
          <Etiqueta>TOTAL CLIENTE</Etiqueta>
          <p style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.5px', margin: '11px 0 0' }}>${money(totalUsd(sel))}</p>
          <p style={{ fontSize: 11, color: C.sub, margin: '2px 0 0' }}>Aproximado a la tasa de referencia</p>
        </Tarjeta>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: angosta ? '1fr' : '1fr 340px', gap: 14, marginTop: 14, alignItems: 'start' }}>
        {/* Izquierda */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <Tarjeta style={{ padding: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '15px 16px 11px' }}>
              <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Actividad reciente</p>
              <button onClick={() => setTab('movimientos')} style={{ background: 'transparent', border: 'none', color: C.sub, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: FONT, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                Ver todo <Ico d={I.flecha} size={13} />
              </button>
            </div>
            {movs.length === 0 ? (
              <p style={{ fontSize: 12.5, color: C.sub, padding: '0 16px 16px', margin: 0 }}>Esta cuenta todavía no tiene movimientos.</p>
            ) : movs.slice(0, 5).map((t: any, i: number) => {
              const entra = entraAlSaldo(t);
              const estado = String(t.status ?? '');
              const tono = ['Completado', 'Liquidado', 'Aprobado'].includes(estado) ? 'ok'
                : ['Fallido', 'Rechazado'].includes(estado) ? 'mal'
                  : estado === 'Pendiente' ? 'curso' : 'neutro';
              return (
                <div key={t.id ?? i} style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '11px 16px', borderTop: `1px solid ${C.b1}` }}>
                  <div style={{
                    width: 28, height: 28, borderRadius: 8, flexShrink: 0, display: 'grid', placeItems: 'center',
                    background: entra ? 'rgba(74,222,128,0.1)' : 'rgba(255,255,255,0.05)',
                    color: entra ? C.green : C.sub,
                  }}>
                    <Ico d={entra ? I.abajo : String(t.type) === 'conversion' ? I.cambio : I.arriba} size={14} />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <p style={{ fontSize: 13, fontWeight: 600, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {t.concept ?? t.description ?? TIPOS[String(t.type)] ?? t.type ?? 'Movimiento'}
                    </p>
                    <p style={{ fontSize: 11.5, color: C.sub, margin: 0 }}>{fechaHora(t.createdAt ?? t.date)}</p>
                  </div>
                  <p style={{ fontSize: 13, fontWeight: 700, margin: 0, whiteSpace: 'nowrap' }}>
                    {entra ? '+' : '−'}{money(Math.abs(Number(t.amount) || 0), String(t.currency ?? '').startsWith('COP') ? 0 : 2)}
                  </p>
                  <div style={{ flexShrink: 0 }}><Pill tono={tono as any}>{(estado || '—').toUpperCase()}</Pill></div>
                </div>
              );
            })}
          </Tarjeta>

          <Tarjeta>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Datos de la empresa</p>
              <button onClick={() => setTab('kyc')} style={{ background: 'transparent', border: 'none', color: C.sub, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: FONT, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                Ver expediente KYC <Ico d={I.flecha} size={13} />
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(150px, 1fr))`, gap: 13, marginTop: 14 }}>
              {[
                { l: 'RAZÓN SOCIAL', v: sel.name || '—' },
                { l: 'NIT', v: raw.nit ?? sel.document_number ?? raw.documentNumber ?? '—' },
                { l: 'PAÍS · CIUDAD', v: [modeloCli?.pais ?? sel.companyCountry ?? raw.companyCountry ?? raw.country ?? 'Sin país', sel.companyCity ?? raw.city].filter(Boolean).join(' · ') },
                { l: 'ID CLIENTE', v: sel.id, mono: true, copiar: true },
                { l: 'REPRESENTANTE', v: raw.legalRep ?? raw.representante ?? '—' },
                { l: 'VERIFICADO POR', v: raw.kycProvider ? `${raw.kycProvider} · ${fecha(raw.kycVerifiedAt)}` : (sel.kycStatus === 'verified' ? `Verificado · ${fecha(raw.kycVerifiedAt)}` : 'Sin verificar') },
              ].map(x => (
                <div key={x.l} style={{ minWidth: 0 }}>
                  <Etiqueta>{x.l}</Etiqueta>
                  <p style={{
                    fontSize: 12.5, color: C.text, margin: '4px 0 0', fontWeight: 600,
                    fontFamily: x.mono ? MONO : FONT, wordBreak: x.mono ? 'break-all' : 'normal',
                    display: 'flex', alignItems: 'center', gap: 6,
                  }}>
                    {String(x.v)}
                    {x.copiar && (
                      <button onClick={() => { navigator.clipboard?.writeText(String(x.v)); showToast?.('ID copiado.'); }}
                        title="Copiar" style={{ background: 'transparent', border: 'none', color: C.sub, cursor: 'pointer', padding: 0, display: 'inline-flex' }}>
                        <Ico d={I.copiar} size={13} />
                      </button>
                    )}
                  </p>
                </div>
              ))}
            </div>
          </Tarjeta>
        </div>

        {/* Derecha */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <Tarjeta>
            <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Controles de cuenta</p>
            {[
              { campo: 'otcEnabled', l: 'Mesa OTC', d: 'Tasa negociada desde $50 000' },
              { campo: 'withdrawalsEnabled', l: 'Retiros habilitados', d: 'Bre-B, cuentas propias' },
              { campo: 'pseEnabled', l: 'Cargues por PSE', d: 'Solo cuentas a su nombre' },
            ].map((x, i) => {
              // Retiros y PSE vienen encendidos salvo que se apaguen a mano:
              // una cuenta nueva tiene que poder operar.
              const on = x.campo === 'otcEnabled'
                ? sel.otcEnabled === true || raw.otcEnabled === true
                : (sel[x.campo] ?? raw[x.campo] ?? true) === true;
              return (
                <div key={x.campo} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderTop: i === 0 ? `1px solid ${C.b1}` : `1px solid ${C.b1}`, marginTop: i === 0 ? 12 : 0 }}>
                  <div style={{ minWidth: 0 }}>
                    <p style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>{x.l}</p>
                    <p style={{ fontSize: 11.5, color: C.sub, margin: 0 }}>{x.d}</p>
                  </div>
                  <Toggle on={on} label={x.l} onClick={() => alternar(x.campo, !on, x.l)} />
                </div>
              );
            })}
            <ModeloFactura userId={sel.id} m={modeloCli} error={modeloErr} onCambio={setModeloCli} showToast={showToast} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
              <button
                onClick={() => showToast?.('Todavía no está conectado: el restablecimiento hay que hacerlo desde soporte.', 7000)}
                title="Aún no conectado"
                style={{ ...btnSec, opacity: 0.55 }}>Restablecer contraseña · pronto</button>
              <button
                onClick={() => {
                  setEscrito('');
                  const suspender = !bloqueado(sel);
                  setConfirmar({
                    titulo: suspender ? 'Suspender la cuenta' : 'Reactivar la cuenta',
                    nombre: sel.name || sel.email,
                    cuerpo: suspender
                      ? 'El cliente no podrá entrar ni operar. Sus saldos y movimientos se conservan, y la acción queda en el registro de auditoría.'
                      : 'El cliente vuelve a tener acceso y puede operar con normalidad.',
                    accion: async () => {
                      try { await toggleUserBlock?.(sel.id, suspender); }
                      catch (e: any) { showToast?.(`No se pudo ${suspender ? 'suspender' : 'reactivar'} la cuenta: ${String(e?.message ?? e)}`, 8000, 'error'); return; }
                      await refreshData?.(); showToast?.(suspender ? 'Cuenta suspendida.' : 'Cuenta reactivada.');
                    },
                  });
                }}
                style={{ ...btnSec, color: C.sub }}>
                {bloqueado(sel) ? 'Reactivar cuenta…' : 'Suspender cuenta…'}
              </button>
            </div>
            <p style={{ fontSize: 11, color: C.dim, margin: '11px 0 0', lineHeight: 1.5 }}>
              Suspender y eliminar requieren doble confirmación y quedan en el registro de auditoría.
            </p>
          </Tarjeta>

          <Limites sel={sel} movs={movs} compacto showToast={showToast} setTab={setTab} />

          <Tarjeta>
            <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Notas internas</p>
            {notas.length === 0 ? (
              <p style={{ fontSize: 12, color: C.sub, margin: '9px 0 0' }}>Sin notas. Lo que escribas acá no lo ve el cliente.</p>
            ) : notas.slice(0, 4).map((n, i) => (
              <div key={i} style={{ borderLeft: `2px solid ${C.b2}`, paddingLeft: 11, marginTop: 12 }}>
                <p style={{ fontSize: 12.5, color: C.text, margin: 0, lineHeight: 1.55 }}>{n.texto}</p>
                <p style={{ fontSize: 11, color: C.dim, margin: '3px 0 0' }}>{n.autor ?? 'Admin'} · {fechaHora(n.at)}</p>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <input value={nota} onChange={e => setNota(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') guardarNota(); }}
                placeholder="Escribir nota…"
                style={{ flex: 1, minWidth: 0, height: 38, background: 'rgba(255,255,255,0.045)', border: `1px solid ${C.b1}`, borderRadius: 9, padding: '0 12px', color: C.text, fontSize: 12.5, outline: 'none', fontFamily: FONT }} />
              <button onClick={guardarNota} disabled={!nota.trim()}
                style={{ background: 'transparent', border: `1px solid ${C.b2}`, color: nota.trim() ? C.text : C.dim, borderRadius: 9, padding: '0 14px', fontSize: 12.5, fontWeight: 600, cursor: nota.trim() ? 'pointer' : 'not-allowed', fontFamily: FONT }}>
                Guardar
              </button>
            </div>
          </Tarjeta>
        </div>
      </div>
    </div>
  );
};

// ── Tab: Movimientos ─────────────────────────────────────────────────────
// ── Qué pasó en la última sincronización ──────────────────────────────
//
// Esto existe porque estuvimos horas adivinando por qué Mouv decía "Exitoso" y
// Lincoin seguía en "Procesando". El dato que hacía falta —cuántos movimientos
// se revisaron y cuántos trajo el proveedor— ya venía en la respuesta; solo no
// se mostraba en ningún lado.
//
// Va FIJO, no en un toast. Un toast se esfuma justo cuando uno quiere leerlo
// con calma o copiarlo para preguntar.
const DiagnosticoSync: React.FC<{ d: any; onCerrar: () => void }> = ({ d, onCerrar }) => {
  const [crudo, setCrudo] = useState(false);
  const breb = d?.breb ?? {}, ach = d?.ach ?? {}, c3 = d?.c3 ?? {};
  const revisados = Number(breb?.checked ?? 0) + Number(ach?.checked ?? 0) + Number(c3?.checked ?? 0);
  // Los de las Cuentas 3 y 4 van marcados, con el estado que dio el proveedor:
  // "completado_ok · accepted" responde de una vez si de verdad está rechazado.
  const todos = [
    ...(breb?.results ?? []), ...(ach?.results ?? []),
    ...(c3?.results ?? []).map((r: any) => ({ ...r, result: `Cuenta 3/4 · ${r?.result ?? 'sin_resultado'}${r?.estado ? ` · ${r.estado}` : ''}${r?.error ? ` · ${r.error}` : ''}` })),
  ];

  // Agrupado por desenlace: "8 sin cambios, 2 devueltos" dice más que una
  // lista de ids que nadie va a leer.
  const porResultado = todos.reduce((acc: Record<string, number>, r: any) => {
    const k = String(r?.result ?? 'sin_resultado');
    acc[k] = (acc[k] ?? 0) + 1; return acc;
  }, {});

  const listado = breb?.listado;
  // Si el proveedor devolvió CERO salidas, ese es el problema y no el
  // emparejamiento. Se abre solo, porque es el caso que hay que mirar.
  const sinListado = listado && Number(listado.salidasBreb ?? 0) === 0;

  return (
    <div style={{ border: `1px solid ${sinListado ? C.amber : C.b2}`, background: C.elev, borderRadius: 12, padding: 14, marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontFamily: FONT, fontWeight: 800, fontSize: 13, color: C.text, margin: 0 }}>
            Última sincronización con el proveedor
          </p>
          <p style={{ fontSize: 11.5, color: C.sub, margin: '4px 0 0', lineHeight: 1.5 }}>
            Se revisaron <b style={{ color: C.text }}>{revisados}</b> movimientos de este cliente.
            {listado != null && <> El listado de Mouv devolvió <b style={{ color: sinListado ? C.amber : C.text }}>{listado.salidasBreb ?? 0}</b> salidas Bre-B.</>}
          </p>

          {revisados === 0 && (
            <p style={{ fontSize: 11.5, color: C.amber, margin: '7px 0 0', lineHeight: 1.5 }}>
              Ningún movimiento entró en la ventana de conciliación. O son más viejos que
              la ventana, o están guardados con otra moneda que la que se consulta.
            </p>
          )}
          {sinListado && (
            <p style={{ fontSize: 11.5, color: C.amber, margin: '7px 0 0', lineHeight: 1.5 }}>
              El proveedor no devolvió ninguna salida Bre-B. Sin eso no hay contra qué
              comparar — el problema está antes del emparejamiento.
            </p>
          )}

          {Object.keys(porResultado).length > 0 && (
            <div style={{ marginTop: 9 }}>
              {Object.entries(porResultado).map(([k, n]) => (
                <div key={k} style={{ display: 'flex', gap: 8, fontSize: 11.5, color: C.sub, padding: '2px 0' }}>
                  <span style={{ color: C.text, fontWeight: 700, minWidth: 22 }}>{n as number}</span>
                  <span>{k}</span>
                </div>
              ))}
            </div>
          )}

          {(breb?.message || ach?.message) && (
            <p style={{ fontSize: 11.5, color: C.amber, margin: '7px 0 0' }}>{breb?.message ?? ach?.message}</p>
          )}
          {c3?.ok !== true && c3?.message && (
            <p style={{ fontSize: 11.5, color: C.amber, margin: '7px 0 0' }}>Cuentas 3 y 4: {c3.message}</p>
          )}

          {listado?.crudo != null && (
            <>
              <button onClick={() => setCrudo(v => !v)}
                style={{ background: 'none', border: 'none', color: C.dim, fontSize: 11, cursor: 'pointer', padding: '8px 0 0', textDecoration: 'underline' }}>
                {crudo ? 'Ocultar' : 'Ver'} la respuesta cruda del proveedor
              </button>
              {crudo && (
                <pre style={{ marginTop: 7, maxHeight: 220, overflow: 'auto', background: C.doc, border: `1px solid ${C.b1}`, borderRadius: 8, padding: 10, fontSize: 10.5, color: C.sub, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {JSON.stringify({ diag: listado.diag, crudo: listado.crudo }, null, 2).slice(0, 6000)}
                </pre>
              )}
            </>
          )}
        </div>
        <button onClick={onCerrar} style={{ background: 'none', border: 'none', color: C.dim, fontSize: 16, cursor: 'pointer', lineHeight: 1 }}>×</button>
      </div>
    </div>
  );
};

// ── Lo que contestó el proveedor sobre UN movimiento ──────────────────
//
// Sin interpretar: el id que le preguntamos, lo que dijo, y la respuesta
// cruda. La "conclusión" la arma el servidor en una línea, para que no haya
// que leer JSON para entender si hay diferencia o no.
const ResultadoSonda: React.FC<{ r: any; onCerrar: () => void; onReembolsar?: () => void; reembolsando?: boolean }> = ({ r, onCerrar, onReembolsar, reembolsando }) => {
  const [crudo, setCrudo] = useState(false);
  const hayDiferencia = r?.veredicto === 'completed' && r?.estadoLincoin === 'Procesando';
  return (
    <div style={{ border: `1px solid ${hayDiferencia ? C.amber : C.b2}`, background: C.elev, borderRadius: 12, padding: 14, marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontFamily: FONT, fontWeight: 800, fontSize: 13, color: C.text, margin: 0 }}>
            Consulta al proveedor
          </p>
          <p style={{ fontSize: 12, color: hayDiferencia ? C.amber : C.sub, margin: '5px 0 0', lineHeight: 1.5 }}>
            {r?.conclusion ?? '—'}
          </p>
          <div style={{ marginTop: 9, display: 'grid', gap: 3 }}>
            {[
              ['Estado en Lincoin', r?.estadoLincoin],
              ['Estado en el proveedor', r?.estadoProveedor ?? '(no respondió)'],
              ['Id del proveedor', r?.providerRef ?? '(no guardado)'],
              ['Referencia nuestra', r?.providerReference ?? '—'],
              ['Ruta que respondió', r?.rutaQueRespondio ?? '—'],
            ].map(([k, v]) => (
              <div key={String(k)} style={{ display: 'flex', gap: 8, fontSize: 11.5 }}>
                <span style={{ color: C.dim, minWidth: 148 }}>{k}</span>
                <span style={{ color: C.text, fontFamily: MONO, wordBreak: 'break-all' }}>{String(v ?? '—')}</span>
              </div>
            ))}
          </div>
          {r?.diag?.motivo && (
            <p style={{ fontSize: 11.5, color: C.amber, margin: '8px 0 0', lineHeight: 1.5 }}>{r.diag.motivo}</p>
          )}
          {(r?.crudo != null || r?.diag != null || r?.respuestaEnvio != null) && (
            <>
              <button onClick={() => setCrudo(v => !v)}
                style={{ background: 'none', border: 'none', color: C.dim, fontSize: 11, cursor: 'pointer', padding: '8px 0 0', textDecoration: 'underline' }}>
                {crudo ? 'Ocultar' : 'Ver'} la respuesta cruda
              </button>
              {crudo && (
                <pre style={{ marginTop: 7, maxHeight: 260, overflow: 'auto', background: C.doc, border: `1px solid ${C.b1}`, borderRadius: 8, padding: 10, fontSize: 10.5, color: C.sub, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {JSON.stringify({ diag: r.diag, crudo: r.crudo, respuestaEnvio: r.respuestaEnvio }, null, 2).slice(0, 6000)}
                </pre>
              )}
            </>
          )}
          {/* Envío de Finity que sigue Completado o en curso: si en el portal de
              Finity está rechazado, se devuelve desde aquí. Los que quedaron mal
              antes del arreglo del 3 nov no tienen la marca del aviso y no
              salen en Fallos; este es su camino. */}
          {onReembolsar && r?.proveedor === 'Finity' && ['Completado', 'Procesando'].includes(String(r?.estadoLincoin ?? '')) && (
            <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${C.b1}` }}>
              <p style={{ fontSize: 11.5, color: r?.veredicto === 'returned' ? C.amber : C.sub, margin: '0 0 8px', lineHeight: 1.5 }}>
                {r?.veredicto === 'returned'
                  ? 'Finity lo muestra rechazado: la conciliación lo devuelve sola en minutos, o puedes devolverlo ya.'
                  : 'Devuélvelo solo si en el portal de Finity este envío aparece rechazado (FAILED). Si se pagó y lo devuelves, el cliente cobra dos veces.'}
              </p>
              <button onClick={onReembolsar} disabled={reembolsando}
                style={{ background: 'transparent', border: '1px solid rgba(248,113,113,0.4)', color: '#F87171', borderRadius: 9, padding: '8px 13px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', opacity: reembolsando ? 0.5 : 1 }}>
                {reembolsando ? 'Devolviendo…' : 'Reembolsar al cliente'}
              </button>
            </div>
          )}
        </div>
        <button onClick={onCerrar} style={{ background: 'none', border: 'none', color: C.dim, fontSize: 16, cursor: 'pointer', lineHeight: 1 }}>×</button>
      </div>
    </div>
  );
};

// ── Tab: Movimientos ──────────────────────────────────────────────────
// 12 dic, pedido del dueño: "ver a quién transfirió, filtros y páginas,
// porque no me muestra todo". Antes se dibujaban solo los primeros 60 de un
// historial de más de mil, sin decir a quién iba cada envío. Ahora: el
// beneficiario (nombre, documento, banco o llave y cuenta) en cada salida,
// filtros por tipo, estado y periodo, una búsqueda, y páginas de 50 sobre
// TODO lo que trajo el historial.
const POR_PAGINA_MOVS = 50;
const claseMov = (t: any): 'entradas' | 'salidas' | 'conversiones' | 'otros' => {
  const ty = String(t?.type ?? '');
  if (ty === 'convert' || ty === 'conversion') return 'conversiones';
  if (entraAlSaldo(t)) return 'entradas';
  if (ty in TIPOS_ENVIO || direccionDe(t) === 'Salida') return 'salidas';
  return 'otros';
};
const tonoMov = (t: any): 'ok' | 'mal' | 'curso' | 'neutro' => {
  const e = String(t?.status ?? '');
  return ['Completado', 'Liquidado', 'Aprobado'].includes(e) ? 'ok'
    : ['Fallido', 'Rechazado'].includes(e) ? 'mal'
    : ['Pendiente', 'Procesando', 'En proceso'].includes(e) ? 'curso' : 'neutro';
};
export const Movimientos: React.FC<any> = ({ movs, onSondear, sondeando, emisor = '' }) => {
  const [comprobante, setComprobante] = useState<any | null>(null);
  const [tipo, setTipo] = useState<'todos' | 'entradas' | 'salidas' | 'conversiones' | 'otros'>('todos');
  const [estado, setEstado] = useState<'todos' | 'ok' | 'curso' | 'mal'>('todos');
  const [periodo, setPeriodo] = useState<string>('todo');
  const [q, setQ] = useState('');
  const [pagina, setPagina] = useState(0);
  const lista = useMemo(() => {
    const n = q.trim().toLowerCase();
    const digitos = n.replace(/[^\d]/g, '');
    return (movs ?? []).filter((t: any) => {
      if (tipo !== 'todos' && claseMov(t) !== tipo) return false;
      if (estado !== 'todos' && tonoMov(t) !== estado) return false;
      if (!enPeriodo(t.createdAt ?? t.created_at ?? t.date, periodo)) return false;
      if (!n) return true;
      const d = destinoEnvio(t);
      const textos = [d.nombre, d.doc, d.cuenta, d.banco, t.reference, t.providerRef, t.concept, t.description, TIPOS[String(t.type)]];
      if (textos.some(x => String(x ?? '').toLowerCase().includes(n))) return true;
      // Por monto: "9372000" o "9.372.000" encuentran el envío de 9.372.000.
      return digitos.length >= 3 && String(Math.round(Math.abs(Number(t.amount) || 0))).includes(digitos);
    }).sort((a: any, b: any) => new Date(b.createdAt ?? b.created_at ?? b.date ?? 0).getTime() - new Date(a.createdAt ?? a.created_at ?? a.date ?? 0).getTime());
  }, [movs, tipo, estado, periodo, q]);
  useEffect(() => { setPagina(0); }, [tipo, estado, periodo, q]);
  const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA_MOVS));
  const pag = Math.min(pagina, paginas - 1);
  const desde = pag * POR_PAGINA_MOVS;
  const visibles = lista.slice(desde, desde + POR_PAGINA_MOVS);
  const chip = (activo: boolean): React.CSSProperties => ({
    border: `1px solid ${activo ? 'rgba(74,222,128,0.35)' : C.b2}`, background: activo ? 'rgba(74,222,128,0.07)' : 'transparent',
    color: activo ? C.text : C.sub, borderRadius: 999, padding: '6px 12px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: FONT, whiteSpace: 'nowrap',
  });
  const btnPag = (activo: boolean): React.CSSProperties => ({
    background: 'transparent', border: `1px solid ${C.b2}`, color: activo ? C.text : C.dim, borderRadius: 8,
    padding: '6px 11px', fontSize: 12, fontWeight: 700, cursor: activo ? 'pointer' : 'default', fontFamily: FONT,
  });
  const Paginador = () => paginas <= 1 ? null : (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 12, color: C.sub, fontFamily: FONT }}>
        {desde + 1}–{Math.min(desde + POR_PAGINA_MOVS, lista.length)} de {lista.length.toLocaleString('es-CO')}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button onClick={() => setPagina(0)} disabled={pag === 0} style={btnPag(pag > 0)} aria-label="Primera página">«</button>
        <button onClick={() => setPagina(pag - 1)} disabled={pag === 0} style={btnPag(pag > 0)}>Anterior</button>
        <span style={{ fontSize: 12, color: C.text, fontFamily: FONT, padding: '0 4px', whiteSpace: 'nowrap' }}>Página {pag + 1} de {paginas}</span>
        <button onClick={() => setPagina(pag + 1)} disabled={pag >= paginas - 1} style={btnPag(pag < paginas - 1)}>Siguiente</button>
        <button onClick={() => setPagina(paginas - 1)} disabled={pag >= paginas - 1} style={btnPag(pag < paginas - 1)} aria-label="Última página">»</button>
      </div>
    </div>
  );
  return (
    <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {([['todos', 'Todos'], ['salidas', 'Envíos y pagos'], ['entradas', 'Entradas'], ['conversiones', 'Conversiones'], ['otros', 'Otros']] as const)
          .map(([k, n]) => <button key={k} onClick={() => setTipo(k)} style={chip(tipo === k)}>{n}</button>)}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {([['todos', 'Cualquier estado'], ['ok', 'Completados'], ['curso', 'En proceso'], ['mal', 'Fallidos']] as const)
          .map(([k, n]) => <button key={k} onClick={() => setEstado(k)} style={chip(estado === k)}>{n}</button>)}
        <span style={{ width: 1, height: 20, background: C.b2, margin: '0 2px' }} />
        {PERIODOS_ENVIO.map(([k, n]) => <button key={k} onClick={() => setPeriodo(k)} style={chip(periodo === k)}>{n}</button>)}
      </div>
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar beneficiario, documento, cuenta, referencia o monto"
        style={{ width: '100%', height: 36, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 9, padding: '0 12px', color: C.text, fontSize: 12.5, outline: 'none', fontFamily: FONT }} />
      <Paginador />
      <Tarjeta style={{ padding: 0 }}>
        {visibles.length === 0 ? (
          <p style={{ fontSize: 12.5, color: C.sub, padding: 22, margin: 0, textAlign: 'center' }}>
            {(movs ?? []).length === 0 ? 'Esta cuenta todavía no tiene movimientos.' : 'Ningún movimiento con estos filtros.'}
          </p>
        ) : visibles.map((t: any, i: number) => {
          const entra = entraAlSaldo(t);
          const estadoTxt = String(t.status ?? '');
          const tono = tonoMov(t);
          const sale = claseMov(t) === 'salidas';
          const d = sale ? destinoEnvio(t) : null;
          const mot = tono === 'mal' ? motivoFallo(t) : '';
          return (
            <div key={t.id ?? `${desde}-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 11, padding: '12px 16px', borderTop: i === 0 ? 'none' : `1px solid ${C.b1}`, flexWrap: 'wrap' }}>
              <div style={{ width: 28, height: 28, borderRadius: 8, flexShrink: 0, display: 'grid', placeItems: 'center', background: entra ? 'rgba(74,222,128,0.1)' : 'rgba(255,255,255,0.05)', color: entra ? C.green : C.sub }}>
                <Ico d={entra ? I.abajo : String(t.type) === 'conversion' || String(t.type) === 'convert' ? I.cambio : I.arriba} size={14} />
              </div>
              <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                <p style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>{t.concept ?? t.description ?? TIPOS[String(t.type)] ?? t.type ?? 'Movimiento'}</p>
                {/* A quién: la línea que faltaba. */}
                {d && d.nombre !== '—' && (
                  <p style={{ fontSize: 12.5, color: C.text, margin: '2px 0 0' }}>
                    → {d.nombre}{d.doc ? <span style={{ color: C.sub, fontFamily: MONO, fontSize: 11 }}> · {d.doc}</span> : null}
                  </p>
                )}
                {d && (
                  <p style={{ fontSize: 11.5, color: C.sub, margin: '2px 0 0' }}>
                    {rielEnvio(t)}{d.banco ? ` · ${d.banco}` : ''}{d.cuenta ? <span style={{ fontFamily: MONO }}> · {d.cuenta}</span> : null}
                  </p>
                )}
                <p style={{ fontSize: 11, color: C.dim, margin: '2px 0 0', fontFamily: MONO }}>{fechaHora(t.createdAt ?? t.date)}{t.providerRef ? ` · ${t.providerRef}` : t.reference ? ` · ${t.reference}` : ''}</p>
                {mot && <p style={{ fontSize: 11.5, color: C.red, margin: '4px 0 0', wordBreak: 'break-word' }}>{mot}</p>}
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0, marginLeft: 'auto' }}>
                <p style={{ fontSize: 13, fontWeight: 700, margin: 0, whiteSpace: 'nowrap' }}>
                  {entra ? '+' : '−'}{money(Math.abs(Number(t.amount) || 0), String(t.currency ?? '').startsWith('COP') ? 0 : 2)} <span style={{ color: C.sub, fontWeight: 500, fontSize: 11 }}>{String(t.currency ?? '').split('_')[0]}</span>
                </p>
                <div style={{ marginTop: 5, display: 'flex', gap: 6, justifyContent: 'flex-end', alignItems: 'center' }}>
                  <Pill tono={tono as any}>{(estadoTxt || '—').toUpperCase()}</Pill>
                  {/* Preguntarle al proveedor por ESTE movimiento: solo en una
                      dispersión, que es donde el proveedor y Lincoin pueden
                      decir cosas distintas. */}
                  {String(t.type) === 'dispersion' && (
                    <button onClick={() => onSondear?.(t.id)} disabled={(sondeando ?? []).includes(String(t.id))}
                      style={{ background: 'transparent', border: `1px solid ${C.b2}`, color: (sondeando ?? []).includes(String(t.id)) ? C.dim : C.sub, borderRadius: 8, padding: '3px 8px', fontSize: 10.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                      {(sondeando ?? []).includes(String(t.id)) ? 'Consultando…' : 'Consultar'}
                    </button>
                  )}
                  {String(t.type) === 'dispersion' && (
                    <button onClick={() => setComprobante(t)} style={{ background: 'transparent', border: `1px solid ${C.b2}`, color: C.sub, borderRadius: 8, padding: '3px 8px', fontSize: 10.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>Ver comprobante</button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </Tarjeta>
      <Paginador />
      {comprobante && <VerComprobante t={comprobante} emisor={emisor} onCerrar={() => setComprobante(null)} />}
    </div>
  );
};

// ── Tab: Envíos y pagos ──────────────────────────────────────────────────
// Lo que el cliente MANDA: envíos Bre-B y ACH, retiros, pagos a otros
// usuarios y retiros de la mesa OTC. Es la operación del cliente, no la
// contabilidad de Lincoin (cargues y conversiones, que se facturan): por eso
// vive en su ficha y no en Contabilidad.
const TIPOS_ENVIO: Record<string, string> = { dispersion: 'Envío', send: 'Retiro', pay_sent: 'Pago', otc_withdraw: 'Retiro OTC' };
const ENVIO_OK = ['Completado', 'Liquidado', 'Aprobado'];
const ENVIO_MAL = ['Fallido', 'Rechazado'];
const esCop = (t: any) => String(t.currency ?? '').toUpperCase().startsWith('COP');
const rielEnvio = (t: any): string => {
  const cur = String(t.currency ?? '').toUpperCase();
  // El riel guardado manda sobre la moneda: ACH · Cuenta 1 paga con el saldo
  // Bre-B (COP_BREB) y Bre-B · Cuenta 2 con el ACH.
  if (t.rail === 'ACH') return `ACH · ${nombreCuenta(cuentaAchDe(t))}`;
  if (t.rail === 'BREB' || cur === 'COP_BREB') { const n = Number(t.cuentaBreb) || 1; return n >= 2 ? `Bre-B · ${nombreCuenta(n)}` : 'Bre-B'; }
  if (cur === 'COP_ACH') return `ACH · ${nombreCuenta(cuentaAchDe(t))}`;
  if (cur === 'COP_C3') return `Saldo ${nombreCuenta(3)}`;
  if (cur === 'COP_C4') return `Saldo ${nombreCuenta(4)}`;
  if (cur === 'COP') return 'Saldo Lincoin';
  if (cur.startsWith('USD')) return 'USD / USDT';
  if (cur === 'BRL') return 'Brasil';
  return cur || '—';
};
// La moneda de un envío que no es en pesos, agrupando las variantes del dólar.
const monedaBase = (t: any): string => {
  const cur = String(t.currency ?? '').toUpperCase();
  return cur.startsWith('USD') ? 'USD' : cur.startsWith('EUR') ? 'EUR' : (cur || '—');
};
const destinoEnvio = (t: any) => {
  const r = t.recipient && typeof t.recipient === 'object' ? t.recipient : {};
  return {
    nombre: String(t.beneficiary ?? t.recipientName ?? r.holderName ?? r.name ?? (t.type === 'otc_withdraw' ? 'Billetera externa' : '') ?? '').trim() || '—',
    // El documento con que se controla el cupo (benefDoc, el inscrito o el
    // de la llave) manda sobre el que traía el pedido, que en Bre-B suele
    // venir vacío.
    doc: String(t.benefDoc ?? t.documentNumber ?? r.documentNumber ?? r.docNumber ?? '').trim(),
    cuenta: String(t.account ?? t.accountNumber ?? r.accountNumber ?? r.key ?? t.address ?? '').trim(),
    // "Bre-B · Celular" → "Celular": el riel ya dice Bre-B.
    banco: String(t.bank ?? r.bankName ?? '').trim().replace(/^Bre-B\s*·\s*/i, ''),
  };
};
const motivoFallo = (t: any): string => {
  const c = [t.providerError, t.errorMessage, t.rejectReason, typeof t.error === 'string' ? t.error : t.error?.message];
  const m = c.find(x => typeof x === 'string' && x.trim());
  return m ? String(m).slice(0, 240) : '';
};
// ── Comprobante de un envío, como lo ve el cliente ───────────────────────
// 17 dic: un cliente reenvió el comprobante que descargó cuando el envío
// estaba en Procesando, y desde el panel no había cómo mostrarle el de hoy.
// Se arma con los mismos campos y el mismo dibujo (lib/comprobanteImagen)
// que la app del cliente, con el estado ACTUAL del movimiento. No nombra al
// proveedor: es lo que se le reenvía al cliente.
const camposComprobanteEnvio = (t: any, emisor: string): CampoComprobante[] => {
  const r = t.recipient && typeof t.recipient === 'object' ? t.recipient : {};
  const benef = String(t.beneficiary ?? r.holderName ?? '').trim();
  const dest = String(t.account ?? r.key ?? r.accountNumber ?? '').trim();
  const breb = esBrebTx(t);
  const docTipo = t.documentType ?? r.documentType ?? r.docType ?? '';
  const docNum = String(t.documentNumber ?? r.documentNumber ?? r.docNumber ?? '').trim();
  const doc = docNum ? `${tipoDocumentoMostrado(docTipo, docNum, benef)} ${docNum}`.trim() : '';
  const tipoLlave = ({ celular: 'Celular', cedula: 'Cédula', correo: 'Correo', alfanumerico: 'Alfanumérica' } as Record<string, string>)[String(r.keyType ?? '').toLowerCase()] ?? '';
  const dt = t.createdAt ?? t.created_at ? new Date(t.createdAt ?? t.created_at) : null;
  const fechaTxt = dt ? `${dt.toLocaleDateString('es-CO', { day: '2-digit', month: 'long', year: 'numeric' })} · ${dt.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}` : '';
  const ref = String(t.providerRef ?? t.providerTraceId ?? '').trim();
  const c: CampoComprobante[] = [{ label: 'Descripción', value: String(t.title || 'Dispersión') }];
  if (emisor) c.push({ label: 'Emisor', value: emisor });
  if (benef) c.push({ label: 'Beneficiario', value: benef });
  if (doc) c.push({ label: 'Documento', value: doc });
  if (dest) c.push({ label: breb ? `Llave destino${tipoLlave ? ` · ${tipoLlave}` : ''}` : 'Cuenta destino', value: dest });
  if (!breb && r.accountType) c.push({ label: 'Tipo de cuenta', value: String(r.accountType).charAt(0).toUpperCase() + String(r.accountType).slice(1).toLowerCase() });
  if (t.bank) c.push({ label: 'Método', value: String(t.bank) });
  if (fechaTxt) c.push({ label: 'Fecha', value: fechaTxt });
  if (t.reason) c.push({ label: 'Motivo', value: String(t.reason) });
  c.push(ref ? { label: 'Referencia de la operación', value: ref } : { label: 'Referencia', value: String(t.id) });
  return c;
};
const rielComprobante = (t: any): string | null => {
  if (esBrebTx(t)) { const n = Number(t.cuentaBreb) || 1; return n >= 2 ? `Bre-B · ${nombreCuenta(n)}` : 'Bre-B'; }
  return `ACH · ${nombreCuenta(cuentaAchDe(t))}`;
};
const VerComprobante: React.FC<{ t: any; emisor: string; onCerrar: () => void }> = ({ t, emisor, onCerrar }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let u: string | null = null;
    try {
      const canvas = dibujarComprobante({ campos: camposComprobanteEnvio(t, emisor), estado: String(t.status ?? ''), esEntrada: false, riel: rielComprobante(t), montoTexto: montoComprobante(Number(t.amount), String(t.currency ?? ''), false) });
      canvas.toBlob(b => { if (!b) { setError(true); return; } u = URL.createObjectURL(b); setUrl(u); }, 'image/png');
    } catch { setError(true); }
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [t, emisor]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCerrar(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCerrar]);
  return (
    <div onClick={onCerrar} role="dialog" aria-modal="true" aria-label="Comprobante"
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 14, padding: 14, maxWidth: 420, width: '100%', maxHeight: '92vh', display: 'flex', flexDirection: 'column', gap: 10, fontFamily: FONT }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <p style={{ margin: 0, fontSize: 13.5, fontWeight: 700, color: C.text }}>Comprobante</p>
          <button onClick={onCerrar} aria-label="Cerrar" style={{ background: 'transparent', border: `1px solid ${C.b2}`, color: C.sub, borderRadius: 8, padding: '3px 9px', cursor: 'pointer', fontSize: 12 }}>✕</button>
        </div>
        <div style={{ overflowY: 'auto', borderRadius: 10, background: '#0C0E0D' }}>
          {error ? <p style={{ color: C.red, fontSize: 12.5, padding: 16, margin: 0 }}>No se pudo generar el comprobante.</p>
            : url ? <img src={url} alt="Comprobante Lincoin" style={{ width: '100%', display: 'block' }} />
            : <p style={{ color: C.sub, fontSize: 12.5, padding: 16, margin: 0 }}>Generando…</p>}
        </div>
        <a href={url ?? undefined} download={`Lincoin-comprobante-${t.id}.png`} aria-disabled={!url}
          className="lincoin-btn-white"
          style={{ textAlign: 'center', textDecoration: 'none', fontWeight: 700, fontSize: 12.5, padding: '9px 14px', borderRadius: 9, pointerEvents: url ? 'auto' : 'none', opacity: url ? 1 : 0.5 }}>
          Descargar
        </a>
      </div>
    </div>
  );
};
const emisorDe = (sel: any): string => String(sel?.companyName ?? sel?.company_name ?? sel?.name ?? '').trim();
const PERIODOS_ENVIO = [['todo', 'Todo'], ['mes', 'Este mes'], ['mes_pasado', 'Mes pasado'], ['90d', '90 días']] as const;
const enPeriodo = (iso: unknown, p: string) => {
  if (p === 'todo') return true;
  const t = new Date(String(iso ?? '')).getTime();
  if (!Number.isFinite(t)) return false;
  // Meses en hora de Colombia (UTC−5).
  const bog = new Date(Date.now() - 5 * 3600_000);
  const ini = (y: number, m: number) => Date.UTC(y, m, 1, 5);
  const y = bog.getUTCFullYear(), m = bog.getUTCMonth();
  if (p === 'mes') return t >= ini(y, m);
  if (p === 'mes_pasado') return t >= ini(y, m - 1) && t < ini(y, m);
  return t >= Date.now() - 90 * 86400_000;
};

const EnviosPagos: React.FC<{ sel: any; movs: any[]; cargando: boolean; completo: boolean; truncado?: boolean; onSondear?: (id: string) => void; sondeando?: string[] }> = ({ sel, movs, cargando, completo, truncado, onSondear, sondeando }) => {
  const [comprobante, setComprobante] = useState<any | null>(null);
  const [periodo, setPeriodo] = useState<string>('todo');
  const [estado, setEstado] = useState<'todos' | 'ok' | 'curso' | 'mal'>('todos');
  const [q, setQ] = useState('');
  const [ver, setVer] = useState(100);
  const envios = useMemo(() => (movs ?? []).filter((t: any) => String(t.type) in TIPOS_ENVIO && enPeriodo(t.createdAt ?? t.created_at, periodo)), [movs, periodo]);
  const tonoDe = (t: any) => ENVIO_OK.includes(String(t.status)) ? 'ok' : ENVIO_MAL.includes(String(t.status)) ? 'mal' : 'curso';
  const k = useMemo(() => {
    const r = { okN: 0, okCop: 0, okOtro: {} as Record<string, number>, cursoN: 0, cursoCop: 0, malN: 0, malCop: 0, devueltos: 0, comisiones: 0 };
    for (const t of envios) {
      const v = Math.abs(Number(t.amount) || 0), cop = esCop(t), tn = tonoDe(t);
      // Lo que no es en pesos se suma POR MONEDA: antes todo salía como "USD",
      // también los euros o los reales.
      if (tn === 'ok') { r.okN++; if (cop) r.okCop += v; else { const mo = monedaBase(t); r.okOtro[mo] = (r.okOtro[mo] ?? 0) + v; } r.comisiones += Number(t.feeCop) || 0; }
      else if (tn === 'mal') { r.malN++; if (cop) r.malCop += v; if (t.refunded === true || t.reintegrado === true) r.devueltos++; }
      else { r.cursoN++; if (cop) r.cursoCop += v; }
    }
    return r;
  }, [envios]);
  const porRiel = useMemo(() => {
    const m = new Map<string, { n: number; cop: number; otro: number; mon: string }>();
    for (const t of envios) {
      if (tonoDe(t) !== 'ok') continue;
      const kR = rielEnvio(t); const e = m.get(kR) ?? { n: 0, cop: 0, otro: 0, mon: monedaBase(t) };
      e.n++; if (esCop(t)) e.cop += Math.abs(Number(t.amount) || 0); else e.otro += Math.abs(Number(t.amount) || 0);
      m.set(kR, e);
    }
    return Array.from(m.entries()).sort((a, b) => b[1].cop - a[1].cop);
  }, [envios]);
  const top = useMemo(() => {
    const m = new Map<string, { nombre: string; doc: string; n: number; cop: number }>();
    for (const t of envios) {
      if (tonoDe(t) !== 'ok' || !esCop(t)) continue;
      // Por documento cuando lo hay (la misma persona por llave Bre-B y por
      // ACH es UNA); sin documento, por nombre.
      const d = destinoEnvio(t); const kB = d.doc ? `doc:${d.doc.replace(/\D/g, '').replace(/^0+/, '')}` : `nombre:${d.nombre.toLowerCase()}`;
      const e = m.get(kB) ?? { nombre: d.nombre, doc: d.doc, n: 0, cop: 0 };
      e.n++; e.cop += Math.abs(Number(t.amount) || 0); m.set(kB, e);
    }
    return Array.from(m.values()).sort((a, b) => b.cop - a.cop).slice(0, 8);
  }, [envios]);
  const lista = useMemo(() => {
    const n = q.trim().toLowerCase();
    return envios.filter((t: any) => (estado === 'todos' || tonoDe(t) === estado)
      && (!n || [destinoEnvio(t).nombre, destinoEnvio(t).doc, destinoEnvio(t).cuenta, t.reference, t.providerRef].some(x => String(x ?? '').toLowerCase().includes(n))))
      .sort((a: any, b: any) => new Date(b.createdAt ?? b.created_at ?? 0).getTime() - new Date(a.createdAt ?? a.created_at ?? 0).getTime());
  }, [envios, estado, q]);
  const exportar = () => {
    if (!completo && !window.confirm('El historial completo no se pudo cargar: el Excel tendría SOLO los movimientos recientes. ¿Descargarlo igual?')) return;
    const nombre = String(sel.name ?? sel.company_name ?? sel.email ?? 'cliente').replace(/[^\w]+/g, '-').slice(0, 40);
    descargarXlsx(`envios-${nombre}-${new Date().toISOString().slice(0, 10)}.xlsx`, [{
      nombre: 'Envíos y pagos',
      filas: [
        ['Fecha', 'Tipo', 'Riel', 'Beneficiario', 'Documento', 'Banco / llave', 'Cuenta', 'Monto', 'Moneda', 'Comisión COP', 'Estado', 'Motivo', 'Referencia'],
        ...lista.map((t: any) => { const d = destinoEnvio(t); return [t.createdAt ? new Date(t.createdAt) : null, TIPOS_ENVIO[String(t.type)] ?? t.type, rielEnvio(t), d.nombre, d.doc, d.banco, d.cuenta, Math.abs(Number(t.amount) || 0), t.currency, Number(t.feeCop) || null, t.status, motivoFallo(t), t.providerRef ?? t.reference ?? '']; }),
      ],
    }]);
  };
  const chip = (activo: boolean): React.CSSProperties => ({
    border: `1px solid ${activo ? 'rgba(74,222,128,0.35)' : C.b2}`, background: activo ? 'rgba(74,222,128,0.07)' : 'transparent',
    color: activo ? C.text : C.sub, borderRadius: 999, padding: '6px 12px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: FONT, whiteSpace: 'nowrap',
  });
  const kpi = (titulo: string, valor: string, detalle: string, tono?: string) => (
    <Tarjeta>
      <Etiqueta>{titulo}</Etiqueta>
      <p style={{ fontSize: 18, fontWeight: 800, margin: '6px 0 0', color: tono ?? C.text, letterSpacing: '-0.3px', wordBreak: 'break-word' }}>{valor}</p>
      <p style={{ fontSize: 11.5, color: C.sub, margin: '3px 0 0' }}>{detalle}</p>
    </Tarjeta>
  );
  return (
    <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {PERIODOS_ENVIO.map(([kP, n]) => <button key={kP} onClick={() => setPeriodo(kP)} style={chip(periodo === kP)}>{n}</button>)}
        </div>
        <button onClick={exportar} disabled={cargando || !lista.length} className="lincoin-btn-white"
          style={{ fontFamily: FONT, fontWeight: 700, fontSize: 12.5, padding: '8px 14px', borderRadius: 9, border: 'none', cursor: 'pointer', opacity: cargando || !lista.length ? 0.5 : 1 }}>
          Descargar Excel
        </button>
      </div>
      {cargando && <p style={{ fontSize: 12, color: C.sub, margin: 0 }}>Trayendo el historial completo…</p>}
      {!cargando && !completo && <p style={{ fontSize: 12, color: C.red, margin: 0 }}>{truncado ? 'El historial pasa del tope de 10.000 movimientos: se ven SOLO los más recientes y los totales no son de toda la historia.' : 'No llegó el historial completo: se ven SOLO los movimientos recientes. Reintentá desde Movimientos.'}</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
        {kpi('ENVIADO', `${money(k.okCop, 0)} COP`, `${k.okN} completado${k.okN === 1 ? '' : 's'}${Object.entries(k.okOtro).map(([mo, v]) => ` · + ${money(Number(v))} ${mo}`).join('')}`)}
        {kpi('EN PROCESO', String(k.cursoN), k.cursoN ? `${money(k.cursoCop, 0)} COP` : 'Nada pendiente')}
        {kpi('FALLIDOS O RECHAZADOS', String(k.malN), k.malN ? `${money(k.malCop, 0)} COP · ${k.devueltos} con saldo devuelto` : 'Ninguno', k.malN ? C.red : undefined)}
        {kpi('COMISIONES COBRADAS', `${money(k.comisiones, 0)} COP`, 'De los envíos completados')}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
        <Tarjeta>
          <Etiqueta>POR RIEL (COMPLETADOS)</Etiqueta>
          {porRiel.length === 0 ? <p style={{ fontSize: 12, color: C.sub, margin: '9px 0 0' }}>Sin envíos completados.</p> : porRiel.map(([r, e]) => (
            <div key={r} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginTop: 9, fontSize: 12.5 }}>
              <span style={{ color: C.text }}>{r} <span style={{ color: C.sub }}>· {e.n}</span></span>
              <span style={{ fontWeight: 700 }}>{e.cop ? `${money(e.cop, 0)} COP` : `${money(e.otro)} ${e.mon}`}</span>
            </div>
          ))}
        </Tarjeta>
        <Tarjeta>
          <Etiqueta>A QUIÉN LE MANDA MÁS</Etiqueta>
          {top.length === 0 ? <p style={{ fontSize: 12, color: C.sub, margin: '9px 0 0' }}>Sin envíos completados en pesos.</p> : top.map(b => (
            <div key={`${b.nombre}|${b.doc}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginTop: 9, fontSize: 12.5 }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.nombre}{b.doc ? <span style={{ color: C.sub, fontFamily: MONO, fontSize: 11 }}> {b.doc}</span> : null} <span style={{ color: C.sub }}>· {b.n}</span></span>
              <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{money(b.cop, 0)} COP</span>
            </div>
          ))}
        </Tarjeta>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {([['todos', 'Todos'], ['ok', 'Completados'], ['curso', 'En proceso'], ['mal', 'Fallidos']] as const).map(([kE, n]) => <button key={kE} onClick={() => setEstado(kE)} style={chip(estado === kE)}>{n}</button>)}
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar beneficiario, documento o cuenta"
          style={{ flex: 1, minWidth: 200, height: 34, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 9, padding: '0 12px', color: C.text, fontSize: 12.5, outline: 'none', fontFamily: FONT }} />
      </div>
      <Tarjeta style={{ padding: 0 }}>
        {lista.length === 0 ? (
          <p style={{ fontSize: 12.5, color: C.sub, padding: 22, margin: 0, textAlign: 'center' }}>{cargando ? 'Cargando…' : 'Sin envíos ni pagos en este filtro.'}</p>
        ) : lista.slice(0, ver).map((t: any, i: number) => {
          const d = destinoEnvio(t), tn = tonoDe(t), mot = tn === 'mal' ? motivoFallo(t) : '';
          return (
            <div key={t.id ?? i} style={{ display: 'flex', alignItems: 'flex-start', gap: 11, padding: '12px 16px', borderTop: i === 0 ? 'none' : `1px solid ${C.b1}`, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                <p style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>{d.nombre}{d.doc ? <span style={{ color: C.sub, fontFamily: MONO, fontSize: 11 }}> · {d.doc}</span> : null}</p>
                <p style={{ fontSize: 11.5, color: C.sub, margin: '2px 0 0' }}>
                  {TIPOS_ENVIO[String(t.type)] ?? t.type} · {rielEnvio(t)}{d.banco ? ` · ${d.banco}` : ''}{d.cuenta ? <span style={{ fontFamily: MONO }}> · {d.cuenta}</span> : null}
                </p>
                <p style={{ fontSize: 11, color: C.dim, margin: '2px 0 0', fontFamily: MONO }}>{fechaHora(t.createdAt ?? t.created_at)}{t.providerRef ? ` · ${t.providerRef}` : ''}</p>
                {mot && <p style={{ fontSize: 11.5, color: C.red, margin: '4px 0 0', wordBreak: 'break-word' }}>{mot}</p>}
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <p style={{ fontSize: 13, fontWeight: 700, margin: 0, whiteSpace: 'nowrap' }}>−{money(Math.abs(Number(t.amount) || 0), esCop(t) ? 0 : 2)} <span style={{ color: C.sub, fontWeight: 500, fontSize: 11 }}>{String(t.currency ?? '').split('_')[0]}</span></p>
                {Number(t.feeCop) > 0 && <p style={{ fontSize: 11, color: C.sub, margin: '2px 0 0' }}>comisión {money(Number(t.feeCop), 0)}</p>}
                <div style={{ marginTop: 5, display: 'flex', gap: 6, justifyContent: 'flex-end', alignItems: 'center' }}>
                  <Pill tono={tn as any}>{String(t.status ?? '—').toUpperCase()}</Pill>
                  {String(t.type) === 'dispersion' && onSondear && (
                    <button onClick={() => onSondear(t.id)} disabled={(sondeando ?? []).includes(String(t.id))}
                      style={{ background: 'transparent', border: `1px solid ${C.b2}`, color: (sondeando ?? []).includes(String(t.id)) ? C.dim : C.sub, borderRadius: 8, padding: '3px 8px', fontSize: 10.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                      {(sondeando ?? []).includes(String(t.id)) ? 'Consultando…' : 'Consultar'}
                    </button>
                  )}
                  {String(t.type) === 'dispersion' && (
                    <button onClick={() => setComprobante(t)} style={{ background: 'transparent', border: `1px solid ${C.b2}`, color: C.sub, borderRadius: 8, padding: '3px 8px', fontSize: 10.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>Ver comprobante</button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {comprobante && <VerComprobante t={comprobante} emisor={emisorDe(sel)} onCerrar={() => setComprobante(null)} />}
        {lista.length > ver && (
          <button onClick={() => setVer(v => v + 100)} style={{ width: '100%', background: 'transparent', border: 'none', borderTop: `1px solid ${C.b1}`, color: C.sub, padding: 12, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: FONT }}>
            Ver más ({lista.length - ver} restantes)
          </button>
        )}
      </Tarjeta>
    </div>
  );
};

// ── Tab: KYC ─────────────────────────────────────────────────────────────
const Kyc: React.FC<any> = ({ sel, verifyUser, refreshData, showToast, verificado }) => {
  const raw = sel.raw_data ?? {};
  const docs = sel.documents ?? raw.documents ?? {};
  const entradas = Object.entries(docs).filter(([, v]) => !!v);
  return (
    <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Tarjeta>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Estado de la verificación</p>
            <p style={{ fontSize: 12.5, color: C.sub, margin: '4px 0 0' }}>
              {verificado(sel) ? `Verificado${raw.kycVerifiedAt ? ` el ${fecha(raw.kycVerifiedAt)}` : ''}.` : 'Pendiente de revisión.'}
            </p>
          </div>
          {verificado(sel) ? <Pill tono="ok">VERIFICADO</Pill> : <Pill>PENDIENTE</Pill>}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
          <button onClick={async () => { const err = await verifyUser?.(sel.id, 'verified'); if (err) { showToast?.(`❌ ${err}`); return; } await refreshData?.(); showToast?.('Cliente verificado.'); }}
            style={{ background: C.text, border: 'none', color: '#0A0A0A', borderRadius: 9, padding: '9px 15px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: FONT }}>
            Aprobar
          </button>
          <button onClick={async () => { const err = await verifyUser?.(sel.id, 'rejected'); if (err) { showToast?.(`❌ ${err}`); return; } await refreshData?.(); showToast?.('Verificación rechazada.'); }}
            style={{ background: 'transparent', border: `1px solid ${C.b2}`, color: C.sub, borderRadius: 9, padding: '9px 15px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: FONT }}>
            Rechazar
          </button>
        </div>
      </Tarjeta>

      <Tarjeta>
        <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Documentos</p>
        {entradas.length === 0 ? (
          <p style={{ fontSize: 12.5, color: C.sub, margin: '9px 0 0' }}>El cliente todavía no ha subido documentos.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginTop: 13 }}>
            {entradas.map(([k, v]) => (
              <a key={k} href={String(v)} target="_blank" rel="noreferrer"
                style={{ display: 'block', background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 11, padding: '12px 13px', textDecoration: 'none' }}>
                <Etiqueta>{k.toUpperCase()}</Etiqueta>
                <p style={{ fontSize: 12.5, color: C.text, margin: '5px 0 0', fontWeight: 600 }}>Abrir documento →</p>
              </a>
            ))}
          </div>
        )}
      </Tarjeta>

      {/* Clientes de esta empresa (operadores, modelo PSP): a quiénes les
          puede cargar saldo y pagar, con el tope que les fijó Cumplimiento.
          Lo escribe el servidor (función autorizaciones); acá solo se lee. */}
      {(Array.isArray(raw.personasAutorizadas) && raw.personasAutorizadas.length > 0) || (Array.isArray(raw.personasSolicitudes) && raw.personasSolicitudes.length > 0) ? (
        <Tarjeta>
          <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Clientes (operadores)</p>
          <p style={{ fontSize: 12, color: C.sub, margin: '4px 0 0' }}>Los clientes de esta empresa: los aprobados por Cumplimiento (con su tope mensual) y los que esperan. Se revisan en Cumplimiento → Operadores.</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
            {(raw.personasAutorizadas ?? []).map((a: any) => (
              <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 10, padding: '9px 12px' }}>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: 13, fontWeight: 700, margin: 0, color: C.text }}>{a.nombre} <span style={{ fontFamily: MONO, fontSize: 11, color: C.sub }}>{a.codigo ?? ''}</span></p>
                  <p style={{ fontSize: 11.5, color: C.sub, margin: '2px 0 0' }}>{a.docType} {a.docNumber} · {a.email}</p>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <p style={{ fontSize: 12.5, fontWeight: 700, margin: 0, color: C.text }}>{a.topeMensual ? `${Number(a.topeMensual).toLocaleString('es-CO')} COP/mes` : 'Sin tope'}</p>
                  <p style={{ fontSize: 11, color: C.sub, margin: '2px 0 0' }}>desde {fecha(a.at)}</p>
                </div>
              </div>
            ))}
            {(raw.personasSolicitudes ?? []).map((s: any) => (
              <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, background: 'transparent', border: `1px dashed ${C.b2}`, borderRadius: 10, padding: '9px 12px' }}>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: 13, fontWeight: 700, margin: 0, color: C.text }}>{s.nombre}</p>
                  <p style={{ fontSize: 11.5, color: C.sub, margin: '2px 0 0' }}>{s.docType} {s.docNumber} · {s.email}</p>
                </div>
                <p style={{ fontSize: 11, fontWeight: 800, letterSpacing: '1px', color: C.sub, margin: 0 }}>{s.estado === 'cumplimiento' ? 'EN CUMPLIMIENTO' : 'ESPERA A LA EMPRESA'}</p>
              </div>
            ))}
          </div>
        </Tarjeta>
      ) : null}
    </div>
  );
};

// ── Tab / tarjeta: Límites ───────────────────────────────────────────────
const Limites: React.FC<any> = ({ sel, movs, updateUserRawData, refreshData, showToast, compacto, setTab }) => {
  const raw = sel.raw_data ?? {};
  const ahora = new Date();
  const delMes = (movs ?? []).filter((t: any) => {
    const d = t.createdAt ? new Date(t.createdAt) : null;
    return d && d.getMonth() === ahora.getMonth() && d.getFullYear() === ahora.getFullYear();
  });
  const suma = (tipos: string[]) => delMes
    .filter((t: any) => tipos.includes(String(t.type)) && !['Fallido', 'Rechazado'].includes(String(t.status)))
    .reduce((s: number, t: any) => s + Math.abs(Number(t.amount) || 0), 0);

  const cargues = suma(['deposit', 'payin', 'gasfree_credit']);
  const retiros = suma(['withdrawal', 'send', 'dispersion', 'otc_withdraw', 'pay_sent']);
  const topeC = Number(raw.monthlyDepositLimit ?? 100000);
  const topeR = Number(raw.monthlyLimitUsdt ?? 80000);
  const comision = Number(raw.exchangeFeePct ?? 0.4);

  const cuerpo = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Límites del mes</p>
        {compacto && (
          <button onClick={() => setTab?.('limites')} style={{ background: 'transparent', border: 'none', color: C.sub, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: FONT }}>Ajustar</button>
        )}
      </div>
      {[
        { l: 'Cargues', u: cargues, t: topeC },
        { l: 'Retiros', u: retiros, t: topeR },
      ].map(x => (
        <div key={x.l} style={{ marginTop: 13 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12.5, color: C.text, fontWeight: 600 }}>{x.l}</span>
            <span style={{ fontSize: 12, color: C.sub }}>
              <b style={{ color: C.text, fontWeight: 700 }}>${money(x.u, 0)}</b> / ${money(x.t, 0)}
            </span>
          </div>
          <Barra usado={x.u} tope={x.t} />
        </div>
      ))}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 15, paddingTop: 12, borderTop: `1px solid ${C.b1}` }}>
        <span style={{ fontSize: 12.5, color: C.text, fontWeight: 600 }}>Comisión de cambio</span>
        <span style={{ fontSize: 13, fontWeight: 700, color: C.green }}>{String(comision).replace('.', ',')} %</span>
      </div>
    </>
  );

  if (compacto) return <Tarjeta>{cuerpo}</Tarjeta>;

  return (
    <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Tarjeta>{cuerpo}</Tarjeta>
      <Tarjeta>
        <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>Ajustar topes</p>
        <p style={{ fontSize: 12, color: C.sub, margin: '4px 0 0', lineHeight: 1.55 }}>
          Los topes son mensuales y en USD. Al guardarlos, el cambio queda en el registro de auditoría.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 11, marginTop: 14 }}>
          {[
            { k: 'monthlyDepositLimit', l: 'TOPE DE CARGUES', v: topeC },
            { k: 'monthlyLimitUsdt', l: 'TOPE DE RETIROS', v: topeR },
            { k: 'exchangeFeePct', l: 'COMISIÓN DE CAMBIO (%)', v: comision },
          ].map(x => (
            <div key={x.k}>
              <Etiqueta>{x.l}</Etiqueta>
              <input defaultValue={String(x.v)} type="number"
                onBlur={async e => {
                  const v = Number(e.target.value);
                  if (!isFinite(v) || v < 0) return;
                  await updateUserRawData?.(sel.id, { [x.k]: v });
                  await refreshData?.();
                  showToast?.('Límite actualizado.');
                }}
                style={{ width: '100%', height: 40, marginTop: 6, background: C.elev, border: `1px solid ${C.b1}`, borderRadius: 9, padding: '0 12px', color: C.text, fontSize: 13, outline: 'none', fontFamily: MONO }} />
            </div>
          ))}
        </div>
      </Tarjeta>
    </div>
  );
};

// ── Tab: Auditoría ───────────────────────────────────────────────────────
const Auditoria: React.FC<any> = ({ sel, movs }) => {
  const raw = sel.raw_data ?? {};
  const eventos = [
    ...(Array.isArray(raw.actividad) ? raw.actividad : []),
    ...(movs ?? []).slice(0, 30).map((t: any) => ({
      accion: `${t.type ?? 'movimiento'} · ${t.status ?? ''}`.trim(),
      at: t.createdAt ?? t.date, detalle: t.reference ?? t.concept ?? '',
    })),
  ].sort((a: any, b: any) => new Date(b.at ?? 0).getTime() - new Date(a.at ?? 0).getTime());

  return (
    <Tarjeta style={{ marginTop: 18, padding: 0 }}>
      <p style={{ fontSize: 14, fontWeight: 700, margin: 0, padding: '15px 16px 11px' }}>Registro de la cuenta</p>
      {eventos.length === 0 ? (
        <p style={{ fontSize: 12.5, color: C.sub, padding: '0 16px 18px', margin: 0 }}>Sin eventos registrados para esta cuenta.</p>
      ) : eventos.slice(0, 40).map((e: any, i: number) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 16px', borderTop: `1px solid ${C.b1}` }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <p style={{ fontSize: 12.5, fontWeight: 600, color: C.text, margin: 0 }}>{e.accion ?? '—'}</p>
            {e.detalle && <p style={{ fontSize: 11.5, color: C.sub, margin: 0, fontFamily: MONO, wordBreak: 'break-all' }}>{String(e.detalle)}</p>}
          </div>
          <span style={{ fontSize: 11.5, color: C.dim, whiteSpace: 'nowrap' }}>{fechaHora(e.at)}</span>
        </div>
      ))}
    </Tarjeta>
  );
};
