// ══════════════════════════════════════════════════════════════════
//  Restricción de facturas a terceros — solo el contador (15 dic)
//
//  El contador marca terceros a los que NO se les emite factura en Siigo.
//  Tres pestañas: Terceros (todos, con buscador), Restringidos y Facturas
//  restringidas (los movimientos que no se facturaron por la restricción).
//  La lista es por empresa y la guarda/valida la función `facturacion`;
//  esta pantalla solo la muestra. Quitar la restricción no factura lo ya
//  restringido: solo cambia lo que venga.
// ══════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useState } from 'react';
import { X, Search } from 'lucide-react';
import { llamarFuncion } from '../lib/edge';
import { ConfirmarModal } from './ConfirmarModal';

const FONT = 'Archivo, system-ui, sans-serif';
const C = {
  fondo: '#0C0E0D', elev: '#121413', borde: 'rgba(255,255,255,0.10)', bordeSuave: 'rgba(255,255,255,0.06)',
  text: '#F4F4F2', sub: '#878E88', tenue: 'rgba(244,244,242,0.45)', verde: '#4ADE80', rojo: '#F87171', ambar: '#F59E0B',
};

type Tercero = { doc: string; nombre: string; movimientos: number; ultimo: string | null; restringido: boolean };
type Restringido = { doc: string; nombre: string; por: string; porNombre?: string; at: string };
type FacturaR = { folio: number; numero: string; transactionId: string; tipo: string; monto: string; moneda: string; fecha: string; tercero: string; doc: string; restringidaAt: string | null };
type Pestana = 'terceros' | 'restringidos' | 'facturas';

const fecha = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' });
};
const monto = (m: string, mon: string) => {
  const n = Number(m);
  return `${Number.isFinite(n) ? n.toLocaleString('es-CO', { maximumFractionDigits: 2 }) : m} ${String(mon ?? '').split('_')[0]}`;
};
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export const RestriccionTercerosModal: React.FC<{ empresaId: string; empresaNombre: string; onCerrar: () => void }> = ({ empresaId, empresaNombre, onCerrar }) => {
  const [pestana, setPestana] = useState<Pestana>('terceros');
  const [q, setQ] = useState('');
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [terceros, setTerceros] = useState<Tercero[]>([]);
  const [restringidos, setRestringidos] = useState<Restringido[]>([]);
  const [facturas, setFacturas] = useState<FacturaR[]>([]);
  const [confirmar, setConfirmar] = useState<{ modo: 'restringir' | 'quitar'; doc: string; nombre: string } | null>(null);
  const [guardando, setGuardando] = useState(false);

  const aplicar = (r: any) => {
    setTerceros(r.terceros ?? []); setRestringidos(r.restringidos ?? []); setFacturas(r.facturas ?? []);
  };
  const cargar = async () => {
    setCargando(true); setError(null);
    const r = await llamarFuncion('facturacion', { action: 'terceros_restringidos', empresaId }, 60000);
    setCargando(false);
    if (!r?.ok) { setError(r?.error ?? 'No se pudieron leer los terceros.'); return; }
    aplicar(r);
  };
  useEffect(() => { cargar(); }, [empresaId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Escape cierra, salvo con la confirmación abierta (esa maneja su Escape).
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirmar) onCerrar(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onCerrar, confirmar]);

  const ejecutar = async () => {
    if (!confirmar || guardando) return;
    setGuardando(true); setError(null); setAviso(null);
    const r = await llamarFuncion('facturacion', {
      action: confirmar.modo === 'restringir' ? 'tercero_restringir' : 'tercero_quitar_restriccion',
      empresaId, doc: confirmar.doc, nombre: confirmar.nombre,
    }, 60000);
    setGuardando(false);
    const c = confirmar;
    setConfirmar(null);
    if (!r?.ok) { setError(r?.error ?? 'No se pudo guardar el cambio.'); return; }
    aplicar(r);
    setAviso(c.modo === 'restringir'
      ? `${c.nombre} quedó restringido: sus próximos movimientos no se facturan en Siigo.`
      : `${c.nombre} ya no está restringido: sus próximos movimientos se facturan normal. Los ya restringidos siguen sin factura.`);
  };

  const t = norm(q.trim());
  const coincide = (...xs: (string | null | undefined)[]) => !t || xs.some(x => norm(String(x ?? '')).includes(t) || String(x ?? '').replace(/\D/g, '').includes(t.replace(/\D/g, '') || '\u0000'));
  const tercerosV = useMemo(() => terceros.filter(x => coincide(x.nombre, x.doc)), [terceros, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const restringidosV = useMemo(() => restringidos.filter(x => coincide(x.nombre, x.doc, x.porNombre)), [restringidos, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const facturasV = useMemo(() => facturas.filter(x => coincide(x.tercero, x.doc, x.numero)), [facturas, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const pestanas: [Pestana, string, number][] = [
    ['terceros', 'Terceros', terceros.length],
    ['restringidos', 'Restringidos', restringidos.length],
    ['facturas', 'Facturas restringidas', facturas.length],
  ];
  const seg = (on: boolean): React.CSSProperties => ({
    fontFamily: FONT, fontSize: 12.5, fontWeight: 700, padding: '7px 12px', borderRadius: 7, border: 'none', cursor: 'pointer',
    background: on ? 'rgba(255,255,255,0.09)' : 'transparent', color: on ? C.text : C.sub, whiteSpace: 'nowrap',
  });
  const boton = (peligro: boolean): React.CSSProperties => ({
    fontFamily: FONT, fontSize: 11.5, fontWeight: 700, borderRadius: 7, padding: '5px 10px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
    color: peligro ? C.rojo : C.text, background: 'transparent', border: `1px solid ${peligro ? 'rgba(248,113,113,0.35)' : C.borde}`,
  });
  const fila: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '11px 2px', borderTop: `1px solid ${C.bordeSuave}` };
  const vacio = (txt: string) => <p style={{ fontSize: 12.5, color: C.sub, padding: '18px 2px', margin: 0, lineHeight: 1.5 }}>{txt}</p>;
  const placeholder = pestana === 'facturas' ? 'Buscar por tercero, identificación o comprobante…' : 'Buscar por identificación o nombre…';

  // La confirmación va FUERA del fondo: un clic en ella no debe cerrar la ventana.
  return (
    <>
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: 'rgba(4,5,5,0.78)' }} onClick={onCerrar}>
      <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 760, maxHeight: '94vh', display: 'flex', flexDirection: 'column', background: C.fondo, border: `1px solid ${C.borde}`, borderRadius: 16, overflow: 'hidden', fontFamily: FONT }}>
        <div className="flex items-start justify-between" style={{ gap: 12, padding: '18px 24px 14px', borderBottom: `1px solid ${C.bordeSuave}` }}>
          <div style={{ minWidth: 0 }}>
            <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: C.sub, margin: 0 }}>FACTURACIÓN · {empresaNombre.toUpperCase()}</p>
            <h3 style={{ fontSize: 17, fontWeight: 800, color: C.text, margin: '3px 0 0', letterSpacing: '-0.3px' }}>Restricción de facturas a terceros</h3>
            <p style={{ fontSize: 12, color: C.sub, margin: '3px 0 0', lineHeight: 1.5 }}>
              A un tercero restringido no se le emite factura en Siigo: sus movimientos quedan en «Facturas restringidas». Todos empiezan sin restricción.
            </p>
          </div>
          <button onClick={onCerrar} aria-label="Cerrar" style={{ color: C.sub, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer' }} className="hover:text-[#F4F4F2] transition-colors"><X size={18} /></button>
        </div>

        <div style={{ padding: '14px 24px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="flex" style={{ background: 'rgba(255,255,255,0.04)', border: `1px solid ${C.borde}`, borderRadius: 9, padding: 3, overflowX: 'auto', alignSelf: 'flex-start', maxWidth: '100%' }}>
            {pestanas.map(([k, rot, n]) => (
              <button key={k} onClick={() => setPestana(k)} style={seg(pestana === k)}>
                {rot} <span style={{ color: C.tenue, fontWeight: 600 }}>{n}</span>
              </button>
            ))}
          </div>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: C.sub }} />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder}
              style={{ fontFamily: FONT, width: '100%', height: 36, paddingLeft: 33, paddingRight: 10, borderRadius: 9, background: C.elev, border: `1px solid ${C.borde}`, color: C.text, fontSize: 13, outline: 'none' }} />
          </div>
          {error && <p style={{ fontSize: 12.5, color: C.rojo, margin: 0, lineHeight: 1.5 }}>{error}</p>}
          {aviso && <p style={{ fontSize: 12.5, color: C.verde, margin: 0, lineHeight: 1.5 }}>{aviso}</p>}
        </div>

        <div style={{ overflowY: 'auto', padding: '8px 24px 22px', minHeight: 180 }}>
          {cargando ? <p style={{ fontSize: 13, color: C.sub, padding: '18px 0', margin: 0 }}>Leyendo los terceros de la empresa…</p> : (
            <>
              {pestana === 'terceros' && (tercerosV.length === 0
                ? vacio(terceros.length ? 'Ningún tercero coincide con la búsqueda.' : 'Esta empresa aún no tiene movimientos con terceros.')
                : tercerosV.map(x => (
                  <div key={x.doc} style={fila}>
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontSize: 13.5, fontWeight: 700, color: C.text, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.nombre}</p>
                      <p style={{ fontSize: 11.5, color: C.sub, margin: '2px 0 0' }}>
                        <span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{x.doc}</span> · {x.movimientos} {x.movimientos === 1 ? 'movimiento' : 'movimientos'} · último {fecha(x.ultimo)}
                      </p>
                    </div>
                    {x.restringido
                      ? <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '0.6px', color: C.ambar, border: '1px solid rgba(245,158,11,0.35)', borderRadius: 999, padding: '3px 9px', flexShrink: 0 }}>RESTRINGIDO</span>
                      : <button onClick={() => setConfirmar({ modo: 'restringir', doc: x.doc, nombre: x.nombre })} style={boton(true)} className="hover:bg-white/[0.04] transition-colors">Restringir</button>}
                  </div>
                )))}

              {pestana === 'restringidos' && (restringidosV.length === 0
                ? vacio(restringidos.length ? 'Ningún restringido coincide con la búsqueda.' : 'No hay terceros restringidos. Todos se facturan normal.')
                : restringidosV.map(x => (
                  <div key={x.doc} style={fila}>
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontSize: 13.5, fontWeight: 700, color: C.text, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.nombre}</p>
                      <p style={{ fontSize: 11.5, color: C.sub, margin: '2px 0 0' }}>
                        <span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{x.doc}</span> · desde {fecha(x.at)}{x.porNombre ? ` · por ${x.porNombre}` : ''}
                      </p>
                    </div>
                    <button onClick={() => setConfirmar({ modo: 'quitar', doc: x.doc, nombre: x.nombre })} style={boton(false)} className="hover:bg-white/[0.04] transition-colors">Quitar restricción</button>
                  </div>
                )))}

              {pestana === 'facturas' && (facturasV.length === 0
                ? vacio(facturas.length ? 'Ninguna factura coincide con la búsqueda.' : 'Aún no hay movimientos restringidos. Aparecen acá cuando se intenta facturar a un tercero restringido.')
                : facturasV.map(x => (
                  <div key={x.folio} style={fila}>
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontSize: 13.5, fontWeight: 700, color: C.text, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.tercero}</p>
                      <p style={{ fontSize: 11.5, color: C.sub, margin: '2px 0 0' }}>
                        <span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{x.numero}</span> · {x.doc} · {fecha(x.fecha)}
                      </p>
                      <p style={{ fontSize: 11, color: C.tenue, margin: '2px 0 0' }}>Restringida, no se emitió en Siigo</p>
                    </div>
                    <span style={{ fontSize: 13, fontWeight: 800, color: C.text, whiteSpace: 'nowrap', flexShrink: 0 }}>{monto(x.monto, x.moneda)}</span>
                  </div>
                )))}
            </>
          )}
        </div>
      </div>
    </div>

      {confirmar && (
        <ConfirmarModal
          titulo={confirmar.modo === 'restringir' ? `¿Seguro que quieres restringir a ${confirmar.nombre}?` : `¿Seguro que quieres quitar la restricción a ${confirmar.nombre}?`}
          texto={confirmar.modo === 'restringir'
            ? 'Desde ahora no se le generarán facturas en Siigo. Sus movimientos quedarán en «Facturas restringidas».'
            : 'Las próximas facturas se emitirán normal. Las que ya quedaron restringidas siguen sin factura.'}
          confirmar={confirmar.modo === 'restringir' ? 'Restringir' : 'Quitar restricción'}
          peligro={confirmar.modo === 'restringir'}
          ocupado={guardando}
          onConfirmar={ejecutar}
          onCancelar={() => { if (!guardando) setConfirmar(null); }}
        />
      )}
    </>
  );
};
