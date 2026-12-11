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
// Abajo, lo de siempre: rieles, tasas y comisiones por cliente
// (AdminOtcSection).
//
// Guardar el recaudo pide el código de la app (admin-data otc_recaudo_set,
// ACCIONES_CON_CODIGO): es cambiar a dónde va la plata. Solo el dueño.
// ─────────────────────────────────────────────

type Recaudo = { wallet: string | null; cerrarSinSaldo: boolean; descuentoUsd: number; pagoAutomatico: boolean; canalPago: string };

const CANALES: { id: string; nombre: string }[] = [
  { id: 'COP_ACH', nombre: 'Finity · Cuenta 2' },
  { id: 'COP_BREB', nombre: 'Mouv · Cuenta 1' },
  { id: 'COP_C3', nombre: 'Coinsenda Jero · Cuenta 3' },
  { id: 'COP_C4', nombre: 'Coinsenda Kaupaloki · Cuenta 4' },
];
const esTron = (s: string) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s.trim());

const Casilla: React.FC<{ on: boolean; onChange: (v: boolean) => void; titulo: string; detalle: string; deshabilitada?: boolean }> = ({ on, onChange, titulo, detalle, deshabilitada }) => (
  <label className={`flex items-start gap-3 rounded-lg border border-slate-200 px-3 py-2.5 ${deshabilitada ? 'opacity-50' : 'cursor-pointer'}`}>
    <input type="checkbox" className="mt-0.5 accent-emerald-500" checked={on} disabled={deshabilitada} onChange={e => onChange(e.target.checked)} />
    <span className="min-w-0">
      <span className="block text-sm font-bold text-slate-800">{titulo}</span>
      <span className="block text-xs text-slate-500 leading-relaxed mt-0.5">{detalle}</span>
    </span>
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

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-slate-800 flex items-center gap-2"><Wallet size={16} className="text-emerald-500" /> Recaudo y cierre automático</h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed max-w-2xl">
            El cliente manda los USDT desde su wallet verificada a la wallet de recaudo y sube la captura. El cierre queda «verificando» y se paga
            solo cuando el envío aparece confirmado en la red TRON, desde esa wallet, por lo acordado o más. Ethereum y BNB Chain se siguen completando a mano.
          </p>
        </div>
        <button onClick={leer} className="text-xs font-bold text-slate-600 border border-slate-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5"><RefreshCw size={12} /> Actualizar</button>
      </div>

      <div>
        <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Wallet de recaudo · TRON (TRC20)</label>
        <div className="mt-1.5 flex gap-2">
          <input value={wallet} disabled={!puedeEditar} onChange={e => setF({ ...f, wallet: e.target.value.trim() })}
            placeholder="T…" spellCheck={false}
            className={`flex-1 min-w-0 rounded-lg border px-3 py-2 text-sm font-mono ${walletMal ? 'border-red-400' : 'border-slate-200'}`} />
          {wallet && esTron(wallet) && (
            <button onClick={() => { try { navigator.clipboard.writeText(wallet); setCopiado(true); setTimeout(() => setCopiado(false), 1500); } catch { /* */ } }}
              className="shrink-0 border border-slate-200 rounded-lg px-3 text-slate-600" aria-label="Copiar wallet">{copiado ? <Check size={14} /> : <Copy size={14} />}</button>
          )}
        </div>
        {walletMal && <p className="text-xs text-red-600 mt-1">Tiene que ser una dirección TRON: empieza por T y tiene 34 caracteres.</p>}
        <p className="text-xs text-slate-500 mt-1">Es la que ve el cliente en el cierre para mandar los USDT. Si es la de depósito de Finity, la conversión se confirma apenas llegan.</p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <Casilla on={f.cerrarSinSaldo} deshabilitada={!puedeEditar} onChange={v => setF({ ...f, cerrarSinSaldo: v })}
          titulo="Cerrar en Finity sin saldo"
          detalle={`Al fijar la tasa del cliente se bloquea la tasa en Finity con una orden sin saldo por lo que manda el cliente menos el descuento (cierre de 50.000 → orden de ${ejemplo}). Se confirma cuando Finity ve los USDT.`} />
        <Casilla on={f.pagoAutomatico} deshabilitada={!puedeEditar || !wallet || walletMal} onChange={v => setF({ ...f, pagoAutomatico: v })}
          titulo="Pagar el cierre cuando llegue el depósito"
          detalle="Cada minuto se lee la red TRON. Con el envío confirmado desde la wallet verificada del cliente, por lo acordado o más, el cierre se completa solo. Menos de lo acordado, otra wallet o un envío fuera de plazo quedan para la mesa." />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Descuento para comisiones (USD)</label>
          <input value={descuento} disabled={!puedeEditar} onChange={e => setDescuento(e.target.value)} inputMode="decimal"
            className={`mt-1.5 w-full rounded-lg border px-3 py-2 text-sm ${descuentoMal ? 'border-red-400' : 'border-slate-200'}`} />
          <p className="text-xs text-slate-500 mt-1">La orden en Finity sale por el monto del cierre menos esto.</p>
        </div>
        <div>
          <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Canal donde se acredita el pago automático</label>
          <select value={f.canalPago} disabled={!puedeEditar} onChange={e => setF({ ...f, canalPago: e.target.value })}
            className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
            {CANALES.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
          <p className="text-xs text-slate-500 mt-1">Donde queda el COP del cliente al pagarse solo.</p>
        </div>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        {puedeEditar ? (
          <button onClick={guardar} disabled={!cambio || guardando || walletMal || descuentoMal}
            className="bg-emerald-500 text-[#0C0E0D] font-bold text-sm rounded-lg px-4 py-2 disabled:opacity-40 flex items-center gap-1.5">
            <ShieldCheck size={14} /> {guardando ? 'Guardando…' : 'Guardar (pide código)'}
          </button>
        ) : <p className="text-xs text-slate-500">Solo el dueño cambia el recaudo.</p>}
        {msg && <span className={`text-xs font-semibold ${msg.ok ? 'text-emerald-600' : 'text-red-600'}`}>{msg.t}</span>}
        <button onClick={verOrdenes} className="ml-auto text-xs font-bold text-slate-600 border border-slate-200 rounded-lg px-3 py-1.5">Órdenes sin saldo en Finity</button>
      </div>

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
