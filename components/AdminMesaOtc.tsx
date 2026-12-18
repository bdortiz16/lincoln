import React, { useCallback, useEffect, useState } from 'react';
import { Wallet, RefreshCw, Check, Copy, ShieldCheck } from 'lucide-react';
import { llamarFuncion } from '../lib/edge';
import { pedirAdmin } from './adminApi';
import { AdminOtcSection } from './AdminOtcSection';

// ─────────────────────────────────────────────
// Mesa OTC — entrada propia del menú (11 dic, pedido del dueño: "colócala
// encima de Coinsenda"). Antes era una pestaña de Contabilidad.
//
// Arriba, el RECAUDO: la wallet TRON a la que el cliente manda los USDT, si
// se bloquea la tasa en Finity sin saldo (con cuántos dólares de menos para
// las comisiones) y si el cierre se paga solo cuando el envío llega a la red.
// Abajo, «Ajustes · Finity» (AdminOtcSection): la tasa, los puntos, el plazo
// para pagar y la comisión de cada cliente. Desde el 11 dic va directo a
// Finity, sin elegir riel: los cierres manuales se operan en Cierres OTC.
// Este bloque va compacto (pedido del dueño): campos en una fila y el porqué
// en una línea de ayuda.
//
// Guardar el recaudo pide el código de la app (admin-data otc_recaudo_set,
// ACCIONES_CON_CODIGO): es cambiar a dónde va la plata. Solo el dueño.
// ─────────────────────────────────────────────

// finitySinSaldo: si el servidor tiene habilitada la API de cierre sin saldo
// de Finity (otc-mesa FINITY_SIN_SALDO). Deshabilitada desde el 18 dic: la
// casilla y el descuento quedan apagados y se dice por qué.
type Recaudo = { wallet: string | null; cerrarSinSaldo: boolean; descuentoUsd: number; pagoAutomatico: boolean; canalPago: string; finitySinSaldo?: boolean };

const CANALES: { id: string; nombre: string }[] = [
  { id: 'COP_ACH', nombre: 'Finity · Cuenta 2' },
  { id: 'COP_BREB', nombre: 'Mouv · Cuenta 1' },
  { id: 'COP_C3', nombre: 'Coinsenda Jero · Cuenta 3' },
  { id: 'COP_C4', nombre: 'Coinsenda Kaupaloki · Cuenta 4' },
];
const esTron = (s: string) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s.trim());

// Casilla corta: el porqué largo va en el title (al pasar el mouse) y en la
// línea de ayuda de abajo, no repetido en cada una.
const Casilla: React.FC<{ on: boolean; onChange: (v: boolean) => void; titulo: string; detalle: string; deshabilitada?: boolean }> = ({ on, onChange, titulo, detalle, deshabilitada }) => (
  <label title={detalle} className={`inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-bold text-slate-800 ${deshabilitada ? 'opacity-50' : 'cursor-pointer'}`}>
    <input type="checkbox" className="accent-emerald-500" checked={on} disabled={deshabilitada} onChange={e => onChange(e.target.checked)} />
    {titulo}
  </label>
);

export const RecaudoMesa: React.FC<{ puedeEditar: boolean }> = ({ puedeEditar }) => {
  const [guardado, setGuardado] = useState<Recaudo | null>(null);
  const [f, setF] = useState<Recaudo | null>(null);
  const [descuento, setDescuento] = useState('5');
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [ordenes, setOrdenes] = useState<any[] | null>(null);
  const [ordenesMsg, setOrdenesMsg] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);

  const leer = useCallback(async () => {
    setCargando(true);
    const r = await llamarFuncion('otc-mesa', { action: 'config_get' }, 20000);
    setCargando(false);
    if (r?.ok && r.recaudo) {
      setGuardado(r.recaudo); setF(r.recaudo); setDescuento(String(r.recaudo.descuentoUsd ?? 5));
    } else setMsg({ ok: false, t: r?.message ?? r?.error ?? 'No se pudo leer la configuración de la mesa.' });
  }, []);
  useEffect(() => { leer(); }, [leer]);

  const verOrdenes = async () => {
    setOrdenesMsg(null);
    const r = await llamarFuncion('otc-mesa', { action: 'finity_ordenes' }, 25000);
    if (r?.ok) setOrdenes(Array.isArray(r.ordenes) ? r.ordenes : []);
    else { setOrdenes(null); setOrdenesMsg(r?.error ?? 'Finity no respondió.'); }
  };

  if (cargando && !f) return <div className="bg-white rounded-xl border border-slate-200 px-4 py-4 text-sm text-slate-500">Cargando el recaudo…</div>;
  if (!f) return msg ? <div className="bg-white rounded-xl border border-slate-200 px-4 py-4 text-sm text-red-600">{msg.t}</div> : null;

  const wallet = (f.wallet ?? '').trim();
  const walletMal = !!wallet && !esTron(wallet);
  const d = parseFloat(descuento.replace(',', '.'));
  const descuentoMal = !(Number.isFinite(d) && d >= 0 && d <= 100);
  const norm = (x: Recaudo) => JSON.stringify([(x.wallet ?? '').trim(), !!x.cerrarSinSaldo, Number(x.descuentoUsd), !!x.pagoAutomatico, x.canalPago]);
  const cambio = !!guardado && norm(guardado) !== norm({ ...f, wallet, descuentoUsd: d });

  const guardar = async () => {
    if (walletMal || descuentoMal) return;
    setGuardando(true); setMsg(null);
    const r = await pedirAdmin({ action: 'otc_recaudo_set', wallet, descuentoUsd: d, cerrarSinSaldo: f.cerrarSinSaldo, pagoAutomatico: f.pagoAutomatico, canalPago: f.canalPago });
    setGuardando(false);
    if (r?.success) { setMsg({ ok: true, t: 'Guardado.' }); leer(); }
    else setMsg({ ok: false, t: r?.error ?? 'No se pudo guardar.' });
  };

  const ejemplo = Number.isFinite(d) ? (50000 - d).toLocaleString('es-CO', { maximumFractionDigits: 2 }) : '—';
  // Solo si el servidor dice que está habilitada: sin el dato, apagada.
  const sinSaldo = f.finitySinSaldo === true;

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2"><Wallet size={15} className="text-emerald-500" /> Recaudo y cierre automático</h3>
        <span className={`text-[10px] font-bold tracking-wider rounded-full px-2 py-0.5 border ${guardado?.pagoAutomatico && guardado?.wallet ? 'text-emerald-600 border-emerald-300' : 'text-slate-500 border-slate-300'}`}>
          {guardado?.pagoAutomatico && guardado?.wallet ? 'PAGO AUTOMÁTICO ENCENDIDO' : 'PAGO AUTOMÁTICO APAGADO'}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={verOrdenes} className="text-xs font-bold text-slate-600 border border-slate-200 rounded-lg px-2.5 py-1.5">Órdenes en Finity</button>
          <button onClick={leer} title="Actualizar" aria-label="Actualizar" className="text-slate-600 border border-slate-200 rounded-lg p-1.5"><RefreshCw size={13} className={cargando ? 'animate-spin' : ''} /></button>
        </div>
      </div>

      <div className="grid gap-2 grid-cols-[110px_minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_120px_220px]">
        <label className="min-w-0 col-span-2 sm:col-span-1">
          <span className="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 mb-1">Wallet de recaudo · TRON</span>
          <span className="flex gap-1.5">
            <input value={wallet} disabled={!puedeEditar} onChange={e => setF({ ...f, wallet: e.target.value.trim() })}
              placeholder="T…" spellCheck={false}
              className={`flex-1 min-w-0 rounded-lg border px-2.5 py-1.5 text-sm font-mono ${walletMal ? 'border-red-400' : 'border-slate-200'}`} />
            {wallet && esTron(wallet) && (
              <button type="button" onClick={() => { try { navigator.clipboard.writeText(wallet); setCopiado(true); setTimeout(() => setCopiado(false), 1500); } catch { /* */ } }}
                className="shrink-0 border border-slate-200 rounded-lg px-2.5 text-slate-600" aria-label="Copiar wallet">{copiado ? <Check size={13} /> : <Copy size={13} />}</button>
            )}
          </span>
        </label>
        <label>
          <span className="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 mb-1">Descuento USD</span>
          <input value={descuento} disabled={!puedeEditar || !sinSaldo} onChange={e => setDescuento(e.target.value)} inputMode="decimal"
            title={sinSaldo ? undefined : 'Solo aplica a la orden sin saldo de Finity, que está deshabilitada.'}
            className={`w-full rounded-lg border px-2.5 py-1.5 text-sm ${descuentoMal ? 'border-red-400' : 'border-slate-200'}`} />
        </label>
        <label>
          <span className="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 mb-1">Se acredita en</span>
          <select value={f.canalPago} disabled={!puedeEditar} onChange={e => setF({ ...f, canalPago: e.target.value })}
            className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm">
            {CANALES.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
        </label>
      </div>
      {walletMal && <p className="text-xs text-red-600">La wallet tiene que ser TRON: empieza por T y tiene 34 caracteres.</p>}

      <div className="flex items-center gap-2 flex-wrap">
        <Casilla on={sinSaldo && f.cerrarSinSaldo} deshabilitada={!puedeEditar || !sinSaldo} onChange={v => setF({ ...f, cerrarSinSaldo: v })}
          titulo={sinSaldo ? 'Cerrar en Finity sin saldo' : 'Cerrar en Finity sin saldo · deshabilitado'}
          detalle={sinSaldo
            ? `Al fijar la tasa del cliente se bloquea la de Finity con una orden sin saldo por el monto menos el descuento (50.000 → ${ejemplo}).`
            : 'La API de cierre sin saldo de Finity está deshabilitada en el servidor: no se crean ni se confirman órdenes.'} />
        <Casilla on={f.pagoAutomatico} deshabilitada={!puedeEditar || !wallet || walletMal} onChange={v => setF({ ...f, pagoAutomatico: v })}
          titulo="Pagar al llegar el depósito"
          detalle="Cada minuto se lee la red TRON: con el envío confirmado desde la wallet verificada del cliente, por lo acordado o más, el cierre se completa solo." />
        {puedeEditar ? (
          <button onClick={guardar} disabled={!cambio || guardando || walletMal || descuentoMal}
            className="ml-auto bg-emerald-500 text-[#0C0E0D] font-bold text-sm rounded-lg px-3.5 py-2 disabled:opacity-40 flex items-center gap-1.5">
            <ShieldCheck size={14} /> {guardando ? 'Guardando…' : 'Guardar'}
          </button>
        ) : <span className="ml-auto text-xs text-slate-500">Solo el dueño cambia el recaudo.</span>}
      </div>
      {msg && <p className={`text-xs font-semibold ${msg.ok ? 'text-emerald-600' : 'text-red-600'}`}>{msg.t}</p>}
      <p className="text-[11px] text-slate-500 leading-relaxed">
        {sinSaldo
          ? <>Orden en Finity: monto del cierre − descuento ({`50.000 → ${ejemplo}`}). </>
          : <>Cierre sin saldo en Finity deshabilitado: no se crean ni se confirman órdenes, y la tasa de venta de cada cierre la registra la mesa. Las órdenes que Finity aún tenga abiertas se ven en «Órdenes en Finity» y se confirman en el portal de Finity. </>}
        Se paga solo el envío confirmado en TRON desde la wallet verificada, por lo acordado o más;
        menos, otra wallet, fuera de plazo, Ethereum o BNB quedan para la mesa. Guardar pide el código de la app.
      </p>

      {ordenesMsg && <p className="text-xs text-red-600">{ordenesMsg}</p>}
      {ordenes && (
        ordenes.length === 0
          ? <p className="text-xs text-slate-500">Finity no tiene órdenes sin saldo abiertas.</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-slate-500"><th className="py-1 pr-3">Orden</th><th className="py-1 pr-3">USD</th><th className="py-1 pr-3">COP</th><th className="py-1 pr-3">Tasa</th><th className="py-1 pr-3">Creada</th><th className="py-1">Castigo</th></tr></thead>
                <tbody>
                  {ordenes.map((o: any) => (
                    <tr key={o.id} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 font-mono">{String(o.id).slice(0, 14)}…</td>
                      <td className="py-1.5 pr-3">{Number(o.from_amount).toLocaleString('es-CO')}</td>
                      <td className="py-1.5 pr-3">{Number(o.to_amount).toLocaleString('es-CO', { maximumFractionDigits: 0 })}</td>
                      <td className="py-1.5 pr-3">{Number(o.exchangeRate).toLocaleString('es-CO', { maximumFractionDigits: 2 })}</td>
                      <td className="py-1.5 pr-3">{o.createdAt ? new Date(o.createdAt).toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }) : '—'}</td>
                      <td className={`py-1.5 ${o.isExpired ? 'text-amber-600 font-bold' : 'text-slate-500'}`}>{o.isExpired ? 'ya se castiga' : `en ${Math.max(0, Math.round(Number(o.expiresInSeconds) / 60))} min`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
      )}
    </div>
  );
};

export const AdminMesaOtc: React.FC<{ esDueno: boolean }> = ({ esDueno }) => (
  <div className="space-y-5 animate-in fade-in duration-300">
    <RecaudoMesa puedeEditar={esDueno} />
    <AdminOtcSection />
  </div>
);

export default AdminMesaOtc;
