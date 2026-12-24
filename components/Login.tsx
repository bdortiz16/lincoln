import React, { useState, useEffect, useRef } from 'react';
import { ArrowLeft, AlertTriangle, ShieldCheck } from 'lucide-react';
import { Logo } from './Logo';
import { CodeInput } from './CodeInput';
import { BotonesIngreso } from './BotonesIngreso';
import { useSystemConfig } from '../context/SystemConfigContext';
import { useDatabase } from '../context/DatabaseContext';

// 22 dic, el dueño: "quitar la opción de ingresar con correo y contraseña,
// solo sea por Google o Apple". Esta pantalla ya no tiene correo, contraseña,
// "Recuperar contraseña" ni CAPTCHA (protegía el formulario de contraseña;
// Google y Apple tienen el suyo). Los pasos del 2FA siguen iguales: después
// de Google o Apple, la cuenta con 2FA pide su código (ver DatabaseContext,
// manejador de sesión → beginMfaFlow).

interface LoginProps {
  onRegisterClick: () => void;
  onLoginSuccess: (role?: 'business' | 'personal' | 'admin') => void;
  onBack: () => void;
  userRole?: 'business' | 'personal' | 'contador';
  /** Entró por «Revisor fiscal»: misma puerta que el contador, otro título. */
  revisor?: boolean;
  /** Mensaje que trae App (p. ej. Google entró con una cuenta del otro portal). */
  errorInicial?: string | null;
}

// Cada portal es para SU tipo de cuenta: Personas para cuentas Persona,
// Empresas → Usuario para cuentas Empresa. Por Contabilidad entra cualquier
// cuenta que no sea admin (el vínculo se resuelve adentro con el ID). Si la
// cuenta no corresponde al portal, NO entra: se cierra la sesión y se dice
// por dónde debe entrar. Devuelve el mensaje, o null si sí corresponde.
export const errorDePortal = (portal: string, rolCuenta?: string): string | null => {
  if (!rolCuenta || rolCuenta === 'admin' || portal === 'contador' || rolCuenta === portal) return null;
  if (rolCuenta === 'personal') return 'Esta cuenta es de Operadores. Este es el ingreso de Empresas: entra por el de Operadores.';
  if (rolCuenta === 'contador') return 'Esta cuenta es de contador o revisor fiscal. Entra por Empresas → Contabilidad o Revisor fiscal.';
  return 'Esta cuenta es de Empresas. Este es el ingreso de Operadores: entra por el de Empresas.';
};

// El aviso de error del ingreso. Era una franja rosada con letras rojas sobre
// la pantalla oscura: chocaba con todo lo demás y se leía como un error del
// sistema. Ahora es una tarjeta oscura con borde rojo suave: la primera frase
// como título, el resto debajo y, si el arreglo es ir a otro ingreso, el botón
// que lleva allá (en vez de pedirle a la persona que copie una dirección).
const AvisoIngreso: React.FC<{ texto: string }> = ({ texto }) => {
  const corte = texto.search(/[.:](\s|$)/);
  const titulo = corte > 0 ? texto.slice(0, corte + 1).replace(/:$/, '.') : texto;
  const resto = corte > 0 ? texto.slice(corte + 1).trim() : '';
  const accion = /Operadores\.\s*Este es el ingreso de Empresas/.test(texto) ? { href: '/ingresar_personas', label: 'Entrar por Operadores' }
    : /Empresas\.\s*Este es el ingreso de Operadores/.test(texto) ? { href: '/ingresar_empresas', label: 'Entrar por Empresas' }
    : null;
  return (
    <div role="alert" className="w-full max-w-md mb-6"
      style={{ background: '#121413', border: '1px solid rgba(248,113,113,0.28)', borderRadius: 14, padding: '14px 16px', display: 'flex', gap: 12, alignItems: 'flex-start', textAlign: 'left' }}>
      <span style={{ width: 30, height: 30, borderRadius: 9, background: 'rgba(248,113,113,0.1)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
        <AlertTriangle size={16} color="#F87171" />
      </span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <p style={{ fontSize: 14, fontWeight: 700, color: '#F4F4F2', margin: 0, lineHeight: 1.35 }}>{titulo}</p>
        {resto && <p style={{ fontSize: 12.5, color: '#878E88', margin: '4px 0 0', lineHeight: 1.5 }}>{resto}</p>}
        {accion && (
          <a href={accion.href}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 10, padding: '7px 12px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.14)', color: '#F4F4F2', fontSize: 12.5, fontWeight: 700, textDecoration: 'none' }}>
            {accion.label} →
          </a>
        )}
      </div>
    </div>
  );
};

export const Login: React.FC<LoginProps> = ({ onRegisterClick, onLoginSuccess, onBack, userRole = 'business', revisor = false, errorInicial = null }) => {
  const [errorMsg, setErrorMsg] = useState<string | null>(errorInicial);
  useEffect(() => { if (errorInicial) setErrorMsg(errorInicial); }, [errorInicial]);

  // ¿La hora de este equipo está corrida? La sesión vence según el reloj del
  // equipo: con el reloj adelantado (o en otra zona mal puesta) la sesión se
  // da por vencida apenas se abre, se renueva sin parar, el servidor la
  // invalida y la persona "entra y sale" — en ese equipo, también en
  // incógnito, y en ningún otro. Se compara con la hora de nuestro servidor
  // (cabecera Date; Age si la respuesta vino de caché) y se avisa.
  const [desfaseMin, setDesfaseMin] = useState<number | null>(null);
  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const t0 = Date.now();
        const r = await fetch(`/favicon-16.png?reloj=${t0}`, { method: 'HEAD', cache: 'no-store' });
        const t1 = Date.now();
        const fecha = Date.parse(r.headers.get('date') ?? '');
        if (!Number.isFinite(fecha)) return;
        // Sin sumar Age: la CDN (Cloudflare, Vercel) pone en Date la hora
        // de ESTA respuesta aunque venga de caché, y sumar Age contaba el
        // tiempo en caché dos veces (un reloj bueno salía "atrasado 2 horas").
        const dif = (t0 + t1) / 2 - fecha;
        if (vivo && Math.abs(dif) > 90_000) setDesfaseMin(Math.sign(dif) * Math.round(Math.abs(dif) / 60_000));
      } catch { /* sin red o sin cabecera: no se avisa nada */ }
    })();
    return () => { vivo = false; };
  }, []);
  const avisoReloj = desfaseMin != null && (
    <div className="bg-amber-50 border border-amber-200 text-amber-800 px-4 py-3 rounded-lg text-sm mb-4 w-full max-w-md font-medium text-center">
      La hora de este computador está {desfaseMin > 0 ? 'adelantada' : 'atrasada'}{' '}
      {Math.abs(desfaseMin) >= 90 ? `${(Math.abs(desfaseMin) / 60).toLocaleString('es-CO', { maximumFractionDigits: 1 })} horas` : `${Math.abs(desfaseMin)} ${Math.abs(desfaseMin) === 1 ? 'minuto' : 'minutos'}`}.
      {' '}{desfaseMin > 0
        ? 'Con la hora adelantada la sesión se da por vencida y se cierra sola al entrar.'
        : 'Con la hora atrasada la sesión puede fallar o cerrarse al rato de entrar.'}
      {' '}Pon la fecha y la hora en automático.
    </div>
  );
  const { config } = useSystemConfig();
  const { loginConProveedor, logoutUser, mfaPending, completeMFALogin, cancelMFALogin, getMfaError, passkeyPending, loginConPasskey, mfaCuenta, loginErrorDetail } = useDatabase();
  // El portal por el que se entra: lo recuerda la pista de loginConProveedor
  // para crear la cuenta con el tipo correcto si es la primera vez.
  const portal: 'personal' | 'business' | 'contador' = userRole === 'personal' ? 'personal' : userRole === 'contador' ? 'contador' : 'business';

  // 2FA State
  const [mfaCode, setMfaCode] = useState('');
  const [mfaError, setMfaError] = useState('');
  const [mfaLoading, setMfaLoading] = useState(false);
  const verificandoRef = useRef(false);
  // Cada vez que se abre el paso del código, el campo arranca VACÍO. Si la
  // sesión obliga a pedirlo otra vez justo después de un ingreso correcto,
  // el código anterior seguía escrito y se reenviaba solo (los 6 dígitos
  // completos disparan el envío): el servidor lo rechazaba como "ya
  // utilizado" y la pantalla mostraba "código incorrecto". Si el contexto
  // dejó un motivo (por qué se vuelve a pedir), se muestra.
  useEffect(() => {
    if (!mfaPending) return;
    setMfaCode('');
    setMfaError(getMfaError() ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mfaPending]);
  const handleVerify2FA = async () => {
    if (mfaCode.length !== 6) return;
    // Un solo envío a la vez. El estado mfaLoading tarda un render en llegar:
    // el envío automático al completar los 6 dígitos más un toque en
    // "Verificar" (o un Enter) mandaban el MISMO código dos veces. El primero
    // entraba y el segundo volvía "código ya utilizado", que la pantalla
    // mostraba como "Código incorrecto" a alguien que lo había puesto bien.
    if (verificandoRef.current) return;
    verificandoRef.current = true;
    setMfaLoading(true);
    setMfaError('');
    const user = await completeMFALogin(mfaCode).finally(() => { verificandoRef.current = false; });
    setMfaLoading(false);
    if (!user) {
      // El motivo que mandó el servidor, tal cual: límite de intentos (con
      // cuántos minutos faltan), código ya usado, 2FA sin secreto legible,
      // cuenta bloqueada. Antes todo salía como "código incorrecto" y quien
      // estaba bloqueado por intentos seguía probando códigos buenos.
      // SIN motivo no es un fallo: el código fue correcto y la cuenta tiene
      // una llave registrada, así que falta firmar con ella (el contexto pone
      // passkeyPending y la pantalla pasa a ese paso). Antes esto también
      // salía como "código incorrecto", con el código bueno.
      const err = getMfaError();
      if (err) setMfaError(err);
      setMfaCode('');
      return;
    }
    // El código ya se gastó: no puede quedar escrito para un reenvío.
    setMfaCode('');
    entrar(user);
  };

  // Último paso, solo si la cuenta tiene llave (huella, Face ID, llave USB).
  // Va con un toque a propósito: el navegador no abre el lector sin que
  // alguien lo pida.
  const handlePasskey = async () => {
    if (verificandoRef.current) return;
    verificandoRef.current = true;
    setMfaLoading(true);
    setMfaError('');
    const user = await loginConPasskey().catch(() => null).finally(() => { verificandoRef.current = false; });
    setMfaLoading(false);
    if (!user) { setMfaError(getMfaError() ?? 'La llave no se pudo verificar. Intenta de nuevo.'); return; }
    entrar(user);
  };

  const entrar = async (user: any) => {
    // La misma regla que sin 2FA: el código correcto no abre el portal
    // equivocado. Antes este camino se saltaba la revisión y una cuenta de
    // Empresas con 2FA entraba por Personas.
    const malPortal = errorDePortal(userRole, user.role);
    if (malPortal) { await logoutUser('portal equivocado'); setMfaCode(''); setErrorMsg(malPortal); return; }
    if (config.maintenanceMode && user.role !== 'admin') {
      await logoutUser('mantenimiento'); setMfaCode(''); setErrorMsg('El sistema se encuentra en mantenimiento. Solo administradores pueden ingresar.'); return;
    }
    onLoginSuccess(user.role as 'business' | 'personal' | 'admin');
  };

  // --- 2FA VERIFICATION SCREEN ---
  if (mfaPending) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#F4F6F9] px-4">
        <div className="mb-8 scale-125">
          <Logo collapsed />
        </div>
        <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-8">
          <div className="text-center mb-8">
            <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-4 border border-slate-200">
              <ShieldCheck className="text-[#0C0E0D]" size={28} />
            </div>
            <h2 className="text-2xl font-bold text-[#0C0E0D]">{passkeyPending ? 'Confirma con tu llave' : 'Verificación en 2 pasos'}</h2>
            <p className="text-slate-900 text-sm mt-2 leading-relaxed">
              {passkeyPending
                ? 'El código de tu app es correcto. Tu cuenta tiene una llave de acceso registrada (huella, Face ID o llave USB): confírmala para entrar.'
                : 'Abre tu app autenticadora (Google Authenticator, Authy, etc.) e ingresa el código de 6 dígitos.'}
            </p>
            {/* De QUÉ cuenta es este código. Si en el navegador quedó la
                sesión de otra persona, aquí se nota antes de escribir nada. */}
            {mfaCuenta && (
              <p className="text-slate-600 text-xs mt-3">
                Cuenta: <b className="text-[#0C0E0D]">{mfaCuenta}</b> · ¿No es la tuya?{' '}
                <button type="button" onClick={() => { cancelMFALogin(); setMfaCode(''); setMfaError(''); }} className="underline font-semibold text-[#0C0E0D]">Entrar con otra cuenta</button>
              </p>
            )}
          </div>

          {avisoReloj}
          {/* Mismo estilo que el aviso del ingreso: oscuro con borde rojo suave. */}
          {mfaError && (
            <div role="alert" className="mb-4"
              style={{ background: '#121413', border: '1px solid rgba(248,113,113,0.28)', borderRadius: 12, padding: '11px 14px', display: 'flex', gap: 10, alignItems: 'center', textAlign: 'left' }}>
              <AlertTriangle size={15} color="#F87171" style={{ flexShrink: 0 }} />
              <span style={{ fontSize: 13, color: '#F4F4F2', lineHeight: 1.45 }}>{mfaError}</span>
            </div>
          )}

          {passkeyPending ? (
            <button
              onClick={handlePasskey}
              disabled={mfaLoading}
              className="w-full h-12 bg-[#0C0E0D] hover:bg-[#161A17] text-white font-bold rounded-lg disabled:opacity-50 transition-colors mb-4"
            >
              {mfaLoading ? 'Verificando…' : 'Confirmar con mi llave'}
            </button>
          ) : (<>
          {/* Al completar los seis dígitos se verifica solo: tener que tocar
              "Verificar" con el código ya puesto es un paso de más justo donde
              la gente ya está esperando. El botón se queda para quien prefiera
              tocarlo y para reintentar. */}
          <div className="mb-6">
            <CodeInput
              value={mfaCode}
              onChange={setMfaCode}
              onComplete={() => { if (!mfaLoading) handleVerify2FA(); }}
              status={mfaLoading ? 'verifying' : mfaError ? 'error' : 'idle'}
              tone="light"
              autoFocus
              disabled={mfaLoading}
              aria="Código de verificación en dos pasos"
            />
          </div>

          <button
            onClick={handleVerify2FA}
            disabled={mfaCode.length !== 6 || mfaLoading}
            className="w-full h-12 bg-[#0C0E0D] hover:bg-[#161A17] font-bold rounded-lg disabled:opacity-50 transition-colors mb-4 shadow-lg shadow-green-900/20"
          >
            {mfaLoading ? 'Verificando...' : 'Verificar'}
          </button>
          </>)}

          <button
            onClick={() => { cancelMFALogin(); setMfaCode(''); setMfaError(''); }}
            className="w-full text-center text-slate-800 text-sm hover:text-slate-800 transition-colors"
          >
            Cancelar e iniciar sesión nuevamente
          </button>
        </div>
      </div>
    );
  }

  // --- NORMAL LOGIN SCREEN ---
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[#F4F6F9] px-4 relative">

      <button
        onClick={onBack}
        className="absolute top-6 left-6 flex items-center gap-2 text-slate-800 hover:text-[#0C0E0D] transition-colors font-medium text-sm"
      >
        <ArrowLeft size={18} />
        Volver al inicio
      </button>

      <div className="mb-8 cursor-pointer anim-fade-in" onClick={onBack} title="Volver a la página principal">
        <Logo />
      </div>

      <h1 className="text-2xl font-bold text-[#0C0E0D] text-center mb-10 anim-fade-up">
        {userRole === 'business' ? <>¡Te damos la bienvenida a Lincoin<br />empresas!</>
          : userRole === 'contador' ? <>{revisor ? 'Revisor fiscal' : 'Contabilidad'}<br /><span className="text-base font-semibold text-slate-600">Entra con tu cuenta y luego escribe el ID de la empresa</span></>
          : <>¡Te damos la bienvenida a Lincoin!</>}
      </h1>

      {config.maintenanceMode && (
        <div className="bg-yellow-50 border border-yellow-100 text-yellow-700 p-4 rounded-xl flex items-center gap-3 max-w-md w-full mb-6">
          <AlertTriangle className="shrink-0" />
          <div className="text-sm">
            <p className="font-bold">Sistema en Mantenimiento</p>
            <p>El acceso está restringido temporalmente.</p>
          </div>
        </div>
      )}

      {avisoReloj}
      {/* El motivo de la pantalla (App) o el del contexto: una sesión que se
          abrió con contraseña y se cerró, o un proveedor sin configurar. */}
      {(errorMsg ?? loginErrorDetail) && <AvisoIngreso texto={(errorMsg ?? loginErrorDetail)!} />}

      <div className="w-full max-w-md space-y-6">
        <BotonesIngreso onProveedor={p => loginConProveedor(p, portal)} />

        <p className="text-xs text-slate-500 leading-relaxed text-center">
          Al continuar aceptas los <a href="/terminos" target="_blank" rel="noopener noreferrer" className="underline text-slate-700">Términos y Condiciones</a>,
          la <a href="/privacidad" target="_blank" rel="noopener noreferrer" className="underline text-slate-700">Política de Tratamiento de Datos Personales</a> y
          la <a href="/sarlaft" target="_blank" rel="noopener noreferrer" className="underline text-slate-700">Política SARLAFT</a> de Lincoin.
        </p>

        <div className="text-sm text-center pt-1 text-slate-900">
          ¿Eres nuevo? <button onClick={onRegisterClick} className="text-[#0C0E0D] font-bold hover:underline">{userRole === 'contador' ? (revisor ? 'Crea tu cuenta de revisor fiscal' : 'Crea tu cuenta de contador') : 'Regístrate'}</button>
        </div>
      </div>
    </div>
  );
};
