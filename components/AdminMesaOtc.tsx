import React, { useCallback, useEffect, useState } from 'react';
import { Wallet, RefreshCw, Check, Copy, ShieldCheck, ChevronDown } from 'lucide-react';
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
//
// 18 dic, el dueño: "¿cómo apago recaudo y cierre automático? y mejora el
// diseño". No había cómo: la etiqueta de arriba decía lo GUARDADO y la
// casilla de abajo lo que estaba sin guardar, así que desmarcar no apagaba
// nada hasta tocar Guardar. Ahora:
//   · un interruptor arriba apaga o prende todo el bloque (otc-mesa
//     `activo`): apagado, el cliente no ve la wallet de recaudo y la mesa
//     confirma y paga a mano; la wallet queda guardada para volver a prender;
//   · los interruptores guardan al tocarlos; «Guardar» es solo para los
//     campos (wallet y a dónde se acredita);
//   · el cierre sin saldo de Finity, deshabilitado en el servidor, se ve
//     como un rótulo y no como una casilla gris que no se puede marcar.
//
// Guardar pide el código de la app (admin-data otc_recaudo_set,
// ACCIONES_CON_CODIGO): es cambiar a dónde va la plata. Solo el dueño.
// ─────────────────────────────────────────────

// finitySinSaldo: si el servidor tiene habilitada la API de cierre sin saldo
// de Finity (otc-mesa FINITY_SIN_SALDO; deshabilitada desde el 18 dic).
// activo / walletGuardada: el interruptor del bloque y la wallet guardada
// aunque esté apagado (otc-mesa recaudoConfig). Sin esos datos (servidor
// viejo): encendido y la wallet de siempre.
type Recaudo = {
  wallet: string | null; cerrarSinSaldo: boolean; descuentoUsd: number; pagoAutomatico: boolean; canalPago: string;
  finitySinSaldo?: boolean; activo?: boolean; walletGuardada?: string | null;
};

const CANALES: { id: string; nombre: string }[] = [
  { id: 'COP_ACH', nombre: 'Finity · Cuenta 2' },
  { id: 'COP_BREB', nombre: 'Mouv · Cuenta 1' },
  { id: 'COP_C3', nombre: 'Coinsenda Jero · Cuenta 3' },
  { id: 'COP_C4', nombre: 'Coinsenda Kaupaloki · Cuenta 4' },
];
const esTron = (s: string) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s.trim());
const corta = (w: string) => (w.length > 14 ? `${w.slice(0, 6)}…${w.slice(-6)}` : w);

// Interruptor de encendido. Colores en línea: el tema oscuro del panel
// (index.css) reescribe los fondos de Tailwind y aquí el verde tiene que ser
// el de Lincoin y el apagado, un gris que se lea sobre el carbón.
const Interruptor: React.FC<{ on: boolean; onClick: () => void; etiqueta: string; deshabilitado?: boolean; ocupado?: boolean }> = ({ on, onClick, etiqueta, deshabilitado, ocupado }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={etiqueta} disabled={deshabilitado || ocupado} onClick={onClick}
    style={{
      width: 46, height: 26, borderRadius: 999, padding: 3, border: 'none', flexShrink: 0,
      display: 'inline-flex', alignItems: 'center', cursor: deshabilitado || ocupado ? 'default' : 'pointer',
      background: on ? '#4ADE80' : 'rgba(255,255,255,0.16)', opacity: deshabilitado ? 0.4 : ocupado ? 0.6 : 1,
      transition: 'background .15s ease',
    }}>
    <span style={{
      width: 20, height: 20, borderRadius: 999, background: on ? '#0C0E0D' : '#F4F4F2',
      transform: on ? 'translateX(20px)' : 'translateX(0)', transition: 'transform .15s ease',
    }} />
  </button>
);

const Rotulo: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="block text-[10.5px] font-bold uppercase tracking-wider text-slate-500 mb-1">{children}</span>
);

export const RecaudoMesa: React.FC<{ puedeEditar: boolean }> = ({ puedeEditar }) => {
  const [guardado, setGuardado] = useState<Recaudo | null>(null);
  const [f, setF] = useState<Recaudo | null>(null);
  const [descuento, setDescuento] = useState('5');
  const [cargando, setCargando] = useState(true);
  // Qué se está guardando: el bloque, el pago automático, la casilla de
  // Finity o los campos. Uno a la vez.
  const [guardando, setGuardando] = useState<null | 'activo' | 'pago' | 'sinSaldo' | 'campos'>(null);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [ordenes, setOrdenes] = useState<any[] | null>(null);
  const [ordenesMsg, setOrdenesMsg] = useState<string | null>(null);
  const [verOrdenesAbierto, setVerOrdenesAbierto] = useState(false);
  const [copiado, setCopiado] = useState(false);

  const leer = useCallback(async () => {
    setCargando(true);
    const r = await llamarFuncion('otc-mesa', { action: 'config_get' }, 20000);
    setCargando(false);
    if (r?.ok && r.recaudo) {
      // La wallet del formulario es la guardada aunque el bloque esté apagado
      // (ahí `wallet` llega vacía: es la que actúa).
      const x: Recaudo = { ...r.recaudo, wallet: r.recaudo.walletGuardada ?? r.recaudo.wallet ?? null, activo: r.recaudo.activo !== false };
      setGuardado(x); setF(x); setDescuento(String(x.descuentoUsd ?? 5));
    } else setMsg({ ok: false, t: r?.message ?? r?.error ?? 'No se pudo leer la configuración de la mesa.' });
  }, []);
  useEffect(() => { leer(); }, [leer]);

  const verOrdenes = async () => {
    if (verOrdenesAbierto) { setVerOrdenesAbierto(false); return; }
    setVerOrdenesAbierto(true); setOrdenesMsg(null); setOrdenes(null);
    const r = await llamarFuncion('otc-mesa', { action: 'finity_ordenes' }, 25000);
    if (r?.ok) setOrdenes(Array.isArray(r.ordenes) ? r.ordenes : []);
    else setOrdenesMsg(r?.error ?? 'Finity no respondió.');
  };

  if (cargando && !f) return <div className="bg-white rounded-xl border border-slate-200 px-4 py-4 text-sm text-slate-500">Cargando el recaudo…</div>;
  if (!f || !guardado) return msg ? <div className="bg-white rounded-xl border border-slate-200 px-4 py-4 text-sm text-red-600">{msg.t}</div> : null;

  const wallet = (f.wallet ?? '').trim();
  const walletMal = !!wallet && !esTron(wallet);
  const d = parseFloat(descuento.replace(',', '.'));
  const descuentoMal = !(Number.isFinite(d) && d >= 0 && d <= 100);
  const sinSaldo = f.finitySinSaldo === true;
  const activo = guardado.activo !== false;
  const walletOk = !!guardado.wallet && esTron(guardado.wallet);
  // Solo los campos: los interruptores guardan solos.
  const cambioCampos = wallet !== (guardado.wallet ?? '').trim() || f.canalPago !== guardado.canalPago
    || (sinSaldo && Number(d) !== Number(guardado.descuentoUsd));

  // Guarda lo ya guardado con `cambios` encima. Así un interruptor no se
  // lleva a medias lo que se está escribiendo en los campos, y los campos no
  // pisan un interruptor.
  const enviar = async (cambios: Partial<Recaudo>, que: 'activo' | 'pago' | 'sinSaldo' | 'campos', ok: string) => {
    const b = { ...guardado, ...cambios };
    setGuardando(que); setMsg(null);
    const r = await pedirAdmin({
      action: 'otc_recaudo_set', activo: b.activo !== false, wallet: (b.wallet ?? '').trim(),
      descuentoUsd: Number(b.descuentoUsd), cerrarSinSaldo: !!b.cerrarSinSaldo, pagoAutomatico: !!b.pagoAutomatico, canalPago: b.canalPago,
    });
    setGuardando(null);
    if (r?.success) {
      setGuardado(b);
      setF(prev => (prev ? { ...prev, ...cambios } : prev));
      setMsg({ ok: true, t: ok });
    } else setMsg({ ok: false, t: r?.error ?? 'No se pudo guardar.' });
  };

  const estado = !activo
    ? { t: 'Apagado', d: 'El cliente no ve la wallet de recaudo y la mesa confirma y paga cada cierre a mano.', c: 'text-slate-500' }
    : !walletOk
      ? { t: 'Falta la wallet', d: 'Sin wallet de recaudo no se hace nada automático.', c: 'text-amber-400' }
      : guardado.pagoAutomatico
        ? { t: 'Encendido', d: 'El cliente manda a la wallet de recaudo y el cierre se paga solo al llegar el depósito.', c: 'text-[#4ADE80]' }
        : { t: 'Encendido · pago a mano', d: 'El cliente manda a la wallet de recaudo; la mesa revisa y paga.', c: 'text-[#4ADE80]' };

  return (
    <div className="bg-white rounded-xl border border-slate-200">
      {/* Cabecera: qué es, cómo está y el interruptor de todo el bloque. */}
      <div className="flex items-start gap-3 p-4">
        <Wallet size={18} className="text-emerald-500 mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-slate-800">Recaudo y cierre automático</h3>
          <p className="text-xs mt-0.5 leading-relaxed">
            <span className={`font-bold ${estado.c}`}>{estado.t}</span>
            <span className="text-slate-500"> · {estado.d}</span>
          </p>
        </div>
        <Interruptor on={activo} etiqueta="Recaudo y cierre automático" deshabilitado={!puedeEditar} ocupado={guardando === 'activo'}
          onClick={() => enviar({ activo: !activo }, 'activo', activo ? 'Apagado. La wallet queda guardada para volver a prenderlo.' : 'Encendido.')} />
      </div>

      {activo ? (
        <div className="border-t border-slate-200 divide-y divide-slate-200">
          {/* Campos: se guardan con su botón. */}
          <div className="p-4 space-y-3">
            <label className="block">
              <Rotulo>Wallet de recaudo · TRON</Rotulo>
              <span className="flex gap-1.5">
                <input value={wallet} disabled={!puedeEditar} onChange={e => setF({ ...f, wallet: e.target.value.trim() })}
                  placeholder="T…" spellCheck={false}
                  className={`flex-1 min-w-0 rounded-lg border px-2.5 py-2 text-sm font-mono ${walletMal ? 'border-red-400' : 'border-slate-200'}`} />
                {wallet && esTron(wallet) && (
                  <button type="button" onClick={() => { try { navigator.clipboard.writeText(wallet); setCopiado(true); setTimeout(() => setCopiado(false), 1500); } catch { /* */ } }}
                    className="shrink-0 border border-slate-200 rounded-lg px-3 text-slate-600" aria-label="Copiar wallet">{copiado ? <Check size={14} /> : <Copy size={14} />}</button>
                )}
              </span>
              {walletMal && <span className="block text-xs text-red-600 mt-1">Tiene que ser TRON: empieza por T y tiene 34 caracteres.</span>}
            </label>
            <div className={`grid gap-3 ${sinSaldo ? 'grid-cols-[minmax(0,1fr)_110px]' : 'grid-cols-1'}`}>
              <label className="block min-w-0">
                <Rotulo>Se acredita en</Rotulo>
                <select value={f.canalPago} disabled={!puedeEditar} onChange={e => setF({ ...f, canalPago: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm">
                  {CANALES.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
              </label>
              {sinSaldo && (
                <label className="block">
                  <Rotulo>Descuento USD</Rotulo>
                  <input value={descuento} disabled={!puedeEditar} onChange={e => setDescuento(e.target.value)} inputMode="decimal"
                    className={`w-full rounded-lg border px-2.5 py-2 text-sm ${descuentoMal ? 'border-red-400' : 'border-slate-200'}`} />
                </label>
              )}
            </div>
            {puedeEditar && cambioCampos && (
              <div className="flex items-center gap-2 flex-wrap">
                <button onClick={() => enviar({ wallet, canalPago: f.canalPago, ...(sinSaldo ? { descuentoUsd: d } : {}) }, 'campos', 'Guardado.')}
                  disabled={!!guardando || walletMal || (sinSaldo && descuentoMal)}
                  className="bg-emerald-500 text-[#0C0E0D] font-bold text-sm rounded-lg px-3.5 py-2 disabled:opacity-40 flex items-center gap-1.5">
                  <ShieldCheck size={14} /> {guardando === 'campos' ? 'Guardando…' : 'Guardar cambios'}
                </button>
                <button onClick={() => { setF({ ...f, wallet: guardado.wallet, canalPago: guardado.canalPago }); setDescuento(String(guardado.descuentoUsd ?? 5)); }}
                  disabled={!!guardando} className="text-xs font-bold text-slate-500 px-2 py-2">Descartar</button>
              </div>
            )}
          </div>

          {/* Pago automático: guarda al tocarlo. */}
          <div className="flex items-start gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-slate-800">Pagar al llegar el depósito</p>
              <p className="text-xs text-slate-500 leading-relaxed mt-0.5">
                Cada minuto se lee la red TRON. Si llega el envío desde la wallet verificada del cliente, por lo acordado o más, el cierre se paga solo.
                Menos, otra wallet, fuera de plazo, Ethereum o BNB quedan para la mesa.
              </p>
              {!walletOk && <p className="text-xs text-amber-400 mt-1">Guarda primero la wallet de recaudo.</p>}
            </div>
            <Interruptor on={guardado.pagoAutomatico && walletOk} etiqueta="Pagar al llegar el depósito" deshabilitado={!puedeEditar || !walletOk}
              ocupado={guardando === 'pago'}
              onClick={() => enviar({ pagoAutomatico: !guardado.pagoAutomatico }, 'pago', guardado.pagoAutomatico ? 'Pago automático apagado: la mesa paga cada cierre.' : 'Pago automático encendido.')} />
          </div>

          {/* Cierre sin saldo en Finity: deshabilitado en el servidor. */}
          <div className="flex items-start gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-slate-800">Cerrar en Finity sin saldo</p>
              <p className="text-xs text-slate-500 leading-relaxed mt-0.5">
                {sinSaldo
                  ? `Al fijar la tasa se bloquea la de Finity con una orden por el monto menos el descuento (50.000 → ${Number.isFinite(d) ? (50000 - d).toLocaleString('es-CO', { maximumFractionDigits: 2 }) : '—'}).`
                  : 'Deshabilitado en el servidor: no se crean ni se confirman órdenes. La tasa de venta de cada cierre la registra la mesa.'}
              </p>
            </div>
            {sinSaldo
              ? <Interruptor on={!!guardado.cerrarSinSaldo} etiqueta="Cerrar en Finity sin saldo" deshabilitado={!puedeEditar} ocupado={guardando === 'sinSaldo'}
                  onClick={() => enviar({ cerrarSinSaldo: !guardado.cerrarSinSaldo }, 'sinSaldo', guardado.cerrarSinSaldo ? 'Cierre sin saldo apagado.' : 'Cierre sin saldo encendido.')} />
              : <span className="shrink-0 text-[10px] font-bold tracking-wider uppercase text-slate-500 border border-slate-300 rounded-full px-2 py-0.5">Deshabilitado</span>}
          </div>
        </div>
      ) : (
        <div className="border-t border-slate-200 px-4 py-3">
          <p className="text-xs text-slate-500 leading-relaxed">
            {guardado.wallet
              ? <>Wallet guardada: <span className="font-mono text-slate-700">{corta(guardado.wallet)}</span>. Al prenderlo vuelve con la misma configuración.</>
              : 'Al prenderlo, pon la wallet de recaudo TRON.'}
          </p>
        </div>
      )}

      {/* Pie: aviso del último guardado, quién puede cambiarlo y las órdenes
          que Finity aún tenga abiertas (de cuando el cierre sin saldo
          funcionaba: se confirman en su portal). */}
      <div className="border-t border-slate-200 px-4 py-2.5 flex items-center gap-2 flex-wrap">
        {msg
          ? <p className={`text-xs font-semibold ${msg.ok ? 'text-[#4ADE80]' : 'text-red-400'}`}>{msg.t}</p>
          : <p className="text-[11px] text-slate-500">{puedeEditar ? 'Cada cambio pide el código.' : 'Solo el dueño cambia el recaudo.'}</p>}
        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={verOrdenes} className="text-xs font-bold text-slate-600 rounded-lg px-2 py-1.5 flex items-center gap-1">
            Órdenes en Finity <ChevronDown size={13} style={{ transform: verOrdenesAbierto ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
          </button>
          <button onClick={leer} title="Actualizar" aria-label="Actualizar" className="text-slate-600 rounded-lg p-1.5"><RefreshCw size={13} className={cargando ? 'animate-spin' : ''} /></button>
        </div>
      </div>

      {verOrdenesAbierto && (
        <div className="border-t border-slate-200 px-4 py-3">
          {ordenesMsg ? <p className="text-xs text-red-600">{ordenesMsg}</p>
            : !ordenes ? <p className="text-xs text-slate-500">Consultando a Finity…</p>
            : ordenes.length === 0 ? <p className="text-xs text-slate-500">Finity no tiene órdenes sin saldo abiertas.</p>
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
            )}
        </div>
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
