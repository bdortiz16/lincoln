// ══════════════════════════════════════════════════════════════════
//  Configuración de la facturación automática — Lincoin Empresas
//
//  El cliente conecta SU cuenta de Siigo y elige su MODELO DE NEGOCIO. Desde
//  ahí, apenas una operación se completa, se emite el documento que ese
//  modelo manda, con los datos de la operación (quién, cuánto, cuándo).
//
//    1. Credenciales. Cuando conectan, se pliegan: queda una línea que dice
//       con qué usuario y cuándo, y un botón para cambiarlas.
//    2. El modelo:
//       · ROTACIÓN DE CAPITAL — recibe plata de terceros, la rota y cobra
//         una comisión. Por cada entrada, una factura de venta con dos ítems
//         que suman exacto lo recibido: servicio para terceros (sin IVA) y
//         comisión (con IVA).
//       · COMISIÓN — por cada envío, una FACTURA DE VENTA de mandato al
//         ordenante: ingresos para terceros por el valor transferido (sin
//         IVA) + la comisión con el IVA incluido.
//       · PSP / PASARELA — la misma factura de venta de mandato, pero al
//         BENEFICIARIO (a quien se le transfiere). No es documento soporte.
//         A una persona jurídica con NIT colombiano, la comisión lleva la
//         retención en la fuente por comisiones (11 %) sobre su base.
//    3. Los parámetros del modelo: utilidad, qué producto de Siigo es cada
//       ítem, IVA, qué operaciones, y los comprobantes de su Siigo.
//    4. Contraparte, DIAN y correo.
//
//  LOS ÍTEMS LOS CREA EL CLIENTE EN SIIGO. Acá solo se eligen de la lista
//  que Siigo devolvió. Nada de ids inventados.
//
//  LA ACCESS KEY NO VUELVE A LA PANTALLA. Se manda una vez, el servidor la
//  cifra, y acá solo se ve "hay una guardada".
//
//  VARIAS EMPRESAS (20 nov). Las cuentas de una cuenta Lincoin pueden ser de
//  empresas distintas (las Cuentas 3 y 4 son de otra empresa), y la factura
//  de cada operación tiene que salir del Siigo de la empresa dueña de la
//  cuenta por donde pasó. Arriba se elige la empresa; todo lo de abajo
//  (credenciales, modelo, ítems, activar) es de ESA empresa. La empresa 1
//  factura todas las cuentas que no tenga otra.
// ══════════════════════════════════════════════════════════════════
import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useEmpresaFacturacion, useFacturacion, useOrdenantesEmpresa } from '../lib/facturacionEmpresa';
import { MOTIVOS_ENVIO } from '../lib/motivosEnvio';
import { MUNICIPIOS } from '../lib/municipios';
import { useDatabase } from '../context/DatabaseContext';
import { validarNit } from '../lib/nit';

// ── Ordenantes (modelo Comisión) ──────────────────────────────────────
// El ordenante es el cliente por cuenta de quien se hace cada envío. Al
// enviar se elige de esta lista, viaja con la orden y la factura de la
// comisión sale a su nombre. La lista vive en el perfil de la empresa.
export type Ordenante = { id: string; nombre: string; docTipo: 'NIT' | 'CC' | 'CE' | 'PP'; doc: string; correo?: string };
const leerOrdenantes = (u: any): Ordenante[] => {
  const l = u?.raw_data?.ordenantes ?? u?.ordenantes;
  return Array.isArray(l) ? l.filter((o: any) => o && o.id && o.doc) : [];
};
// Documento sin dígito de verificación, para reconocer a la propia empresa
// entre los ordenantes (un NIT llega con o sin DV).
const baseDocOrd = (s: unknown) => { const d = String(s ?? '').replace(/\D/g, ''); return d.length === 10 ? d.slice(0, 9) : d; };

const FONT = 'Archivo, system-ui, sans-serif';
const C = {
  fondo: '#0C0E0D', borde: 'rgba(255,255,255,0.10)', bordeSuave: 'rgba(255,255,255,0.08)',
  text: '#F4F4F2', sub: '#878E88', tenue: '#6b716c', verde: '#4ADE80', rojo: '#F87171', ambar: '#FBBF24',
  campo: '#121413', elevado: '#121413',
};

type Emisora = { id: string; principal: boolean; nombre: string; nit: string | null; cuentas: string[]; activo: boolean; conectada: boolean };
type EdicionEmpresa = { id: string | null; nombre: string; nit: string; cuentas: string[]; guardando: boolean; error: string | null };

type Cfg = {
  existe: boolean; activo: boolean; username?: string | null; tieneAccessKey: boolean; partner_id?: string | null;
  access_key_pista?: { largo: number; inicio: string; fin: string } | null;
  modelo?: 'rotacion' | 'psp' | 'comision' | null; utilidad_pct?: number | null;
  item_terceros?: string | null; item_comision?: string | null; iva_tax_id?: number | null;
  desc_terceros?: string | null; desc_comision?: string | null;
  document_id?: number | null; seller_id?: number | null; payment_id?: number | null;
  ds_document_id?: number | null; ds_payment_id?: number | null;
  documentos?: Record<string, 'FV' | 'DS'> | null;
  motivos?: Record<string, { emite: 'DS' | 'FV' | 'no'; item?: string | null }> | null;
  cliente_default_nit?: string | null; cliente_default_nombre?: string | null; crear_clientes: boolean;
  ciudad_exterior?: string | null;
  disparadores: string[]; stamp: boolean; mail: boolean; observaciones?: string | null;
  ultimo_test_at?: string | null; ultimo_test_ok?: boolean | null; ultimo_error?: string | null;
  catalogos?: any; resumen?: { emitidas: number; errores: number; pendientes: number; omitidas: number; comprobantes: number };
};

const Campo: React.FC<{ rot: string; ayuda?: string; children: React.ReactNode }> = ({ rot, ayuda, children }) => (
  <label style={{ display: 'block' }}>
    <span style={{ display: 'block', fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, marginBottom: 6 }}>{rot}</span>
    {children}
    {ayuda && <span style={{ display: 'block', fontSize: 11, color: C.tenue, marginTop: 4, lineHeight: 1.45 }}>{ayuda}</span>}
  </label>
);
const entrada: React.CSSProperties = { fontFamily: FONT, width: '100%', fontSize: 13.5, color: C.text, background: C.campo, border: `1px solid ${C.borde}`, borderRadius: 9, padding: '10px 12px', outline: 'none' };
const selectEstilo: React.CSSProperties = { ...entrada, appearance: 'auto' };
const Seccion: React.FC<{ n: string; t: string; children: React.ReactNode }> = ({ n, t, children }) => (
  <div style={{ paddingTop: 18, marginTop: 18, borderTop: `1px solid ${C.bordeSuave}` }}>
    <p style={{ fontSize: 13.5, fontWeight: 800, color: C.text, margin: '0 0 12px' }}><span style={{ color: C.sub, marginRight: 8 }}>{n}</span>{t}</p>
    {children}
  </div>
);

// Qué operaciones aplican a cada modelo: la rotación factura lo que ENTRA;
// la pasarela documenta lo que SALE.
const ENTRADAS = ['load', 'pay_received', 'otc_deposit'];
const SALIDAS = ['dispersion', 'send', 'pay_sent'];
const fmtCop = (n: number) => n.toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const r2 = (n: number) => Math.round(n * 100) / 100;
const EJEMPLO = 15_000_000;

// `nitEmpresa`: el NIT de la empresa cuando la configura su contador (la
// sesión es la del contador, no la de la empresa).
export const FacturacionConfig: React.FC<{ onCerrar: () => void; nitEmpresa?: string | null }> = ({ onCerrar, nitEmpresa }) => {
  const fact = useFacturacion();
  const empresaId = useEmpresaFacturacion();
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [disparadores, setDisparadores] = useState<Record<string, string>>({});
  const [form, setForm] = useState<any>({});
  const [accessKey, setAccessKey] = useState('');
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [probando, setProbando] = useState(false);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  // Las credenciales se pliegan cuando ya conectaron. "Cambiar" las abre.
  const [credAbiertas, setCredAbiertas] = useState(false);
  // El modelo también: guardado, queda un resumen con "Editar" y "Eliminar".
  const [modeloAbierto, setModeloAbierto] = useState(true);
  // La empresa que se está configurando y las que hay.
  const [emisora, setEmisora] = useState('principal');
  const [emisoras, setEmisoras] = useState<Emisora[]>([]);
  const [cuentasFact, setCuentasFact] = useState<Record<string, string>>({});
  const [editEmp, setEditEmp] = useState<EdicionEmpresa | null>(null);
  const { currentUser, actualizarListaRaw, updateUserRawData } = useDatabase();
  const [ordVersion, setOrdVersion] = useState(0);
  const ordenantes: Ordenante[] = useOrdenantesEmpresa(leerOrdenantes(currentUser), ordVersion);
  const nitPropio = baseDocOrd(empresaId ? nitEmpresa : ((currentUser as any)?.taxId ?? (currentUser as any)?.nit));
  // La empresa escribe su ficha desde el navegador; su contador no puede, y
  // pasa por el servidor (que revisa el vínculo).
  const cambiarOrdenantes = async (cambio: (l: any[]) => any[], respaldo?: any[]): Promise<boolean> => {
    if (empresaId) {
      const r = await fact({ action: 'ordenantes_set', ordenantes: cambio(ordenantes) }, 20000).catch(() => null);
      if (r?.ok) setOrdVersion(v => v + 1);
      return !!r?.ok;
    }
    if (!currentUser?.id) return false;
    return actualizarListaRaw(currentUser.id, 'ordenantes', cambio, respaldo);
  };
  const [nuevoOrd, setNuevoOrd] = useState<{ nombre: string; docTipo: Ordenante['docTipo']; doc: string; correo: string; error: string | null; guardando: boolean }>({ nombre: '', docTipo: 'NIT', doc: '', correo: '', error: null, guardando: false });
  const agregarOrdenante = async () => {
    if (!empresaId && !currentUser?.id) return;
    const nombre = nuevoOrd.nombre.trim();
    const doc = nuevoOrd.doc.replace(/\D/g, '');
    if (nombre.length < 3) { setNuevoOrd(o => ({ ...o, error: 'Escribe el nombre o la razón social.' })); return; }
    if (nuevoOrd.docTipo === 'NIT') { const v = validarNit(doc); if (!v.ok) { setNuevoOrd(o => ({ ...o, error: v.texto })); return; } }
    else if (doc.length < 5) { setNuevoOrd(o => ({ ...o, error: 'Escribe el número de documento.' })); return; }
    if (ordenantes.some(o => o.doc === doc)) { setNuevoOrd(o => ({ ...o, error: 'Ese documento ya está en la lista.' })); return; }
    setNuevoOrd(o => ({ ...o, guardando: true, error: null }));
    const nuevo: Ordenante = { id: `ord_${Math.random().toString(36).slice(2, 10)}`, nombre, docTipo: nuevoOrd.docTipo, doc, ...(nuevoOrd.correo.trim() ? { correo: nuevoOrd.correo.trim() } : {}) };
    const ok = await cambiarOrdenantes(l => [...l.filter((x: any) => x?.doc !== doc), nuevo], ordenantes);
    setNuevoOrd(ok ? { nombre: '', docTipo: 'NIT', doc: '', correo: '', error: null, guardando: false } : { ...nuevoOrd, guardando: false, error: 'No se pudo guardar. Vuelve a intentarlo.' });
  };
  // Buscar el ordenante entre los clientes de Siigo (por nombre o documento).
  const [busqOrd, setBusqOrd] = useState<{ q: string; cargando: boolean; resultados: any[] | null; error: string | null }>({ q: '', cargando: false, resultados: null, error: null });
  const buscarEnSiigo = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = busqOrd.q.trim();
    if (q.length < 2 || busqOrd.cargando) return;
    setBusqOrd(b => ({ ...b, cargando: true, error: null }));
    const r = await fact({ action: 'buscar_clientes', q, emisora }, 60000).catch((err: any) => ({ ok: false, error: String(err?.message ?? err) }));
    setBusqOrd(b => ({ ...b, cargando: false, resultados: r?.ok ? (r.clientes ?? []) : null, error: r?.ok ? null : String(r?.error ?? 'No se pudo buscar en Siigo.') }));
  };
  const agregarDesdeSiigo = async (c: any) => {
    if (!empresaId && !currentUser?.id) return;
    const doc = String(c.identification ?? '').replace(/\D/g, '');
    if (!doc) return;
    if (ordenantes.some(o => o.doc === doc || o.doc.slice(0, 9) === doc)) { setBusqOrd(b => ({ ...b, error: `${c.nombre} ya está en la lista.` })); return; }
    const nuevo: Ordenante = { id: `ord_${Math.random().toString(36).slice(2, 10)}`, nombre: String(c.comercial || c.nombre || doc).trim(), docTipo: c.esEmpresa ? 'NIT' : 'CC', doc };
    const ok = await cambiarOrdenantes(l => [...l.filter((x: any) => x?.doc !== doc), nuevo], ordenantes);
    if (!ok) setBusqOrd(b => ({ ...b, error: 'No se pudo guardar. Vuelve a intentarlo.' }));
  };
  const quitarOrdenante = async (id: string) => {
    await cambiarOrdenantes(l => l.filter((x: any) => x?.id !== id));
  };

  const cargar = async (em: string = emisora) => {
    setCargando(true);
    const r = await fact({ action: 'config_get', emisora: em }, 20000).catch((e: any) => ({ ok: false, error: String(e?.message ?? e) }));
    setCargando(false);
    if (!r?.ok) { setAviso({ ok: false, texto: r?.error ?? r?.mensaje ?? 'No se pudo leer la configuración.' }); return; }
    if (Array.isArray(r.emisoras)) setEmisoras(r.emisoras);
    if (r.cuentasFacturables) setCuentasFact(r.cuentasFacturables);
    // El servidor confirma cuál cargó (si la pedida ya no existe, la 1).
    setEmisora(String(r.emisora ?? 'principal'));
    setAccessKey('');
    const c: Cfg = r.config;
    setCfg(c); setDisparadores(r.disparadores ?? {});
    setCredAbiertas(!(c.ultimo_test_ok && c.tieneAccessKey));
    const modelo = c.modelo === 'rotacion' || c.modelo === 'psp' || c.modelo === 'comision' ? c.modelo : '';
    setModeloAbierto(!modelo);
    const docs = c.documentos && typeof c.documentos === 'object' ? c.documentos : {};
    // Comisión: solo envíos. Una configuración de cuando el modelo facturaba
    // depósitos no tiene ningún envío marcado; el servidor entonces factura
    // todos los envíos, y así se muestra (antes salían las casillas vacías).
    const enviosGuardados = Object.keys(docs).filter(k => SALIDAS.includes(k));
    const operaciones = modelo === 'comision' || modelo === 'psp'
      ? (enviosGuardados.length ? enviosGuardados : [...SALIDAS])
      : Object.keys(docs).length ? Object.keys(docs) : ['load', 'pay_received'];
    // El IVA por defecto: el del catálogo que diga 19 %, si hay.
    const iva19 = (c.catalogos?.impuestos ?? []).find((t: any) => Number(t.percentage) === 19);
    // Por motivo del envío: solo en rotación. En Comisión y PSP (mandato)
    // no aplican; un PSP de antes los traía con documento soporte.
    const motivos = modelo !== 'comision' && modelo !== 'psp' && c.motivos && typeof c.motivos === 'object' ? { ...c.motivos } : {};
    setForm({
      username: c.username ?? '', partner_id: c.partner_id ?? '',
      modelo, utilidad_pct: c.utilidad_pct ?? '', item_terceros: c.item_terceros ?? '', item_comision: c.item_comision ?? '',
      iva_tax_id: c.iva_tax_id ?? (iva19 ? iva19.id : ''),
      desc_terceros: c.desc_terceros ?? '', desc_comision: c.desc_comision ?? '',
      operaciones, motivos,
      document_id: c.document_id ?? '', seller_id: c.seller_id ?? '', payment_id: c.payment_id ?? '',
      ds_document_id: c.ds_document_id ?? '', ds_payment_id: c.ds_payment_id ?? '',
      cliente_default_nit: c.cliente_default_nit ?? '222222222222', cliente_default_nombre: c.cliente_default_nombre ?? 'Consumidor final',
      crear_clientes: c.crear_clientes ?? true,
      ciudad_exterior: c.ciudad_exterior ?? '',
      stamp: c.stamp ?? true, mail: c.mail ?? true, observaciones: c.observaciones ?? '', activo: c.activo ?? false,
    });
  };
  useEffect(() => { cargar(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onCerrar(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onCerrar]);

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));
  const elegirModelo = (m: 'rotacion' | 'psp' | 'comision') => setForm((f: any) => {
    // Comisión: una factura por la comisión de cada movimiento marcado. Los
    // motivos de envío no aplican (no sale documento por el monto).
    if (m === 'comision' || m === 'psp') {
      // Solo envíos: la factura de mandato es por plata que sale a terceros.
      // Un cargue/depósito no se factura en estos modelos.
      const actuales = (f.operaciones ?? []).filter((k: string) => SALIDAS.includes(k));
      const base = { ...f, modelo: m, operaciones: actuales.length ? actuales : [...SALIDAS], motivos: {} };
      if (m === 'comision') return base;
      // PSP: lo que pidió Lincoin, si está en el Siigo de la cuenta y no se
      // eligió otra cosa: terceros TERC, comisión COM-INT al 0,6 % y pago por
      // transferencia débito.
      const hay = (code: string) => (cat?.productos ?? []).some((x: any) => String(x.code) === code);
      const transferencia = (cat?.pagos ?? []).find((x: any) => /transferencia\s*d[eé]bito/i.test(String(x.name ?? '')));
      return {
        ...base,
        item_terceros: f.item_terceros || (hay('TERC') ? 'TERC' : ''),
        item_comision: f.item_comision || (hay('COM-INT') ? 'COM-INT' : ''),
        utilidad_pct: f.utilidad_pct || 0.6,
        payment_id: f.payment_id || (transferencia ? transferencia.id : ''),
      };
    }
    const actuales = (f.operaciones ?? []).filter((k: string) => ENTRADAS.includes(k));
    return { ...f, modelo: m, operaciones: actuales.length ? actuales : ['load', 'pay_received'] };
  });
  const setMotivo = (k: string, patch: Record<string, any>) => setForm((f: any) => ({
    ...f, motivos: { ...(f.motivos ?? {}), [k]: { emite: 'no', item: '', ...(f.motivos?.[k] ?? {}), ...patch } },
  }));
  const toggleOp = (k: string, on: boolean) => setForm((f: any) => ({ ...f, operaciones: on ? [...new Set([...(f.operaciones ?? []), k])] : (f.operaciones ?? []).filter((x: string) => x !== k) }));

  const guardar = async (extra: Record<string, any> = {}) => {
    setGuardando(true); setAviso(null);
    const llave = accessKey.replace(/\s+/g, '');
    // El estado activo/pausado NO viaja en un guardado normal: el formulario
    // lo tiene como estaba al abrir la ventana y reactivaba la facturación.
    // Solo el botón Activar/Pausar lo manda, y con cambiarActivo.
    const { activo: _activoForm, ...resto } = form;
    const cambiarActivo = 'activo' in extra;
    const config = { ...resto, ...extra, ...(llave ? { access_key: llave } : {}) };
    const r = await fact({ action: 'config_set', emisora, config, ...(cambiarActivo ? { cambiarActivo: true } : {}) }, 30000).catch((e: any) => ({ ok: false, error: String(e?.message ?? e) }));
    setGuardando(false);
    if (!r?.ok) { setAviso({ ok: false, texto: r?.error ?? 'No se pudo guardar.' }); return false; }
    // El servidor guarda solo lo que conoce: si devuelve otro modelo que el
    // elegido, no quedó guardado y se dice, en vez de aparentar que sí.
    if (config.modelo && (r.config?.modelo ?? null) !== config.modelo) {
      setCfg(r.config);
      setAviso({ ok: false, texto: `El modelo «${config.modelo === 'comision' ? 'Comisión' : config.modelo}» NO quedó guardado: el servidor de facturación todavía no tiene esta versión publicada. Se guarda apenas se publique (falta el despliegue de las funciones).` });
      return false;
    }
    setCfg(r.config); setAccessKey('');
    if (Array.isArray(r.emisoras)) setEmisoras(r.emisoras);
    set('activo', !!r.config?.activo);
    // El envío pregunta el ordenante solo si el servidor confirmó el modelo Comisión.
    // (Si la configura el contador, lo escribe el servidor en la empresa.)
    if (!empresaId && emisora === 'principal' && currentUser?.id && (currentUser as any)?.raw_data?.facturacionModelo !== (r.config?.modelo ?? null)) updateUserRawData(currentUser.id, { facturacionModelo: r.config?.modelo ?? null }).catch(() => {});
    // Guardado con modelo: se pliega al resumen.
    if (!('activo' in extra) && config.modelo) setModeloAbierto(false);
    setAviso({ ok: true, texto: 'activo' in extra ? (extra.activo ? 'Facturación automática activada.' : 'Facturación automática pausada.') : 'Guardado.' });
    return true;
  };

  // Eliminar el modelo: solo con la facturación pausada, y con confirmación.
  // Borra el modelo y sus parámetros; las credenciales quedan.
  const eliminarModelo = async () => {
    if (form.activo) { setAviso({ ok: false, texto: 'Pausá la facturación antes de eliminar el modelo.' }); return; }
    if (!window.confirm('¿Eliminar el modelo de negocio y sus parámetros? Las credenciales de Siigo se conservan.')) return;
    const limpio = { modelo: null, utilidad_pct: '', item_terceros: '', item_comision: '', iva_tax_id: '', desc_terceros: '', desc_comision: '', motivos: {}, documentos: {}, operaciones: [] };
    const ok = await guardar(limpio);
    if (!ok) return;
    setForm((f: any) => ({ ...f, ...limpio, modelo: '' }));
    setModeloAbierto(true);
    setAviso({ ok: true, texto: 'Modelo eliminado. Elegí uno nuevo cuando quieras.' });
  };

  const probar = async (soloCatalogos = false) => {
    // Se guarda primero: probar con credenciales que no están guardadas
    // produciría un "conectó" que no sobrevive a cerrar la ventana.
    // "Actualizar catálogos", con credenciales ya guardadas, NO guarda nada:
    // si el guardado fallara por otra cosa (una migración que falta, un
    // campo del modelo), se quedaba con los catálogos viejos y parecía que
    // Siigo no devolvía el producto nuevo.
    if (!soloCatalogos && !(await guardar())) return;
    setProbando(true); setAviso(null);
    const r = await fact({ action: 'probar', emisora }, 60000).catch((e: any) => ({ ok: false, error: String(e?.message ?? e) }));
    setProbando(false);
    if (r?.config) setCfg(r.config);
    if (!r?.ok) { setAviso({ ok: false, texto: r?.error ?? 'Siigo no respondió.' }); return; }
    // La conexión cambia el puntito de la pestaña de la empresa.
    setEmisoras(l => l.map(e => e.id === emisora ? { ...e, conectada: true } : e));
    // Conectó: las credenciales se pliegan y sigue el modelo.
    setCredAbiertas(false);
    if (!form.iva_tax_id) {
      const iva19 = (r.config?.catalogos?.impuestos ?? []).find((t: any) => Number(t.percentage) === 19);
      if (iva19) set('iva_tax_id', iva19.id);
    }
    setAviso({ ok: true, texto: r.aviso ? `Conectó con Siigo, pero: ${r.aviso}` : 'Conectó con Siigo. Ahora elegí el modelo de negocio y sus parámetros.' });
  };

  // ── Empresas ──
  const cambiarEmisora = (id: string) => {
    if (id === emisora || cargando || guardando) return;
    setAviso(null); setEditEmp(null);
    cargar(id);
  };
  const guardarEmpresa = async () => {
    if (!editEmp) return;
    const nombre = editEmp.nombre.trim();
    const esPrincipal = editEmp.id === 'principal';
    if (!esPrincipal && nombre.length < 2) { setEditEmp(e => e && { ...e, error: 'Escribí el nombre de la empresa.' }); return; }
    if (editEmp.nit.trim()) { const v = validarNit(editEmp.nit.replace(/\D/g, '')); if (!v.ok) { setEditEmp(e => e && { ...e, error: v.texto }); return; } }
    if (!esPrincipal && !editEmp.cuentas.length) { setEditEmp(e => e && { ...e, error: 'Elegí al menos una cuenta: son las operaciones que factura esta empresa.' }); return; }
    setEditEmp(e => e && { ...e, guardando: true, error: null });
    const nueva = !editEmp.id;
    const r = await fact({ action: nueva ? 'emisora_crear' : 'emisora_datos', emisora: editEmp.id ?? undefined, nombre, nit: editEmp.nit.trim(), cuentas: editEmp.cuentas }, 20000)
      .catch((err: any) => ({ ok: false, error: String(err?.message ?? err) }));
    if (!r?.ok) { setEditEmp(e => e && { ...e, guardando: false, error: r?.error ?? 'No se pudo guardar.' }); return; }
    if (Array.isArray(r.emisoras)) setEmisoras(r.emisoras);
    setEditEmp(null);
    if (nueva && r.emisora) { setAviso({ ok: true, texto: `${nombre} quedó creada y pausada. Conectá su Siigo y elegí sus ítems para activarla.` }); cargar(String(r.emisora)); }
    else setAviso({ ok: true, texto: 'Empresa actualizada.' });
  };
  const quitarEmpresa = async (e: Emisora) => {
    if (!window.confirm(`¿Quitar ${e.nombre}? Sus cuentas vuelven a facturarse desde ${emisoras.find(x => x.principal)?.nombre ?? 'la empresa 1'}.`)) return;
    const r = await fact({ action: 'emisora_quitar', emisora: e.id }, 20000).catch((err: any) => ({ ok: false, error: String(err?.message ?? err) }));
    if (!r?.ok) { setAviso({ ok: false, texto: r?.error ?? 'No se pudo quitar.' }); return; }
    if (Array.isArray(r.emisoras)) setEmisoras(r.emisoras);
    setEditEmp(null);
    setAviso({ ok: true, texto: `${e.nombre} quitada.` });
    cargar('principal');
  };
  const variasEmpresas = emisoras.length > 1;
  const empActual = emisoras.find(e => e.id === emisora) ?? null;
  const nombreCuentas = (l: string[]) => l.map(k => cuentasFact[k] ?? k).join(', ');
  // Qué empresa tiene cada cuenta, para avisar al marcarla en otra.
  const duenaDe = (k: string, salvo: string | null) => emisoras.find(e => !e.principal && e.id !== salvo && e.cuentas.includes(k)) ?? null;

  const cat = cfg?.catalogos;
  const modelo: string = form.modelo ?? '';
  const ops: string[] = form.operaciones ?? [];
  const credOk = !!form.username && !!(cfg?.tieneAccessKey || accessKey.trim());
  const conectado = !!cfg?.ultimo_test_ok && !!cfg?.tieneAccessKey;
  const utilidad = Number(form.utilidad_pct) || 0;
  const impuestos: any[] = cat?.impuestos ?? [];
  // Lo que cada producto tiene configurado EN SIIGO. Es lo que Siigo va a
  // aplicar, diga lo que diga la etiqueta de acá: si el ítem de terceros
  // tiene IVA, la factura sale con IVA. Por eso se mira y se avisa.
  const productoDe = (code: string) => (cat?.productos ?? []).find((p: any) => String(p.code) === String(code)) ?? null;
  const ivaDelProducto = (code: string): { id: number; name: string; percentage: number } | null => {
    const taxes: any[] = productoDe(code)?.taxes ?? [];
    const conValor = taxes.filter(t => (Number(t.percentage) || 0) > 0);
    const t = conValor.find(x => /iva/i.test(String(x.name ?? '')) || /iva/i.test(String(x.type ?? ''))) ?? conValor[0];
    return t ? { id: Number(t.id), name: String(t.name ?? ''), percentage: Number(t.percentage) || 0 } : null;
  };
  const prodTerceros = productoDe(form.item_terceros);
  const prodComision = productoDe(form.item_comision);
  const ivaTerceros = form.item_terceros ? ivaDelProducto(form.item_terceros) : null;
  const ivaComisionProd = form.item_comision ? ivaDelProducto(form.item_comision) : null;
  const ivaElegido = form.iva_tax_id ? impuestos.find((t: any) => String(t.id) === String(form.iva_tax_id)) : null;
  // El IVA de la comisión: el del ítem en Siigo manda; si el ítem no tiene,
  // el elegido acá (se manda en la línea para que aplique).
  const iva = ivaComisionProd ?? (ivaElegido ? { id: Number(ivaElegido.id), name: String(ivaElegido.name ?? ''), percentage: Number(ivaElegido.percentage) || 0 } : null);
  const tarifa = iva ? iva.percentage / 100 : 0;
  // PSP: «Retefuente comisiones 11 %» del catálogo de Siigo, para clientes
  // persona jurídica con NIT colombiano (misma búsqueda que el servidor).
  const retencion = (() => {
    const esRet = (t: any) => /retefuente|retenci/i.test(`${t?.type ?? ''} ${t?.name ?? ''}`);
    const t = impuestos.find((x: any) => esRet(x) && /comisi/i.test(String(x?.name ?? '')) && Math.abs((Number(x?.percentage) || 0) - 11) < 0.01) ?? impuestos.find((x: any) => Number(x?.id) === 41 && esRet(x));
    return t ? { id: Number(t.id), name: String(t.name ?? ''), percentage: Number(t.percentage) || 11 } : null;
  })();
  // Por motivo del envío: qué sale y con qué ítem.
  const motivos: Record<string, { emite: string; item?: string | null }> = form.motivos ?? {};
  const motivosDS = MOTIVOS_ENVIO.filter(m => motivos[m.v]?.emite === 'DS');
  const motivosFV = MOTIVOS_ENVIO.filter(m => motivos[m.v]?.emite === 'FV');
  const motivosDoc = [...motivosDS, ...motivosFV];
  const motivosSinItem = motivosDoc.filter(m => !motivos[m.v]?.item);
  // Solo el documento soporte exige ítem sin IVA; la factura de venta lleva
  // el IVA del ítem (incluido en el monto del envío).
  const motivosConIva = motivosDS.filter(m => motivos[m.v]?.item && ivaDelProducto(String(motivos[m.v].item)));
  // Comisión y PSP: el mismo modelo de mandato (cambia a quién se factura).
  const mandato = modelo === 'comision' || modelo === 'psp';
  // Hay documento soporte si algún motivo lo emite (solo en rotación).
  const usaDS = !mandato && motivosDS.length > 0;
  const faltantes = [
    !credOk ? 'credenciales' : '',
    !modelo ? 'el modelo de negocio' : '',
    modelo === 'rotacion' && !ops.length ? 'qué entradas facturan' : '',
    mandato && !ops.length ? 'qué movimientos cobran comisión' : '',
    modelo === 'comision' && !ordenantes.length ? 'al menos un ordenante' : '',
    mandato && !(utilidad > 0) ? 'el porcentaje de comisión' : '',
    mandato && !form.item_comision ? 'el ítem de comisión' : '',
    mandato && !form.item_terceros ? 'el ítem de ingresos recibidos para terceros' : '',
    mandato && ivaTerceros ? 'un ítem de ingresos para terceros SIN IVA (el elegido tiene IVA en Siigo)' : '',
    mandato && prodComision && prodComision.active === false ? 'un ítem de comisión activo en Siigo' : '',
    mandato && !iva ? 'el IVA de la comisión (el ítem no trae impuesto)' : '',
    mandato && !(form.document_id && form.seller_id && form.payment_id) ? 'el comprobante, vendedor y forma de pago de la factura' : '',
    !mandato && motivosFV.length && !(form.document_id && form.seller_id && form.payment_id) ? 'el comprobante, vendedor y forma de pago de la factura de venta' : '',
    modelo === 'rotacion' && !(utilidad > 0) ? 'el porcentaje de utilidad' : '',
    modelo === 'rotacion' && !form.item_terceros ? 'el ítem de servicio para terceros' : '',
    modelo === 'rotacion' && ivaTerceros ? 'un ítem de servicio para terceros SIN IVA (el elegido tiene IVA en Siigo)' : '',
    modelo === 'rotacion' && prodTerceros && prodTerceros.active === false ? 'un ítem de servicio para terceros activo en Siigo' : '',
    modelo === 'rotacion' && !form.item_comision ? 'el ítem de comisión' : '',
    modelo === 'rotacion' && prodComision && prodComision.active === false ? 'un ítem de comisión activo en Siigo' : '',
    modelo === 'rotacion' && !(form.document_id && form.seller_id && form.payment_id) ? 'el comprobante, vendedor y forma de pago de la factura' : '',
    !mandato && motivosSinItem.length ? `el ítem de: ${motivosSinItem.map(m => m.l).join(', ')}` : '',
    !mandato && motivosConIva.length ? `un ítem SIN IVA para: ${motivosConIva.map(m => m.l).join(', ')}` : '',
    usaDS && !(form.ds_document_id && form.ds_payment_id) ? 'el comprobante y forma de pago del documento soporte' : '',
  ].filter(Boolean);
  const listo = faltantes.length === 0;
  const fecha = (s?: string | null) => s ? new Date(s).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const chk = (k: string, rot: string, ayuda?: string) => (
    <label className="flex items-start" style={{ gap: 9, cursor: 'pointer' }}>
      <input type="checkbox" checked={!!form[k]} onChange={e => set(k, e.target.checked)} style={{ width: 15, height: 15, accentColor: C.verde, marginTop: 2 }} />
      <span><span style={{ fontSize: 13, color: C.text }}>{rot}</span>{ayuda && <span style={{ display: 'block', fontSize: 11, color: C.tenue, marginTop: 2 }}>{ayuda}</span>}</span>
    </label>
  );
  const select = (k: string, opciones: { v: string | number; t: string }[], vacio: string) => (
    <select value={String(form[k] ?? '')} onChange={e => set(k, e.target.value)} style={selectEstilo} disabled={!opciones.length}>
      <option value="">{opciones.length ? 'Elegir…' : vacio}</option>
      {opciones.map(o => <option key={String(o.v)} value={String(o.v)}>{o.t}</option>)}
    </select>
  );
  const productos = (cat?.productos ?? []).map((p: any) => ({ v: p.code, t: `${p.code} · ${p.name}` }));
  // Si el comprobante es de factura electrónica, según lo que devolvió Siigo
  // (electronic_type). Sin dato, no se dice nada.
  const electronicaTxt = (d: any): string => {
    const v = d?.electronic;
    if (v == null || v === '') return '';
    if (v === false || /^no|noelectr|none|false/i.test(String(v))) return 'no electrónica';
    return v === true || /electr/i.test(String(v)) ? 'electrónica' : '';
  };
  // Banderas del comprobante FV junto a su nombre. «Inactivo» y «terceros
  // por ítem» solo si Siigo los devolvió (active / customer_by_item); los
  // catálogos viejos no los traen y ahí no se afirma nada.
  const banderasDoc = (d: any): string => [
    electronicaTxt(d),
    d?.active === false ? 'inactivo' : '',
    typeof d?.customer_by_item === 'boolean' ? `terceros por ítem: ${d.customer_by_item ? 'sí' : 'no'}` : '',
  ].filter(Boolean).join(' · ');
  const docFV = (cat?.documentos ?? []).find((d: any) => String(d.id) === String(form.document_id)) ?? null;
  const nombreProducto = (code: string) => { const p = (cat?.productos ?? []).find((x: any) => x.code === code); return p ? p.name : code; };
  // "Sin IVA" sale del catálogo que se trajo de Siigo, no de Siigo en vivo.
  // Si el ítem tiene IVA en Siigo y acá dice que no, o el catálogo es de
  // antes de ponérselo, o Siigo lo devuelve sin impuestos en su API. Se
  // muestra qué devolvió y de cuándo, con el botón de actualizar al lado.
  const notaSinIva = (p: any) => {
    const impuestosTxt = (p?.taxes ?? []).length ? (p.taxes as any[]).map(t => `${t.name}${t.percentage ? ` ${t.percentage} %` : ' (0 %)'}`).join(', ') : 'ningún impuesto';
    return (
      <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>
        Según el catálogo traído de Siigo el {fecha(cat?.traido_at)}, este ítem tiene <b>{impuestosTxt}</b>{p?.tax_classification ? ` (clasificación «${p.tax_classification}»)` : ''}. La comisión lleva IVA. Si le pusiste el IVA en Siigo después de esa fecha, actualizá:{' '}
        <button onClick={() => probar(true)} disabled={probando} style={{ fontFamily: FONT, fontSize: 11.5, fontWeight: 700, color: C.text, background: 'transparent', border: `1px solid ${C.borde}`, borderRadius: 6, padding: '2px 8px', cursor: 'pointer', opacity: probando ? 0.5 : 1 }}>{probando ? 'Actualizando…' : 'Actualizar catálogos'}</button>
        {' '}Si después de actualizar sigue sin IVA, Siigo no lo está devolviendo por su API para este ítem: elegí al lado el impuesto y se manda en la línea de la factura.
      </p>
    );
  };

  // El ejemplo con 15.000.000, calculado igual que el servidor: la misma
  // fórmula a la vista, no una promesa.
  // Si el ítem de terceros tiene IVA en Siigo, el ejemplo lo muestra: así
  // saldría la factura. Y el total deja de cuadrar, en ámbar.
  const tarifaTerceros = ivaTerceros ? ivaTerceros.percentage / 100 : 0;
  const ejemplo = (() => {
    if (modelo !== 'rotacion') return null;
    const util = r2(EJEMPLO * utilidad / 100);
    const base = r2(util / (1 + tarifa));
    const ivaV = r2(base * tarifa);
    const terceros = r2(EJEMPLO - base - ivaV);
    const ivaT = r2(terceros * tarifaTerceros);
    return {
      lineas: [
        { n: nombreProducto(form.item_terceros) || 'Servicio para terceros', v: terceros, iva: ivaT, rotulo: ivaTerceros ? `${ivaTerceros.name || 'IVA'} ${ivaTerceros.percentage} %` : 'sin IVA' },
        { n: nombreProducto(form.item_comision) || 'Comisión', v: base, iva: ivaV, rotulo: iva ? `${iva.name || 'IVA'} ${iva.percentage} %` : 'sin IVA' },
      ],
      total: r2(terceros + ivaT + base + ivaV), util,
    };
  })();
  const sinCatalogoDs = !!cat && !Array.isArray(cat.documentos_ds);

  // Por motivo del envío: el que el cliente elige al confirmar cada envío.
  // Cada motivo se liga a un ítem de Siigo (documento soporte) o a nada.
  const tablaMotivos = (
    <div style={{ display: 'grid', gap: 8 }}>
      {MOTIVOS_ENVIO.map(m => {
        const r = motivos[m.v] ?? { emite: 'no', item: '' };
        const esDS = r.emite === 'DS';
        const esFV = r.emite === 'FV';
        const conDoc = esDS || esFV;
        const item = String(r.item ?? '');
        const ivaItem = item ? ivaDelProducto(item) : null;
        const ivaM = esDS ? ivaItem : null;
        const prodM = item ? productoDe(item) : null;
        return (
          <div key={m.v} style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${conDoc ? 'rgba(74,222,128,0.28)' : C.bordeSuave}`, background: conDoc ? 'rgba(74,222,128,0.04)' : 'transparent' }}>
            <div className="flex items-center justify-between flex-wrap" style={{ gap: 10 }}>
              <span style={{ fontSize: 13, color: C.text }}>{m.l}</span>
              <select value={esDS ? 'DS' : esFV ? 'FV' : 'no'} onChange={e => setMotivo(m.v, { emite: e.target.value })} style={{ ...selectEstilo, width: 'auto', minWidth: 190, padding: '7px 10px', fontSize: 12.5 }}>
                <option value="no">No emitir nada</option>
                <option value="DS">Documento soporte</option>
                <option value="FV">Factura de venta</option>
              </select>
            </div>
            {esFV && (
              <div style={{ marginTop: 8 }}>
                <select value={item} onChange={e => setMotivo(m.v, { item: e.target.value })} style={selectEstilo} disabled={!productos.length}>
                  <option value="">{productos.length ? 'Elegir el ítem de Siigo…' : 'Conectá Siigo para elegir el ítem'}</option>
                  {productos.map((p: any) => <option key={String(p.v)} value={String(p.v)}>{p.t}</option>)}
                </select>
                {prodM && prodM.active === false && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este ítem está inactivo en Siigo.</p>}
                <p style={{ fontSize: 11.5, color: C.sub, margin: '6px 0 0', lineHeight: 1.5 }}>
                  Factura de venta al beneficiario del envío por el monto total{item ? (ivaItem ? `, con ${ivaItem.name || 'IVA'} ${ivaItem.percentage} % incluido en ese monto` : ', sin IVA (el ítem no tiene impuesto en Siigo)') : ''}. Usa el comprobante, vendedor y forma de pago de la factura de venta.
                </p>
              </div>
            )}
            {esDS && (
              <div style={{ marginTop: 8 }}>
                <select value={item} onChange={e => setMotivo(m.v, { item: e.target.value })} style={selectEstilo} disabled={!productos.length}>
                  <option value="">{productos.length ? 'Elegir el ítem de Siigo…' : 'Conectá Siigo para elegir el ítem'}</option>
                  {productos.map((p: any) => <option key={String(p.v)} value={String(p.v)}>{p.t}</option>)}
                </select>
                {ivaM && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este ítem tiene {ivaM.name || 'IVA'} {ivaM.percentage} % en Siigo. El documento soporte por el monto total va sin IVA: elegí otro ítem o quitale el impuesto en Siigo.</p>}
                {prodM && prodM.active === false && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este ítem está inactivo en Siigo.</p>}
                {prodM && !ivaM && prodM.active !== false && <p style={{ fontSize: 11.5, color: C.verde, margin: '6px 0 0', lineHeight: 1.5 }}>Sin IVA en Siigo, activo. Con este ítem sale el documento soporte por el monto total.</p>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const tarjetaModelo = (m: 'rotacion' | 'psp' | 'comision', titulo: string, texto: string, ejemploTxt: string) => {
    const on = modelo === m;
    return (
      <button onClick={() => elegirModelo(m)} style={{ textAlign: 'left', padding: '13px 14px', borderRadius: 12, cursor: 'pointer', fontFamily: FONT, background: on ? 'rgba(74,222,128,0.06)' : 'transparent', border: `1px solid ${on ? 'rgba(74,222,128,0.4)' : C.borde}` }}>
        <span className="flex items-center" style={{ gap: 8 }}>
          <span style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${on ? C.verde : 'rgba(255,255,255,0.25)'}`, background: on ? C.verde : 'transparent', flexShrink: 0 }} />
          <span style={{ fontSize: 13.5, fontWeight: 800, color: C.text }}>{titulo}</span>
        </span>
        <span style={{ display: 'block', fontSize: 12, color: C.sub, marginTop: 6, lineHeight: 1.55 }}>{texto}</span>
        <span style={{ display: 'block', fontSize: 11, color: C.tenue, marginTop: 6, lineHeight: 1.5 }}>{ejemploTxt}</span>
      </button>
    );
  };

  // El modelo guardado, en una tarjeta: lo esencial de un vistazo, "Editar"
  // para abrirlo, "Eliminar modelo" solo con la facturación pausada.
  const nombreDoc = (lista: any[] | undefined, id: any) => { const d = (lista ?? []).find((x: any) => String(x.id) === String(id)); return d ? `${d.code ? d.code + ' · ' : ''}${d.name}` : (id ? `#${id}` : '—'); };
  const nombreVendedor = (id: any) => { const u = (cat?.vendedores ?? []).find((x: any) => String(x.id) === String(id)); return u ? u.nombre : (id ? `#${id}` : '—'); };
  const nombrePago = (lista: any[] | undefined, id: any) => { const p = (lista ?? []).find((x: any) => String(x.id) === String(id)); return p ? p.name : (id ? `#${id}` : '—'); };
  const lineaResumen: React.CSSProperties = { margin: 0, fontSize: 12, color: C.sub, lineHeight: 1.6, overflowWrap: 'anywhere' };
  const resumenModelo = (
    <Seccion n="2" t="Tu modelo de negocio">
      <div style={{ padding: '13px 14px', borderRadius: 12, border: '1px solid rgba(74,222,128,0.28)', background: 'rgba(74,222,128,0.04)' }}>
        <div className="flex items-start justify-between flex-wrap" style={{ gap: 10 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <p className="flex items-center" style={{ gap: 8, fontSize: 13.5, fontWeight: 800, color: C.text, margin: 0 }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: C.verde }} />
              {modelo === 'rotacion' ? 'Rotación de capital' : modelo === 'comision' ? 'Comisión' : 'PSP / pasarela'}
            </p>
            <div style={{ marginTop: 6 }}>
              {modelo === 'rotacion' && (
                <>
                  <p style={lineaResumen}>Utilidad <b style={{ color: C.text }}>{utilidad || 0} %</b> · factura de venta por: {ops.map(k => disparadores[k] ?? k).join(', ') || '—'}</p>
                  <p style={lineaResumen}>Servicio para terceros: <b style={{ color: C.text }}>{nombreProducto(form.item_terceros) || '—'}</b> · Comisión: <b style={{ color: C.text }}>{nombreProducto(form.item_comision) || '—'}</b>{iva ? ` (${iva.name || 'IVA'} ${iva.percentage} %)` : ''}</p>
                  <p style={lineaResumen}>Comprobante FV: {nombreDoc(cat?.documentos, form.document_id)} · vendedor {nombreVendedor(form.seller_id)} · pago {nombrePago(cat?.pagos, form.payment_id)}</p>
                </>
              )}
              {motivosDS.length > 0 && (
                <p style={lineaResumen}>Envíos con documento soporte: {motivosDS.map(m => `${m.l} → ${nombreProducto(String(motivos[m.v]?.item ?? '')) || '—'}`).join(' · ')}</p>
              )}
              {motivosFV.length > 0 && (
                <p style={lineaResumen}>Envíos con factura de venta: {motivosFV.map(m => `${m.l} → ${nombreProducto(String(motivos[m.v]?.item ?? '')) || '—'}`).join(' · ')}</p>
              )}
              {mandato && (
                <>
                  <p style={lineaResumen}>Comisión <b style={{ color: C.text }}>{utilidad || 0} %</b> IVA incluido por cada: {ops.map(k => disparadores[k] ?? k).join(', ') || '—'}</p>
                  <p style={lineaResumen}>Terceros <b style={{ color: C.text }}>{nombreProducto(form.item_terceros) || '—'}</b> (sin IVA) · Comisión <b style={{ color: C.text }}>{nombreProducto(form.item_comision) || '—'}</b>{iva ? ` (${iva.name || 'IVA'} ${iva.percentage} %)` : ''} · {modelo === 'psp' ? 'factura al beneficiario del envío' : 'factura al ordenante del envío'} · los depósitos no se facturan</p>
                  {modelo === 'psp' && <p style={lineaResumen}>Cliente persona jurídica con NIT colombiano: {retencion ? <>la comisión lleva <b style={{ color: C.text }}>{retencion.name || 'Retefuente comisiones'} {retencion.percentage} %</b> sobre su base</> : <span style={{ color: C.ambar }}>la retención «Retefuente comisiones 11 %» no está en el catálogo de Siigo (actualizalo)</span>}</p>}
                  {modelo === 'comision' && <p style={lineaResumen}>Ordenantes: {ordenantes.length ? ordenantes.map(o => o.nombre).join(' · ') : '—'}</p>}
                  <p style={lineaResumen}>Comprobante FV: {nombreDoc(cat?.documentos, form.document_id)} · vendedor {nombreVendedor(form.seller_id)} · pago {nombrePago(cat?.pagos, form.payment_id)}</p>
                </>
              )}
              {usaDS && <p style={lineaResumen}>Comprobante DS: {nombreDoc(cat?.documentos_ds, form.ds_document_id)} · pago {nombrePago(cat?.pagos_ds, form.ds_payment_id)}</p>}
              {!listo && <p style={{ ...lineaResumen, color: C.ambar }}>Falta: {faltantes.join(', ')}.</p>}
            </div>
          </div>
          <div className="flex items-center" style={{ gap: 6, flexShrink: 0 }}>
            <button onClick={() => setModeloAbierto(true)} style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: C.text, background: 'rgba(255,255,255,0.06)', border: `1px solid ${C.borde}`, borderRadius: 8, padding: '7px 11px', cursor: 'pointer' }}>Editar</button>
            <button onClick={eliminarModelo} disabled={!!form.activo || guardando} title={form.activo ? 'Pausá la facturación primero' : undefined}
              style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: form.activo ? C.tenue : C.rojo, background: 'transparent', border: `1px solid ${form.activo ? C.bordeSuave : 'rgba(248,113,113,0.35)'}`, borderRadius: 8, padding: '7px 11px', cursor: form.activo ? 'not-allowed' : 'pointer', opacity: form.activo ? 0.6 : 1 }}>
              Eliminar modelo
            </button>
          </div>
        </div>
        {form.activo && <p style={{ fontSize: 11, color: C.tenue, margin: '10px 0 0', lineHeight: 1.5 }}>Para eliminar el modelo, pausá primero la facturación con el botón de arriba.</p>}
      </div>
    </Seccion>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: 'rgba(4,5,5,0.78)' }} onClick={onCerrar}>
      <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 760, maxHeight: '94vh', display: 'flex', flexDirection: 'column', background: C.fondo, border: `1px solid ${C.borde}`, borderRadius: 16, overflow: 'hidden', fontFamily: FONT }}>
        <div className="flex items-start justify-between" style={{ gap: 12, padding: '18px 24px 14px', borderBottom: `1px solid ${C.bordeSuave}` }}>
          <div>
            <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: C.sub, margin: 0 }}>CONFIGURACIÓN</p>
            <h3 style={{ fontSize: 17, fontWeight: 800, color: C.text, margin: '3px 0 0', letterSpacing: '-0.3px' }}>Facturación automática con Siigo</h3>
            <p style={{ fontSize: 12, color: C.sub, margin: '3px 0 0', lineHeight: 1.5 }}>Apenas una operación se completa, se emite el documento en tu Siigo con los datos de la operación. Lincoin no factura nada por vos: opera tu cuenta.</p>
          </div>
          <button onClick={onCerrar} style={{ color: C.sub, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer' }} className="hover:text-[#F4F4F2] transition-colors"><X size={18} /></button>
        </div>

        <div style={{ overflowY: 'auto', padding: '6px 24px 22px' }}>
          {cargando ? <p style={{ fontSize: 13, color: C.sub, padding: '20px 0' }}>Leyendo la configuración…</p> : (
            <>
              {/* Empresas que facturan */}
              <div style={{ marginTop: 14 }}>
                <div className="flex items-center justify-between flex-wrap" style={{ gap: 8 }}>
                  <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: 0 }}>EMPRESAS QUE FACTURAN</p>
                  {!editEmp && emisoras.length < 6 && (
                    <button onClick={() => setEditEmp({ id: null, nombre: '', nit: '', cuentas: [], guardando: false, error: null })}
                      style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: C.text, background: 'transparent', border: `1px solid ${C.borde}`, borderRadius: 8, padding: '6px 10px', cursor: 'pointer' }}>
                      + Agregar empresa
                    </button>
                  )}
                </div>
                {!variasEmpresas && !editEmp && (
                  <p style={{ fontSize: 11.5, color: C.tenue, margin: '6px 0 0', lineHeight: 1.5 }}>
                    Si alguna de tus cuentas es de otra empresa (otro NIT, otro Siigo), agregala y elegí sus cuentas: las operaciones de esas cuentas se facturan desde el Siigo de esa empresa.
                  </p>
                )}
                {variasEmpresas && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, marginTop: 10 }}>
                    {emisoras.map((e, i) => {
                      const sel = e.id === emisora;
                      return (
                        <button key={e.id} onClick={() => cambiarEmisora(e.id)}
                          style={{ fontFamily: FONT, textAlign: 'left', padding: '10px 12px', borderRadius: 11, cursor: sel ? 'default' : 'pointer', background: sel ? 'rgba(255,255,255,0.05)' : 'transparent', border: `1px solid ${sel ? 'rgba(244,244,242,0.45)' : C.borde}` }}>
                          <span className="flex items-center" style={{ gap: 7, fontSize: 13, fontWeight: 700, color: C.text }}>
                            <span style={{ width: 7, height: 7, borderRadius: '50%', flexShrink: 0, background: e.activo ? C.verde : 'rgba(255,255,255,0.18)' }} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Empresa {i + 1} · {e.nombre}</span>
                          </span>
                          <span style={{ display: 'block', fontSize: 11, color: C.sub, marginTop: 4, lineHeight: 1.45 }}>
                            {e.nit ? `NIT ${e.nit} · ` : ''}{e.cuentas.length ? nombreCuentas(e.cuentas) : 'Sin cuentas: no factura nada'}
                          </span>
                          <span style={{ display: 'block', fontSize: 10.5, color: C.tenue, marginTop: 3 }}>
                            {e.activo ? 'Activa' : 'Pausada'}{e.conectada ? '' : ' · Siigo sin conectar'}
                          </span>
                          {/* Qué hace tocarla, a la vista: el dueño no se dio cuenta
                              de que la tarjeta de la empresa 2 abría su Siigo y
                              creyó que solo la 1 se podía conectar (20 nov). */}
                          <span style={{ display: 'inline-block', marginTop: 8, fontSize: 11.5, fontWeight: 700, color: sel ? C.sub : (e.conectada ? C.text : C.verde) }}>
                            {sel ? 'Configurando esta empresa ↓' : e.conectada ? 'Abrir su configuración →' : 'Conectar su Siigo →'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {variasEmpresas && empActual && !editEmp && (
                  <div className="flex items-center flex-wrap" style={{ gap: 12, marginTop: 8 }}>
                    <span style={{ fontSize: 11.5, color: C.sub }}>Estás configurando <strong style={{ color: C.text }}>{empActual.nombre}</strong>: todo lo de abajo es de su Siigo.</span>
                    <button onClick={() => setEditEmp({ id: empActual.id, nombre: empActual.nombre, nit: empActual.nit ?? '', cuentas: empActual.cuentas, guardando: false, error: null })}
                      style={{ fontFamily: FONT, fontSize: 11.5, fontWeight: 700, color: C.sub, background: 'none', border: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' }}>
                      {empActual.principal ? 'Cambiar nombre o NIT' : 'Editar nombre, NIT y cuentas'}
                    </button>
                    {!empActual.principal && (
                      <button onClick={() => quitarEmpresa(empActual)} disabled={empActual.activo} title={empActual.activo ? 'Pausala primero' : undefined}
                        style={{ fontFamily: FONT, fontSize: 11.5, fontWeight: 700, color: empActual.activo ? C.tenue : C.rojo, background: 'none', border: 'none', padding: 0, cursor: empActual.activo ? 'not-allowed' : 'pointer', textDecoration: 'underline' }}>
                        Quitar empresa
                      </button>
                    )}
                  </div>
                )}
                {editEmp && (
                  <div style={{ marginTop: 10, padding: '12px 14px', borderRadius: 12, border: `1px solid ${C.borde}`, background: C.elevado }}>
                    <p style={{ fontSize: 13, fontWeight: 800, color: C.text, margin: '0 0 10px' }}>
                      {!editEmp.id ? 'Nueva empresa que factura' : editEmp.id === 'principal' ? 'Empresa 1' : 'Editar empresa'}
                    </p>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                      <Campo rot="NOMBRE O RAZÓN SOCIAL" ayuda={editEmp.id === 'principal' ? 'Vacío: se usa el nombre de tu cuenta.' : undefined}>
                        <input value={editEmp.nombre} onChange={ev => setEditEmp(e => e && { ...e, nombre: ev.target.value })} placeholder="Empresa S.A.S." style={entrada} />
                      </Campo>
                      <Campo rot="NIT (OPCIONAL)">
                        <input value={editEmp.nit} onChange={ev => setEditEmp(e => e && { ...e, nit: ev.target.value })} placeholder="900123456-7" inputMode="numeric" style={entrada} />
                      </Campo>
                    </div>
                    {editEmp.id === 'principal' ? (
                      <p style={{ fontSize: 11.5, color: C.sub, margin: '10px 0 0', lineHeight: 1.5 }}>
                        La empresa 1 factura las cuentas que no tenga otra empresa{empActual?.cuentas.length ? `: hoy ${nombreCuentas(empActual.cuentas)}` : ''}. Para pasarle una cuenta a otra empresa, editá esa empresa.
                      </p>
                    ) : (
                      <div style={{ marginTop: 12 }}>
                        <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '0 0 6px' }}>SUS CUENTAS</p>
                        <p style={{ fontSize: 11.5, color: C.tenue, margin: '0 0 8px', lineHeight: 1.5 }}>Las operaciones que pasen por estas cuentas se facturan desde el Siigo de esta empresa. Las facturas ya emitidas no cambian de empresa.</p>
                        <div style={{ display: 'grid', gap: 6 }}>
                          {Object.entries(cuentasFact).map(([k, nombre]) => {
                            const otra = duenaDe(k, editEmp.id);
                            const marcada = editEmp.cuentas.includes(k);
                            return (
                              <label key={k} className="flex items-center" style={{ gap: 9, fontSize: 13, color: otra ? C.tenue : C.text, cursor: otra ? 'not-allowed' : 'pointer' }}>
                                <input type="checkbox" checked={marcada} disabled={!!otra}
                                  onChange={ev => setEditEmp(e => e && { ...e, cuentas: ev.target.checked ? [...new Set([...e.cuentas, k])] : e.cuentas.filter(x => x !== k) })} />
                                <span>{nombre}{otra ? ` · la factura ${otra.nombre}` : ''}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {editEmp.error && <p style={{ fontSize: 12, color: C.rojo, margin: '10px 0 0', lineHeight: 1.5 }}>{editEmp.error}</p>}
                    <div className="flex items-center flex-wrap" style={{ gap: 8, marginTop: 12 }}>
                      <button onClick={guardarEmpresa} disabled={editEmp.guardando} className="lincoin-btn-white"
                        style={{ fontFamily: FONT, fontSize: 12.5, fontWeight: 700, padding: '8px 14px', borderRadius: 9, border: 'none', cursor: 'pointer', opacity: editEmp.guardando ? 0.5 : 1 }}>
                        {editEmp.guardando ? 'Guardando…' : !editEmp.id ? 'Crear empresa' : 'Guardar'}
                      </button>
                      <button onClick={() => setEditEmp(null)} disabled={editEmp.guardando} style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: C.sub, background: 'transparent', border: 'none', cursor: 'pointer' }}>Cancelar</button>
                    </div>
                  </div>
                )}
              </div>

              {/* Estado */}
              <div style={{ marginTop: 14, padding: '12px 14px', borderRadius: 12, border: `1px solid ${cfg?.activo ? 'rgba(74,222,128,0.35)' : C.borde}`, background: cfg?.activo ? 'rgba(74,222,128,0.06)' : 'transparent' }}>
                <div className="flex items-center justify-between flex-wrap" style={{ gap: 10 }}>
                  <div>
                    <p className="flex items-center" style={{ gap: 8, fontSize: 13.5, fontWeight: 700, color: C.text, margin: 0 }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: cfg?.activo ? C.verde : 'rgba(255,255,255,0.18)' }} />
                      {variasEmpresas && empActual
                        ? (cfg?.activo ? `${empActual.nombre}: activa` : `${empActual.nombre}: pausada, sus cuentas no emiten documento`)
                        : (cfg?.activo ? 'Activa: cada operación completada emite su documento' : 'Pausada: no se emite ningún documento')}
                    </p>
                    <p style={{ fontSize: 11.5, color: C.sub, margin: '4px 0 0' }}>
                      {cfg?.modelo === 'rotacion' ? 'Modelo: rotación de capital' : cfg?.modelo === 'psp' ? 'Modelo: PSP / pasarela' : cfg?.modelo === 'comision' ? 'Modelo: Comisión' : 'Sin modelo elegido'}
                      {variasEmpresas && empActual ? ` · ${empActual.cuentas.length ? nombreCuentas(empActual.cuentas) : 'sin cuentas'}` : ''}
                      {!variasEmpresas && cfg?.resumen && cfg.resumen.comprobantes > 0 ? ` · ${cfg.resumen.emitidas} emitidos · ${cfg.resumen.errores} con error` : ''}
                    </p>
                  </div>
                  <button onClick={() => guardar({ activo: !form.activo })} disabled={guardando || (!form.activo && !listo)}
                    title={!form.activo && !listo ? `Falta: ${faltantes.join(', ')}` : undefined}
                    style={{ fontFamily: FONT, fontSize: 12.5, fontWeight: 700, padding: '8px 14px', borderRadius: 9, cursor: 'pointer', border: 'none', opacity: (!form.activo && !listo) ? 0.5 : 1,
                      background: form.activo ? 'rgba(255,255,255,0.06)' : C.text, color: form.activo ? C.text : '#0A0A0A' }}>
                    {guardando ? '…' : form.activo ? 'Pausar' : 'Activar'}
                  </button>
                </div>
                {!form.activo && !listo && (
                  <p style={{ fontSize: 11.5, color: C.tenue, margin: '8px 0 0', lineHeight: 1.5 }}>Para activar falta: {faltantes.join(', ')}.</p>
                )}
                {cfg?.ultimo_error && <p style={{ fontSize: 11.5, color: cfg.ultimo_test_ok ? C.ambar : C.rojo, margin: '8px 0 0', lineHeight: 1.5, wordBreak: 'break-word' }}>{cfg.ultimo_error}</p>}
                {cfg?.ultimo_error && /access_key|username|invalid_value|401/i.test(cfg.ultimo_error) && !cfg.ultimo_test_ok && (
                  <p style={{ fontSize: 11.5, color: C.sub, margin: '6px 0 0', lineHeight: 1.55 }}>
                    Siigo no reconoce esa access key para ese usuario. No es la contraseña de Siigo Nube: es la clave que genera el
                    portal de clientes en «Generar credenciales API», para ese mismo correo. Generala de nuevo, pegala completa y
                    probá otra vez.
                  </p>
                )}
              </div>

              {/* 1. Credenciales: plegadas cuando ya conectaron */}
              <Seccion n="1" t={variasEmpresas && empActual ? `Cuenta de Siigo de ${empActual.nombre}` : 'Cuenta de Siigo'}>
                {conectado && !credAbiertas ? (
                  <div className="flex items-center justify-between flex-wrap" style={{ gap: 10, padding: '11px 14px', borderRadius: 12, border: `1px solid rgba(74,222,128,0.28)`, background: 'rgba(74,222,128,0.04)' }}>
                    <div>
                      <p className="flex items-center" style={{ gap: 8, fontSize: 13, fontWeight: 700, color: C.text, margin: 0 }}>
                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: C.verde }} />
                        Conectada como {cfg?.username}
                      </p>
                      <p style={{ fontSize: 11.5, color: C.sub, margin: '3px 0 0' }}>Última conexión {fecha(cfg?.ultimo_test_at)}{cat?.traido_at ? ` · catálogos del ${fecha(cat.traido_at)}` : ''}</p>
                    </div>
                    <div className="flex items-center" style={{ gap: 6 }}>
                      <button onClick={() => probar(true)} disabled={probando} style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: C.sub, background: 'transparent', border: `1px solid ${C.borde}`, borderRadius: 8, padding: '7px 11px', cursor: 'pointer', opacity: probando ? 0.5 : 1 }}>
                        {probando ? 'Actualizando…' : 'Actualizar catálogos'}
                      </button>
                      <button onClick={() => setCredAbiertas(true)} style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: C.sub, background: 'transparent', border: `1px solid ${C.borde}`, borderRadius: 8, padding: '7px 11px', cursor: 'pointer' }}>
                        Cambiar credenciales
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p style={{ fontSize: 12, color: C.sub, margin: '0 0 12px', lineHeight: 1.55 }}>
                      Se generan en el portal de clientes de Siigo, en «Generar credenciales API». El usuario es el correo de la cuenta; la access key es la clave que Siigo genera para la API (no la contraseña de entrar).
                    </p>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                      <Campo rot="USUARIO (CORREO)"><input value={form.username ?? ''} onChange={e => set('username', e.target.value)} placeholder="cuenta@empresa.com" autoComplete="off" style={entrada} /></Campo>
                      <Campo rot="ACCESS KEY" ayuda={cfg?.tieneAccessKey
                        ? `Hay una guardada${cfg.access_key_pista ? `: ${cfg.access_key_pista.largo} caracteres, empieza «${cfg.access_key_pista.inicio}…» y termina «…${cfg.access_key_pista.fin}»` : ''}. Dejá esto vacío para conservarla; escribí otra para reemplazarla.`
                        : 'No se muestra después de guardarla.'}>
                        <input type="password" value={accessKey} onChange={e => setAccessKey(e.target.value)} placeholder={cfg?.tieneAccessKey ? '••••••••••••' : 'Pegá la access key'} autoComplete="new-password" style={entrada} />
                      </Campo>
                      <Campo rot="PARTNER ID" ayuda="El nombre con que Siigo identifica la integración. Si no te dieron uno, dejá Lincoin.">
                        <input value={form.partner_id ?? ''} onChange={e => set('partner_id', e.target.value)} placeholder="Lincoin" style={entrada} />
                      </Campo>
                    </div>
                    <div className="flex items-center flex-wrap" style={{ gap: 8, marginTop: 12 }}>
                      <button onClick={() => probar(false)} disabled={probando || guardando || !credOk}
                        className="lincoin-btn-white" style={{ fontFamily: FONT, fontSize: 12.5, fontWeight: 700, padding: '9px 14px', borderRadius: 9, border: 'none', cursor: 'pointer', opacity: (probando || !credOk) ? 0.5 : 1 }}>
                        {probando ? 'Conectando con Siigo…' : 'Guardar y probar conexión'}
                      </button>
                      {conectado && <button onClick={() => setCredAbiertas(false)} style={{ fontFamily: FONT, fontSize: 12, fontWeight: 700, color: C.sub, background: 'transparent', border: 'none', cursor: 'pointer' }}>Cancelar</button>}
                      <span style={{ fontSize: 11.5, color: C.tenue }}>Trae de tu cuenta los productos, impuestos, comprobantes, vendedores y formas de pago.</span>
                    </div>
                  </>
                )}
              </Seccion>

              {!modeloAbierto && modelo ? resumenModelo : (<>
              {/* 2. Modelo */}
              <Seccion n="2" t="Tu modelo de negocio">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 10 }}>
                  {tarjetaModelo('rotacion', 'Rotación de capital',
                    'Recibís plata de terceros, la rotás y cobrás una comisión. Por cada entrada se emite una factura de venta con dos ítems que suman exacto lo recibido: el servicio para terceros (sin IVA) y tu comisión (con IVA).',
                    'Con 15.000.000 y 1 % de utilidad: terceros 14.850.000 · comisión 126.050,42 + IVA 23.949,58 · total 15.000.000.')}
                  {tarjetaModelo('psp', 'PSP / pasarela',
                    'Pago a terceros: la factura de mandato va al beneficiario, el mismo al que se le transfiere. Dos ítems: ingresos recibidos para terceros por el valor pagado (sin IVA) y tu comisión con el IVA incluido. Si el beneficiario es persona jurídica con NIT colombiano, la comisión lleva la retención en la fuente por comisiones (11 %) sobre su base.',
                    'Pago de 2.440.000 con 0,6 %: terceros 2.440.000 + comisión 12.302,52 + IVA 2.337,48 = 2.454.640. A una persona jurídica: retención 1.353,28.')}
                  {tarjetaModelo('comision', 'Comisión',
                    'Factura de mandato a nombre del ordenante, con dos ítems: ingresos recibidos para terceros por el valor transferido completo (sin IVA) y tu comisión aparte, con el IVA incluido en ella: base + IVA = comisión exacta.',
                    'Transferencia de 10.000.000 con 1 %: terceros 10.000.000 + comisión 84.033,61 + IVA 15.966,39 = 10.100.000.')}
                </div>
              </Seccion>

              {/* 3. Parámetros del modelo */}
              {modelo && (
                <Seccion n="3" t={modelo === 'rotacion' ? 'Cómo se arma la factura' : 'Cómo se arma la factura de comisión'}>
                  {!cat && <p style={{ fontSize: 12.5, color: C.ambar, margin: '0 0 12px' }}>Conectá la cuenta de Siigo primero: los ítems, impuestos y comprobantes se eligen de lo que devuelva tu Siigo.</p>}
                  <p style={{ fontSize: 12, color: C.sub, margin: '0 0 12px', lineHeight: 1.55 }}>
                    Los ítems son productos o servicios que creás en tu Siigo (Inventario → Productos). Acá solo se elige cuál es cuál.
                  </p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    {modelo === 'rotacion' && (
                      <Campo rot="TU UTILIDAD (%)" ayuda="Lo que ganás sobre lo que entra: 1, 0,5, 0,1…">
                        <input type="number" min={0} max={100} step={0.01} value={form.utilidad_pct ?? ''} onChange={e => set('utilidad_pct', e.target.value)} placeholder="1" inputMode="decimal" style={entrada} />
                      </Campo>
                    )}
                    {modelo === 'rotacion' && <div>
                      <Campo rot="ÍTEM · SERVICIO PARA TERCEROS" ayuda={cat?.fuentes?.productos?.motivo ?? `El producto de Siigo para el dinero de terceros. Tiene que estar SIN IVA en Siigo.${cat ? ` ${productos.length} productos traídos el ${fecha(cat.traido_at)}; si creaste uno nuevo, dale a «Actualizar catálogos».` : ''}`}>
                        {select('item_terceros', productos, 'Siigo no devolvió productos')}
                      </Campo>
                      {ivaTerceros && (
                        <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>
                          Este ítem tiene {ivaTerceros.name || 'IVA'} {ivaTerceros.percentage} % en Siigo, y el servicio para terceros va sin IVA. Si se usa así, la factura sale con IVA sobre todo el monto. Elegí otro ítem o quitale el impuesto en Siigo.
                        </p>
                      )}
                      {prodTerceros && prodTerceros.active === false && (
                        <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este ítem está inactivo en Siigo. Activalo allá o elegí otro.</p>
                      )}
                      {prodTerceros && !ivaTerceros && prodTerceros.active !== false && (
                        <p style={{ fontSize: 11.5, color: C.verde, margin: '6px 0 0', lineHeight: 1.5 }}>Sin IVA en Siigo, activo. Correcto.</p>
                      )}
                    </div>}
                    {modelo === 'rotacion' && (
                      <>
                        <div>
                          <Campo rot="ÍTEM · COMISIÓN" ayuda="El producto de Siigo para tu comisión. Tiene que tener IVA en Siigo.">
                            {select('item_comision', productos, 'Siigo no devolvió productos')}
                          </Campo>
                          {ivaComisionProd && (
                            <p style={{ fontSize: 11.5, color: C.verde, margin: '6px 0 0', lineHeight: 1.5 }}>
                              Con {ivaComisionProd.name || 'IVA'} {ivaComisionProd.percentage} % en Siigo. Con esa tarifa se calcula la base: base + IVA = utilidad.
                            </p>
                          )}
                          {prodComision && !ivaComisionProd && notaSinIva(prodComision)}
                          {prodComision && prodComision.active === false && (
                            <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este ítem está inactivo en Siigo. Activalo allá o elegí otro.</p>
                          )}
                        </div>
                        {prodComision && !ivaComisionProd && (
                          <Campo rot="IVA DE LA COMISIÓN" ayuda={cat?.fuentes?.impuestos?.motivo ?? 'Solo porque el ítem no trae IVA desde Siigo. Se manda en la línea de la factura.'}>
                            {select('iva_tax_id', impuestos.map((t: any) => ({ v: t.id, t: `${t.name}${t.percentage ? ` · ${t.percentage} %` : ''}` })), 'Siigo no devolvió impuestos')}
                          </Campo>
                        )}
                      </>
                    )}
                  </div>

                  {/* Lo que Siigo devolvió, tal cual. "No me sale el ítem"
                      se resuelve mirando esta lista, no adivinando. */}
                  {cat && (
                    <details style={{ marginTop: 10 }}>
                      <summary style={{ fontSize: 11.5, color: C.sub, cursor: 'pointer' }}>
                        Ver los {productos.length} productos que devolvió Siigo
                        {cat.fuentes?.productos ? ` (HTTP ${cat.fuentes.productos.status}${cat.fuentes.productos.ok ? '' : ` · ${cat.fuentes.productos.motivo}`})` : ''}
                      </summary>
                      <div style={{ marginTop: 8, maxHeight: 220, overflowY: 'auto', border: `1px solid ${C.bordeSuave}`, borderRadius: 10 }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                          <thead>
                            <tr>{['CÓDIGO', 'NOMBRE', 'TIPO', 'IMPUESTOS', 'CLASIFICACIÓN', 'ESTADO'].map(h => <th key={h} style={{ textAlign: 'left', padding: '7px 10px', fontSize: 10, letterSpacing: '1px', color: C.sub, borderBottom: `1px solid ${C.bordeSuave}` }}>{h}</th>)}</tr>
                          </thead>
                          <tbody>
                            {(cat.productos ?? []).map((p: any) => (
                              <tr key={p.code}>
                                <td style={{ padding: '6px 10px', fontFamily: 'ui-monospace, monospace', color: C.text }}>{p.code}</td>
                                <td style={{ padding: '6px 10px', color: C.text }}>{p.name}</td>
                                <td style={{ padding: '6px 10px', color: C.sub }}>{p.type ?? '—'}</td>
                                <td style={{ padding: '6px 10px', color: C.sub }}>{(p.taxes ?? []).length ? (p.taxes ?? []).map((t: any) => `${t.name}${t.percentage ? ` ${t.percentage} %` : ''}`).join(', ') : 'sin impuestos'}</td>
                                <td style={{ padding: '6px 10px', color: C.sub }}>{p.tax_classification ?? '—'}</td>
                                <td style={{ padding: '6px 10px', color: p.active === false ? C.ambar : C.sub }}>{p.active === false ? 'inactivo' : 'activo'}</td>
                              </tr>
                            ))}
                            {!(cat.productos ?? []).length && <tr><td colSpan={6} style={{ padding: '8px 10px', color: C.tenue }}>Siigo no devolvió ningún producto.</td></tr>}
                          </tbody>
                        </table>
                      </div>
                      <p style={{ fontSize: 11, color: C.tenue, margin: '6px 0 0', lineHeight: 1.5 }}>
                        Si el que creaste no está acá, Siigo no lo está entregando por su API: revisá en Siigo que esté activo y guardado como producto o servicio, no como borrador.
                      </p>
                    </details>
                  )}

                  {/* Qué entradas facturan (rotación) */}
                  {modelo === 'rotacion' && (
                    <>
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '16px 0 8px' }}>QUÉ ENTRADAS FACTURAN</p>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
                        {ENTRADAS.filter(k => k in disparadores).map(k => (
                          <label key={k} className="flex items-center" style={{ gap: 9, cursor: 'pointer' }}>
                            <input type="checkbox" checked={ops.includes(k)} onChange={e => toggleOp(k, e.target.checked)} style={{ width: 15, height: 15, accentColor: C.verde }} />
                            <span style={{ fontSize: 13, color: C.text }}>{disparadores[k]}</span>
                          </label>
                        ))}
                      </div>
                    </>
                  )}

                  {/* Envíos, por motivo. En PSP es lo central; en rotación,
                      opcional: un envío puede necesitar documento soporte. */}
                  {modelo === 'rotacion' && (<>
                  <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '16px 0 4px' }}>ENVÍOS: DOCUMENTO SOPORTE SEGÚN EL MOTIVO (OPCIONAL)</p>
                  <p style={{ fontSize: 12, color: C.sub, margin: '0 0 10px', lineHeight: 1.55 }}>
                    Al confirmar cada envío se pregunta el motivo, y se le manda al banco con la orden. Acá decidís, motivo por motivo, si sale documento soporte o factura de venta al beneficiario por el monto total, y con qué ítem de tu Siigo.
                  </p>
                  {tablaMotivos}
                  </>)}

                  {/* Comisión y PSP: qué envíos la cobran. */}
                  {mandato && (
                    <>
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '16px 0 8px' }}>QUÉ ENVÍOS COBRAN COMISIÓN</p>
                      <p style={{ fontSize: 11.5, color: C.sub, margin: '-4px 0 8px', lineHeight: 1.5 }}>Solo los envíos se facturan. Los cargues y depósitos no generan factura en este modelo.</p>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
                        {SALIDAS.filter(k => k in disparadores).map(k => (
                          <label key={k} className="flex items-center" style={{ gap: 9, cursor: 'pointer' }}>
                            <input type="checkbox" checked={ops.includes(k)} onChange={e => toggleOp(k, e.target.checked)} style={{ width: 15, height: 15, accentColor: C.verde }} />
                            <span style={{ fontSize: 13, color: C.text }}>{disparadores[k]}</span>
                          </label>
                        ))}
                      </div>
                    </>
                  )}

                  {/* PSP: la factura de comisión por cada depósito. Es a mano
                      (hay que elegir el cliente), pero el porcentaje, el ítem
                      y el comprobante se dejan listos acá. */}
                  {mandato && (
                    <>
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '18px 0 4px' }}>FACTURA DE COMISIÓN POR ENVÍO (AUTOMÁTICA)</p>
                      <p style={{ fontSize: 12, color: C.sub, margin: '0 0 10px', lineHeight: 1.55 }}>
                        Cada envío completado de los tipos marcados emite una factura de mandato a nombre {modelo === 'psp' ? <>del <b style={{ color: C.text }}>beneficiario</b> (a quien se le transfiere, con su cédula o NIT)</> : <>del <b style={{ color: C.text }}>ordenante</b></>}, con dos ítems: <b style={{ color: C.text }}>ingresos recibidos para terceros</b> por el <b style={{ color: C.text }}>valor transferido completo</b> (sin IVA, la línea va sin impuestos) y tu <b style={{ color: C.text }}>comisión con el IVA incluido</b>, aparte. 10.000.000 con 1 %: terceros 10.000.000 + comisión 84.033,61 + IVA 15.966,39 = 10.100.000. Si una factura debe ir a otro cliente o con otro porcentaje, se emite a mano desde el movimiento.
                        {modelo === 'psp' && <> Si el beneficiario es <b style={{ color: C.text }}>persona jurídica con NIT colombiano</b>, la comisión lleva además la <b style={{ color: C.text }}>retención en la fuente por comisiones (11 %)</b>, solo sobre la base de la comisión (nunca sobre los terceros). A una persona natural o del exterior, sin retención.</>}
                      </p>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                        {mandato && (
                          <div>
                            <Campo rot="ÍTEM · INGRESOS RECIBIDOS PARA TERCEROS" ayuda="El producto de Siigo para el dinero del mandante. Tiene que estar SIN IVA en Siigo.">
                              {select('item_terceros', productos, 'Siigo no devolvió productos')}
                            </Campo>
                            {ivaTerceros && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este ítem tiene {ivaTerceros.name || 'IVA'} {ivaTerceros.percentage} % en Siigo y los ingresos para terceros van sin IVA. Elegí otro o quitale el impuesto en Siigo.</p>}
                            {prodTerceros && !ivaTerceros && prodTerceros.active !== false && <p style={{ fontSize: 11.5, color: C.verde, margin: '6px 0 0', lineHeight: 1.5 }}>Sin IVA en Siigo, activo. Correcto.</p>}
                          </div>
                        )}
                        <Campo rot="COMISIÓN POR ENVÍO (%)" ayuda="Porcentaje sobre el monto de cada envío, IVA incluido: 1, 0,6, 0,1…">
                          <input type="number" min={0} max={100} step={0.01} value={form.utilidad_pct ?? ''} onChange={e => set('utilidad_pct', e.target.value)} placeholder="0,6" inputMode="decimal" style={entrada} />
                        </Campo>
                        <div>
                          <Campo rot="ÍTEM · COMISIÓN" ayuda="El producto de Siigo para tu comisión. Tiene que tener IVA en Siigo.">
                            {select('item_comision', productos, 'Siigo no devolvió productos')}
                          </Campo>
                          {ivaComisionProd && <p style={{ fontSize: 11.5, color: C.verde, margin: '6px 0 0', lineHeight: 1.5 }}>Con {ivaComisionProd.name || 'IVA'} {ivaComisionProd.percentage} % en Siigo. Con esa tarifa se calcula la base: base + IVA = comisión.</p>}
                          {prodComision && !ivaComisionProd && notaSinIva(prodComision)}
                          {prodComision && prodComision.active === false && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este ítem está inactivo en Siigo.</p>}
                        </div>
                        {prodComision && !ivaComisionProd && (
                          <Campo rot="IVA DE LA COMISIÓN" ayuda="Solo porque el ítem no trae IVA desde Siigo.">
                            {select('iva_tax_id', impuestos.map((t: any) => ({ v: t.id, t: `${t.name}${t.percentage ? ` · ${t.percentage} %` : ''}` })), 'Siigo no devolvió impuestos')}
                          </Campo>
                        )}
                      </div>
                      {utilidad > 0 && (
                        <div style={{ marginTop: 12, padding: '10px 14px', borderRadius: 12, border: `1px solid ${C.bordeSuave}`, background: C.elevado }}>
                          {(() => {
                            const M = 10_000_000; const com = r2(M * utilidad / 100); const b = r2(com / (1 + tarifa)); const iv = r2(b * tarifa);
                            if (mandato) return (
                              <p style={{ fontSize: 12.5, color: C.text, margin: 0, lineHeight: 1.6 }}>
                                Envío de {fmtCop(M)} · comisión {utilidad} % = <b>{fmtCop(com)}</b>: {nombreProducto(form.item_terceros) || 'ingresos para terceros'} {fmtCop(M)} (sin IVA) + {nombreProducto(form.item_comision) || 'comisión'} {fmtCop(b)} + {iva ? `${iva.name || 'IVA'} ${iva.percentage} %` : 'IVA'} {fmtCop(iv)} = <b style={{ color: C.verde }}>{fmtCop(r2(M + b + iv))}</b>.
                                {modelo === 'psp' && (retencion
                                  ? <> A una persona jurídica con NIT colombiano: {retencion.name || 'retención'} {retencion.percentage} % sobre {fmtCop(b)} = <b>{fmtCop(r2(b * retencion.percentage / 100))}</b>; neto a pagar {fmtCop(r2(M + b + iv - r2(b * retencion.percentage / 100)))}.</>
                                  : <span style={{ color: C.ambar }}> La retención «Retefuente comisiones 11 %» no está en el catálogo de Siigo guardado: «Actualizar catálogos» antes de facturar a personas jurídicas.</span>)}
                                {!iva && <span style={{ color: C.ambar }}> Sin IVA en el ítem de comisión: la comisión saldría sin impuesto.</span>}
                              </p>
                            );
                            return (
                              <p style={{ fontSize: 12.5, color: C.text, margin: 0, lineHeight: 1.6 }}>
                                Depósito de {fmtCop(M)} · comisión {utilidad} % = <b>{fmtCop(com)}</b>: {nombreProducto(form.item_comision) || 'comisión'} {fmtCop(b)} + {iva ? `${iva.name || 'IVA'} ${iva.percentage} %` : 'IVA'} {fmtCop(iv)} = <b style={{ color: r2(b + iv) === com ? C.verde : C.ambar }}>{fmtCop(r2(b + iv))}</b>.
                                {!iva && <span style={{ color: C.ambar }}> Sin IVA en el ítem: la factura saldría sin impuesto.</span>}
                              </p>
                            );
                          })()}
                        </div>
                      )}
                    </>
                  )}

                  {/* Comisión: los ordenantes (a quién se factura cada envío). */}
                  {modelo === 'comision' && (
                    <>
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '18px 0 4px' }}>ORDENANTES</p>
                      <p style={{ fontSize: 12, color: C.sub, margin: '0 0 10px', lineHeight: 1.55 }}>
                        El ordenante es el cliente por cuenta de quien haces el pago. Al hacer cada transferencia se pregunta el ordenante, y la factura de la comisión sale a su nombre. Los depósitos no se facturan.
                      </p>
                      <div style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
                        {ordenantes.map(o => (
                          <div key={o.id} className="flex items-center justify-between" style={{ gap: 10, padding: '9px 12px', borderRadius: 10, border: `1px solid ${C.bordeSuave}` }}>
                            <span style={{ minWidth: 0 }}>
                              <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: C.text }}>{o.nombre}</span>
                              <span style={{ display: 'block', fontSize: 11.5, color: C.sub }}>{o.docTipo} {o.doc}{o.correo ? ` · ${o.correo}` : ''}</span>
                              {/* La misma empresa: sirve para marcar los pagos
                                  propios, que no se facturan (una empresa no
                                  se factura a sí misma). */}
                              {nitPropio.length >= 6 && baseDocOrd(o.doc) === nitPropio && <span style={{ display: 'block', fontSize: 11.5, color: C.ambar, marginTop: 2 }}>Es tu empresa: los envíos con este ordenante son pagos propios y no se facturan.</span>}
                            </span>
                            <button onClick={() => quitarOrdenante(o.id)} style={{ fontFamily: FONT, fontSize: 11.5, fontWeight: 700, color: C.rojo, background: 'transparent', border: '1px solid rgba(248,113,113,0.35)', borderRadius: 7, padding: '5px 10px', cursor: 'pointer' }}>Quitar</button>
                          </div>
                        ))}
                        {!ordenantes.length && <p style={{ fontSize: 12, color: C.ambar, margin: 0 }}>Todavía no hay ordenantes. Agrega al menos uno.</p>}
                      </div>
                      {/* Buscador conectado a Siigo: el ordenante ya es cliente allá. */}
                      <form onSubmit={buscarEnSiigo} className="flex items-end flex-wrap" style={{ gap: 8 }}>
                        <div style={{ flex: '1 1 260px' }}>
                          <Campo rot="BUSCAR CLIENTE EN SIIGO">
                            <input value={busqOrd.q} onChange={e => setBusqOrd(b => ({ ...b, q: e.target.value }))} placeholder="Nombre, razón social o NIT / cédula" style={entrada} />
                          </Campo>
                        </div>
                        <button type="submit" disabled={busqOrd.cargando || busqOrd.q.trim().length < 2 || !cat} className="lincoin-btn-white" style={{ fontFamily: FONT, fontSize: 12.5, fontWeight: 700, padding: '10px 14px', borderRadius: 9, border: 'none', cursor: 'pointer', opacity: (busqOrd.cargando || busqOrd.q.trim().length < 2 || !cat) ? 0.5 : 1 }}>
                          {busqOrd.cargando ? 'Buscando en Siigo…' : 'Buscar'}
                        </button>
                      </form>
                      {!cat && <p style={{ fontSize: 11.5, color: C.tenue, margin: '6px 0 0' }}>Conecta la cuenta de Siigo para buscar sus clientes.</p>}
                      {busqOrd.error && <p style={{ fontSize: 12, color: C.rojo, margin: '6px 0 0' }}>{busqOrd.error}</p>}
                      {busqOrd.resultados && (
                        <div style={{ marginTop: 8, maxHeight: 240, overflowY: 'auto', border: `1px solid ${C.bordeSuave}`, borderRadius: 10 }}>
                          {busqOrd.resultados.length === 0 && <p style={{ fontSize: 12, color: C.tenue, margin: 0, padding: '10px 12px' }}>Siigo no devolvió clientes con «{busqOrd.q}». Agrégalo a mano abajo.</p>}
                          {busqOrd.resultados.map((c: any) => {
                            const doc = String(c.identification ?? '').replace(/\D/g, '');
                            const ya = ordenantes.some(o => o.doc === doc || o.doc.slice(0, 9) === doc);
                            return (
                              <div key={`${c.id ?? doc}`} className="flex items-center justify-between" style={{ gap: 10, padding: '9px 12px', borderBottom: `1px solid ${C.bordeSuave}` }}>
                                <span style={{ minWidth: 0 }}>
                                  <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: C.text }}>{c.comercial || c.nombre}</span>
                                  <span style={{ display: 'block', fontSize: 11.5, color: C.sub }}>{c.esEmpresa ? 'NIT' : 'CC'} {doc}{c.comercial && c.nombre && c.comercial !== c.nombre ? ` · ${c.nombre}` : ''}{c.activo === false ? ' · inactivo en Siigo' : ''}</span>
                                </span>
                                <button onClick={() => agregarDesdeSiigo(c)} disabled={ya} style={{ fontFamily: FONT, fontSize: 11.5, fontWeight: 700, color: ya ? C.tenue : C.text, background: 'rgba(255,255,255,0.06)', border: `1px solid ${C.borde}`, borderRadius: 7, padding: '5px 10px', cursor: ya ? 'default' : 'pointer', flexShrink: 0 }}>{ya ? 'Agregado' : 'Agregar'}</button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '14px 0 6px' }}>O AGRÉGALO A MANO</p>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8, alignItems: 'end' }}>
                        <Campo rot="NOMBRE O RAZÓN SOCIAL"><input value={nuevoOrd.nombre} onChange={e => setNuevoOrd(o => ({ ...o, nombre: e.target.value, error: null }))} placeholder="Empresa S.A.S." style={entrada} /></Campo>
                        <Campo rot="TIPO">
                          <select value={nuevoOrd.docTipo} onChange={e => setNuevoOrd(o => ({ ...o, docTipo: e.target.value as Ordenante['docTipo'], error: null }))} style={selectEstilo}>
                            <option value="NIT">NIT</option><option value="CC">CC</option><option value="CE">CE</option><option value="PP">Pasaporte</option>
                          </select>
                        </Campo>
                        <Campo rot={nuevoOrd.docTipo === 'NIT' ? 'NIT (CON DV)' : 'NÚMERO'}><input value={nuevoOrd.doc} onChange={e => setNuevoOrd(o => ({ ...o, doc: e.target.value, error: null }))} placeholder={nuevoOrd.docTipo === 'NIT' ? '9001234567' : '1020304050'} inputMode="numeric" style={entrada} /></Campo>
                        <Campo rot="CORREO (OPCIONAL)"><input value={nuevoOrd.correo} onChange={e => setNuevoOrd(o => ({ ...o, correo: e.target.value }))} placeholder="facturas@empresa.com" style={entrada} /></Campo>
                        <button onClick={agregarOrdenante} disabled={nuevoOrd.guardando} className="lincoin-btn-white" style={{ fontFamily: FONT, fontSize: 12.5, fontWeight: 700, padding: '10px 14px', borderRadius: 9, border: 'none', cursor: 'pointer', opacity: nuevoOrd.guardando ? 0.6 : 1 }}>{nuevoOrd.guardando ? 'Guardando…' : 'Agregar ordenante'}</button>
                      </div>
                      {nuevoOrd.error && <p style={{ fontSize: 12, color: C.rojo, margin: '6px 0 0' }}>{nuevoOrd.error}</p>}
                    </>
                  )}

                  {/* Comprobantes de Siigo */}
                  {(modelo === 'rotacion' || modelo === 'psp' || modelo === 'comision') && (
                    <>
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '16px 0 8px' }}>{modelo === 'rotacion' ? 'COMPROBANTE DE LA FACTURA EN TU SIIGO' : 'COMPROBANTE DE LA FACTURA DE COMISIÓN EN TU SIIGO'}</p>
                      {!cat ? (
                        <p style={{ fontSize: 12.5, color: C.tenue, margin: 0 }}>Se eligen después de conectar.</p>
                      ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                          <div>
                            <Campo rot="TIPO DE COMPROBANTE (FV)" ayuda={cat.fuentes?.documentos?.motivo ?? undefined}>
                              {select('document_id', (cat.documentos ?? []).map((d: any) => ({ v: d.id, t: `${d.code ? d.code + ' · ' : ''}${d.name}${banderasDoc(d) ? ` · ${banderasDoc(d)}` : ''}` })), 'Siigo no devolvió tipos de factura')}
                            </Campo>
                            {/* Con «Enviar a la DIAN» encendido, Siigo rechaza un
                                comprobante que no es de factura electrónica
                                (document_settings · stamp.send). */}
                            {form.stamp && electronicaTxt(docFV) === 'no electrónica' && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este comprobante no es de factura electrónica en tu Siigo: con «Enviar la factura a la DIAN» encendido, Siigo la rechaza. Elige el comprobante de factura electrónica.</p>}
                            {docFV?.active === false && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este comprobante está inactivo en tu Siigo: no se puede facturar con él. Actívalo en Siigo Nube o elige otro.</p>}
                            {/* Mandato (PSP / Comisión): la línea de ingresos para
                                terceros va a nombre de quien recibió la plata
                                (items[].customer). Un comprobante sin «Manejar
                                terceros por ítem» hace que Siigo responda
                                document_settings · stamp.send. Si el catálogo no
                                trae el dato, solo se sugiere revisarlo. */}
                            {mandato && docFV && docFV.customer_by_item === false && <p style={{ fontSize: 11.5, color: C.ambar, margin: '6px 0 0', lineHeight: 1.5 }}>Este comprobante no tiene activo «Manejar terceros por ítem» en Siigo. Las facturas de mandato lo necesitan para poner la línea de ingresos para terceros a nombre de quien recibió la plata. Actívalo en Siigo Nube (Configuración → Comprobantes) y luego pulsa «Guardar y probar conexión» para actualizar.</p>}
                            {mandato && docFV && typeof docFV.customer_by_item !== 'boolean' && <p style={{ fontSize: 11.5, color: C.tenue, margin: '6px 0 0', lineHeight: 1.5 }}>Para facturas de mandato, verifica en Siigo que este comprobante tenga activo «Manejar terceros por ítem».</p>}
                          </div>
                          <Campo rot="VENDEDOR" ayuda={cat.fuentes?.vendedores?.motivo ?? undefined}>
                            {select('seller_id', (cat.vendedores ?? []).map((u: any) => ({ v: u.id, t: u.nombre })), 'Siigo no devolvió vendedores')}
                          </Campo>
                          <Campo rot="FORMA DE PAGO" ayuda={cat.fuentes?.pagos?.motivo ?? undefined}>
                            {select('payment_id', (cat.pagos ?? []).map((p: any) => ({ v: p.id, t: p.name })), 'Siigo no devolvió formas de pago')}
                          </Campo>
                        </div>
                      )}
                    </>
                  )}
                  {usaDS && (
                    <>
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '16px 0 8px' }}>COMPROBANTE DEL DOCUMENTO SOPORTE EN TU SIIGO</p>
                      {!cat ? (
                        <p style={{ fontSize: 12.5, color: C.tenue, margin: 0 }}>Se eligen después de conectar.</p>
                      ) : sinCatalogoDs ? (
                        <p style={{ fontSize: 12.5, color: C.ambar, margin: 0 }}>Los catálogos guardados son de antes de esta opción. Dale a «Actualizar catálogos» arriba para traer los comprobantes de documento soporte.</p>
                      ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                          <Campo rot="TIPO DE COMPROBANTE (DS)" ayuda={cat.fuentes?.documentos_ds?.motivo ?? 'El comprobante que en tu Siigo está configurado como documento soporte. Si no aparece, crealo en Siigo y actualizá los catálogos.'}>
                            {select('ds_document_id', (cat.documentos_ds ?? []).map((d: any) => ({ v: d.id, t: `${d.clase} · ${d.code ? d.code + ' · ' : ''}${d.name}` })), 'Siigo no devolvió comprobantes de documento soporte')}
                          </Campo>
                          <Campo rot="FORMA DE PAGO (DS)" ayuda={cat.fuentes?.pagos_ds?.motivo ?? undefined}>
                            {select('ds_payment_id', (cat.pagos_ds ?? []).map((p: any) => ({ v: p.id, t: p.name })), 'Siigo no devolvió formas de pago de compra')}
                          </Campo>
                        </div>
                      )}
                      {/* Lo que Siigo devolvió, tal cual: para saber qué
                          comprobante se está mandando cuando Siigo dice que
                          el id no sirve. */}
                      {cat && Array.isArray(cat.documentos_ds) && (
                        <details style={{ marginTop: 10 }}>
                          <summary style={{ fontSize: 11.5, color: C.sub, cursor: 'pointer' }}>
                            Ver los {cat.documentos_ds.length} comprobantes de compra / documento soporte que devolvió Siigo
                            {cat.fuentes?.documentos_ds ? ` (HTTP ${cat.fuentes.documentos_ds.status}${cat.fuentes.documentos_ds.ok ? '' : ` · ${cat.fuentes.documentos_ds.motivo}`})` : ''}
                          </summary>
                          <div style={{ marginTop: 8, maxHeight: 220, overflowY: 'auto', border: `1px solid ${C.bordeSuave}`, borderRadius: 10 }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                              <thead>
                                <tr>{['CLASE', 'ID', 'CÓDIGO', 'NOMBRE', 'ELECTRÓNICO'].map(h => <th key={h} style={{ textAlign: 'left', padding: '7px 10px', fontSize: 10, letterSpacing: '1px', color: C.sub, borderBottom: `1px solid ${C.bordeSuave}` }}>{h}</th>)}</tr>
                              </thead>
                              <tbody>
                                {cat.documentos_ds.map((d: any) => (
                                  <tr key={`${d.clase}-${d.id}`} style={{ background: String(d.id) === String(form.ds_document_id) ? 'rgba(74,222,128,0.06)' : 'transparent' }}>
                                    <td style={{ padding: '6px 10px', color: C.text }}>{d.clase}</td>
                                    <td style={{ padding: '6px 10px', fontFamily: 'ui-monospace, monospace', color: C.text }}>{d.id}</td>
                                    <td style={{ padding: '6px 10px', fontFamily: 'ui-monospace, monospace', color: C.text }}>{d.code ?? '—'}</td>
                                    <td style={{ padding: '6px 10px', color: C.text }}>{d.name}</td>
                                    <td style={{ padding: '6px 10px', color: C.sub }}>{d.electronic == null ? '—' : String(d.electronic)}</td>
                                  </tr>
                                ))}
                                {!cat.documentos_ds.length && <tr><td colSpan={5} style={{ padding: '8px 10px', color: C.tenue }}>Siigo no devolvió ninguno.</td></tr>}
                              </tbody>
                            </table>
                          </div>
                          <p style={{ fontSize: 11, color: C.tenue, margin: '6px 0 0', lineHeight: 1.5 }}>
                            El documento soporte sale por el endpoint de compras de Siigo. Si Siigo dice que el id no es válido, probá con el otro comprobante de la lista y volvé a emitir.
                          </p>
                        </details>
                      )}
                    </>
                  )}

                  {/* Descripciones (opcional) */}
                  <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '16px 0 8px' }}>DESCRIPCIÓN DE CADA ÍTEM (OPCIONAL)</p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    <Campo rot="SERVICIO PARA TERCEROS" ayuda="Podés usar {contraparte}, {numero}, {monto}, {fecha}, {tipo}.">
                      <input value={form.desc_terceros ?? ''} onChange={e => set('desc_terceros', e.target.value)} placeholder="Servicio para terceros · {contraparte} · Comprobante Lincoin {numero}" style={entrada} />
                    </Campo>
                    {modelo === 'rotacion' && (
                      <Campo rot="COMISIÓN" ayuda="También {utilidad}, el porcentaje.">
                        <input value={form.desc_comision ?? ''} onChange={e => set('desc_comision', e.target.value)} placeholder="Comisión {utilidad} % · Comprobante Lincoin {numero}" style={entrada} />
                      </Campo>
                    )}
                  </div>

                  {/* Ejemplo */}
                  {ejemplo && (
                    <div style={{ marginTop: 16, padding: '12px 14px', borderRadius: 12, border: `1px solid ${C.bordeSuave}`, background: C.elevado }}>
                      <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', color: C.sub, margin: '0 0 8px' }}>
                        ASÍ QUEDA CON UNA OPERACIÓN DE {fmtCop(EJEMPLO)} COP{modelo === 'rotacion' ? ` Y ${utilidad || 0} % DE UTILIDAD` : (ejemplo as any).motivo ? ` · MOTIVO «${String((ejemplo as any).motivo).toUpperCase()}»` : ''}
                      </p>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                        <tbody>
                          {ejemplo.lineas.map((l, i) => (
                            <tr key={i}>
                              <td style={{ padding: '5px 0', color: C.text }}>{l.n}</td>
                              <td style={{ padding: '5px 0', textAlign: 'right', color: C.text, fontFamily: 'ui-monospace, monospace' }}>{fmtCop(l.v)}</td>
                              <td style={{ padding: '5px 0 5px 12px', textAlign: 'right', color: l.iva && l.n === (nombreProducto(form.item_terceros) || 'Servicio para terceros') ? C.ambar : C.sub, fontFamily: 'ui-monospace, monospace', whiteSpace: 'nowrap' }}>{l.iva ? `${l.rotulo} · ${fmtCop(l.iva)}` : l.rotulo}</td>
                            </tr>
                          ))}
                          <tr>
                            <td style={{ padding: '7px 0 0', color: C.text, fontWeight: 800, borderTop: `1px solid ${C.bordeSuave}` }}>Total</td>
                            <td colSpan={2} style={{ padding: '7px 0 0', textAlign: 'right', fontWeight: 800, borderTop: `1px solid ${C.bordeSuave}`, fontFamily: 'ui-monospace, monospace', color: ejemplo.total === EJEMPLO ? C.verde : C.ambar }}>{fmtCop(ejemplo.total)}</td>
                          </tr>
                        </tbody>
                      </table>
                      {modelo === 'rotacion' && !(utilidad > 0) && <p style={{ fontSize: 11.5, color: C.ambar, margin: '8px 0 0' }}>Poné tu utilidad para ver la comisión.</p>}
                      {modelo === 'rotacion' && utilidad > 0 && !iva && <p style={{ fontSize: 11.5, color: C.ambar, margin: '8px 0 0' }}>La comisión va sin impuesto: el ítem no tiene IVA en Siigo y no elegiste uno.</p>}
                      {ivaTerceros && <p style={{ fontSize: 11.5, color: C.ambar, margin: '8px 0 0' }}>El total no cuadra con el monto porque el ítem de terceros tiene IVA en Siigo. Así saldría la factura; por eso no se puede activar con ese ítem.</p>}
                      {ejemplo.total === EJEMPLO && <p style={{ fontSize: 11.5, color: C.tenue, margin: '8px 0 0' }}>Los impuestos son los que cada ítem tiene en tu Siigo, no una etiqueta de acá.</p>}
                    </div>
                  )}
                </Seccion>
              )}

              {/* 4. A nombre de quién, y cuándo */}
              <Seccion n="4" t="A nombre de quién sale, DIAN y correo">
                <div style={{ padding: '11px 14px', borderRadius: 10, border: `1px solid ${C.bordeSuave}`, background: C.elevado, marginBottom: 12 }}>
                  <p style={{ fontSize: 12.5, color: C.text, margin: 0, lineHeight: 1.6 }}>
                    {modelo === 'rotacion' && motivosDS.length > 0 ? (
                      <><b>Documento soporte:</b> a nombre del <b>beneficiario del envío</b>, con el nombre y el documento con que se le envió. Nada se escribe a mano. </>
                    ) : null}
                    {modelo === 'psp' ? (
                      <><b>Factura de mandato:</b> a nombre del <b>beneficiario del envío</b>, con la cédula o el NIT con que se le envió. Nada se escribe a mano. </>
                    ) : null}
                    {modelo === 'comision' ? (
                      <><b>Factura de mandato:</b> a nombre del <b>ordenante</b> que se elige al hacer cada envío. </>
                    ) : null}
                    {modelo === 'rotacion' ? (
                      <><b>Factura de venta:</b> a nombre de <b>quien pagó</b>, con el documento que trae la operación. </>
                    ) : null}
                    <b>Solo se emite cuando la operación queda Completada.</b> Una operación en proceso, rechazada o devuelta no genera nada.
                  </p>
                </div>
                {modelo === 'rotacion' && (
                  <>
                    <p style={{ fontSize: 12, color: C.sub, margin: '0 0 10px', lineHeight: 1.55 }}>
                      Un depósito puede llegar sin el documento de quien pagó. Solo en ese caso la factura sale a este cliente por defecto.
                    </p>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                      <Campo rot="NIT DEL CLIENTE POR DEFECTO" ayuda="222222222222 es consumidor final.">
                        <input value={form.cliente_default_nit ?? ''} onChange={e => set('cliente_default_nit', e.target.value.replace(/\D/g, ''))} inputMode="numeric" style={entrada} />
                      </Campo>
                      <Campo rot="NOMBRE DEL CLIENTE POR DEFECTO">
                        <input value={form.cliente_default_nombre ?? ''} onChange={e => set('cliente_default_nombre', e.target.value)} style={entrada} />
                      </Campo>
                    </div>
                  </>
                )}
                <p style={{ fontSize: 12, color: C.sub, margin: '0 0 10px', lineHeight: 1.55 }}>
                  Si el tercero no existe en tu Siigo, se crea con el nombre y el documento de la operación. No hay nada que activar.
                  La ciudad sale de la ficha del beneficiario o, si no la tiene, del lugar donde se expidió su cédula (Registraduría).
                </p>
                <div style={{ marginTop: 4 }}>
                  <Campo rot="CIUDAD PARA CÉDULAS EXPEDIDAS EN EL EXTERIOR" ayuda="Una cédula expedida en un consulado no da un municipio colombiano. En esos casos el tercero va con esta ciudad, y en la dirección queda escrito dónde se expidió. Si no eliges ninguna, se usa la ciudad de tu empresa (perfil) y, si tampoco está, Bogotá D.C.">
                    <select value={form.ciudad_exterior ?? ''} onChange={e => set('ciudad_exterior', e.target.value)} style={entrada}>
                      <option value="">La ciudad de mi empresa (o Bogotá D.C.)</option>
                      {MUNICIPIOS.map(m => <option key={m.codigo} value={m.codigo}>{m.nombre} · {m.deptoNombre}</option>)}
                    </select>
                  </Campo>
                </div>
                {(
                  <div style={{ display: 'grid', gap: 10, marginTop: 14 }}>
                    {chk('stamp', 'Enviar la factura a la DIAN (factura electrónica)', 'Apagado, Siigo la guarda sin validarla ante la DIAN.')}
                    {chk('mail', 'Que Siigo mande la factura por correo al cliente')}
                  </div>
                )}
                <div style={{ marginTop: 14 }}>
                  <Campo rot="OBSERVACIONES EN EL DOCUMENTO (OPCIONAL)">
                    <input value={form.observaciones ?? ''} onChange={e => set('observaciones', e.target.value)} placeholder="Se agrega el número del comprobante Lincoin automáticamente" style={entrada} />
                  </Campo>
                </div>
              </Seccion>
              </>)}

              {aviso && (
                <p style={{ fontSize: 12.5, color: aviso.ok ? C.verde : C.rojo, margin: '16px 0 0', lineHeight: 1.5, wordBreak: 'break-word' }}>{aviso.texto}</p>
              )}
              <div className="flex items-center justify-end flex-wrap" style={{ gap: 8, marginTop: 16 }}>
                <button onClick={onCerrar} style={{ fontFamily: FONT, fontSize: 13, fontWeight: 700, color: C.sub, background: 'transparent', border: `1px solid ${C.borde}`, borderRadius: 9, padding: '10px 16px', cursor: 'pointer' }}>Cerrar</button>
                <button onClick={() => guardar()} disabled={guardando} className="lincoin-btn-white" style={{ fontFamily: FONT, fontSize: 13, fontWeight: 700, padding: '10px 18px', borderRadius: 9, border: 'none', cursor: 'pointer', opacity: guardando ? 0.5 : 1 }}>
                  {guardando ? 'Guardando…' : 'Guardar'}
                </button>
              </div>
              <p style={{ fontSize: 11, color: C.tenue, margin: '14px 0 0', lineHeight: 1.55 }}>
                Cada documento queda ligado a su comprobante en la lista de movimientos, con el número que dio Siigo o el error textual si lo rechazó, y un botón para reintentar. Nada se emite dos veces: una operación, un documento.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
