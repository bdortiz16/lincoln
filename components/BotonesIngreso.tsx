import React, { useState } from 'react';
import type { ProveedorIngreso } from '../lib/ingreso';

// ─────────────────────────────────────────────
// Los botones de ingreso: Google y Apple (22 dic, el dueño: "solo sea por
// Google o Apple en todos lados"). Los usan todas las puertas: empresas,
// operadores, contabilidad, el panel, colaboradores y el admin de personas.
//
// Colores en línea, no con clases: el tema oscuro (index.css) reescribe
// bg-white y los textos, y los dos botones tienen que verse como los de su
// marca. Google en su versión oscura (#131314, borde #8E918F); Apple en
// blanco con letras negras (su versión para fondos oscuros).
//
// `onProveedor` devuelve el motivo si no se pudo abrir (p. ej. Apple sin
// configurar en Supabase): se muestra debajo. Si sale bien, el navegador se
// va al proveedor y el botón queda en "Abriendo…".
// ─────────────────────────────────────────────

const LogoGoogle = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" />
    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
  </svg>
);

const LogoApple = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" style={{ marginTop: -2 }}>
    <path fill="#000000" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
);

const BASE: React.CSSProperties = {
  width: '100%', height: 48, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
  fontFamily: "'Archivo', system-ui, sans-serif", fontSize: 15, fontWeight: 600, cursor: 'pointer', transition: 'opacity .15s ease',
};

export const BotonesIngreso: React.FC<{
  onProveedor: (p: ProveedorIngreso) => Promise<string | null>;
  /** «Continuar con…» (ingreso) o «Registrarse con…». */
  accion?: 'continuar' | 'registrarse';
  /** Deshabilita los dos (p. ej. falta aceptar términos en el registro). */
  deshabilitado?: boolean;
  /** Por qué están deshabilitados, para el title. */
  motivoDeshabilitado?: string;
  /** La nota de debajo (correo que no es de Google, Apple y el correo
   *  oculto). Por defecto se muestra. */
  nota?: boolean;
}> = ({ onProveedor, accion = 'continuar', deshabilitado = false, motivoDeshabilitado, nota = true }) => {
  const [yendo, setYendo] = useState<ProveedorIngreso | null>(null);
  const [error, setError] = useState<string | null>(null);
  const verbo = accion === 'registrarse' ? 'Registrarse con' : 'Continuar con';

  const ir = async (p: ProveedorIngreso) => {
    if (yendo || deshabilitado) return;
    setError(null); setYendo(p);
    const motivo = await onProveedor(p).catch((e: any) => String(e?.message ?? 'No se pudo abrir el ingreso.'));
    if (motivo) { setError(motivo); setYendo(null); return; }
    // El navegador ya se está yendo al proveedor. Si no se fue (bloqueo de
    // ventanas, red), el botón vuelve a estar disponible en un rato.
    setTimeout(() => setYendo(null), 10_000);
  };

  const off = deshabilitado || !!yendo;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
      <button type="button" onClick={() => ir('google')} disabled={off} title={deshabilitado ? motivoDeshabilitado : undefined}
        style={{ ...BASE, background: '#131314', color: '#E3E3E3', border: '1px solid #8E918F', opacity: off && yendo !== 'google' ? 0.5 : 1, cursor: off ? 'default' : 'pointer' }}>
        <LogoGoogle /> {yendo === 'google' ? 'Abriendo Google…' : `${verbo} Google`}
      </button>
      <button type="button" onClick={() => ir('apple')} disabled={off} title={deshabilitado ? motivoDeshabilitado : undefined}
        style={{ ...BASE, background: '#FFFFFF', color: '#000000', border: '1px solid #FFFFFF', opacity: off && yendo !== 'apple' ? 0.5 : 1, cursor: off ? 'default' : 'pointer' }}>
        <LogoApple /> {yendo === 'apple' ? 'Abriendo Apple…' : `${verbo} Apple`}
      </button>
      {error && (
        <p role="alert" style={{ margin: '2px 0 0', fontSize: 12.5, lineHeight: 1.5, color: '#F4F4F2', background: '#121413', border: '1px solid rgba(248,113,113,0.28)', borderRadius: 10, padding: '9px 12px' }}>
          {error}
        </p>
      )}
      {nota && (
        <p style={{ margin: '4px 0 0', fontSize: 12, lineHeight: 1.55, color: '#878E88' }}>
          Usa la cuenta de Google o de Apple de tu correo. ¿Tu correo no es de Gmail? Puedes{' '}
          <a href="https://accounts.google.com/signup" target="_blank" rel="noopener noreferrer" style={{ color: '#F4F4F2', textDecoration: 'underline' }}>crear una cuenta de Google con él</a>{' '}
          («Usar mi dirección de correo electrónico actual»). Con Apple, elige «Compartir mi correo»: si lo ocultas, entras a una cuenta nueva y no a la tuya.
        </p>
      )}
    </div>
  );
};

export default BotonesIngreso;
