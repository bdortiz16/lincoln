import React, { useState, useEffect } from 'react';
import { ChevronDown, ArrowLeft, Users } from 'lucide-react';
import { Logo } from './Logo';
import { useDatabase, CLAVE_REGISTRO } from '../context/DatabaseContext';
import { FlagImg } from './FlagImg';
import { BotonesIngreso } from './BotonesIngreso';
import type { ProveedorIngreso } from '../lib/ingreso';

// 22 dic, el dueño: "solo sea por Google o Apple en todos lados". El registro
// ya no pide correo ni contraseña: la cuenta la crea el primer ingreso con
// Google o Apple. Lo que hay que saber ANTES (nombre legal y país de la
// empresa, tipo de operador, referido) y la aceptación de términos se piden
// aquí y viajan en `lincoin_registro` hasta que la cuenta nace
// (DatabaseContext → aplicarDatosRegistro).

interface RegisterProps {
  onSuccess: (email: string) => void;
  onLoginClick: () => void;
  onBack: () => void;
  userRole?: 'business' | 'personal';
  /** Registro desde Empresas → Contabilidad: misma cuenta simple, otro título. */
  esContador?: boolean;
  /** Entró por «Revisor fiscal»: misma cuenta que el contador, otro título. */
  revisor?: boolean;
}

const countries = [
  { name: 'Perú', code: '+51', countryCode: 'PE' },
  { name: 'Chile', code: '+56', countryCode: 'CL' },
  { name: 'Colombia', code: '+57', countryCode: 'CO' },
  { name: 'México', code: '+52', countryCode: 'MX' },
  { name: 'Brasil', code: '+55', countryCode: 'BR' },
];

// Ejemplo del panel derecho: una empresa cobra por llave Bre-B y le paga a un
// proveedor. (1 nov: antes mostraba USDT → pesos; Lincoin ahora es una
// pasarela de pagos para empresas en Colombia.)
const simulationData = [
  { id: 1, available: 'Cuenta de tu empresa · COP', send: { amount: '1.200.000', currency: 'COP' }, receive: { amount: '4.850.000', currency: 'COP' } },
  { id: 2, available: 'Cuenta de tu empresa · COP', send: { amount: '3.400.000', currency: 'COP' }, receive: { amount: '980.000', currency: 'COP' } },
  { id: 3, available: 'Cuenta de tu empresa · COP', send: { amount: '650.000', currency: 'COP' }, receive: { amount: '2.150.000', currency: 'COP' } },
];

export const Register: React.FC<RegisterProps> = ({ onLoginClick, onBack, userRole = 'business', esContador = false, revisor = false }) => {
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [referralCode, setReferralCode] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [companyCountry, setCompanyCountry] = useState('');
  // Operadores (clientes de nuestros clientes): se registran como persona
  // natural o como empresa. Define qué datos y documentos se les piden.
  const [tipoOperador, setTipoOperador] = useState<'persona' | 'empresa'>('persona');
  const [razonSocial, setRazonSocial] = useState('');
  const esOperador = userRole === 'personal' && !esContador;

  const { loginConProveedor, loginErrorDetail } = useDatabase();

  // Simulation State
  const [currentSimIndex, setCurrentSimIndex] = useState(0);
  const [isAnimating, setIsAnimating] = useState(false);

  // Rotation Effect
  useEffect(() => {
    const interval = setInterval(() => {
      setIsAnimating(true); 
      setTimeout(() => {
        setCurrentSimIndex((prev) => (prev + 1) % simulationData.length);
        setIsAnimating(false); 
      }, 300); 
    }, 5000);

    return () => clearInterval(interval);
  }, []);

  const currentSim = simulationData[currentSimIndex];

  // Lo que falta para poder seguir (la misma revisión que hacía el registro
  // con contraseña, 6 nov: sin nombre la cuenta quedaba "Empresa Nueva" y sin
  // país se facturaba como colombiana). null = todo listo.
  const falta: string | null = !privacyAccepted
    ? 'Acepta los términos y las políticas para continuar.'
    : userRole === 'business' && (companyName.match(/\p{L}/gu) ?? []).length < 3
      ? 'Escribe el nombre legal de tu empresa (mínimo 3 letras).'
      : userRole === 'business' && !companyCountry
        ? 'Elige el país de constitución de tu empresa.'
        : esOperador && tipoOperador === 'empresa' && razonSocial.trim().length < 3
          ? 'Escribe la razón social de tu empresa.'
          : null;

  const registrarse = async (p: ProveedorIngreso): Promise<string | null> => {
    if (falta) return falta;
    try {
      localStorage.setItem(CLAVE_REGISTRO, JSON.stringify({
        at: Date.now(),
        nombre: userRole === 'business' ? companyName.trim() : esOperador && tipoOperador === 'empresa' ? razonSocial.trim() : '',
        country: userRole === 'business' ? companyCountry : '',
        tipoOperador: esOperador ? tipoOperador : null,
        referralCode: referralCode.trim(),
      }));
      // El tipo de operador también lo lee el portal al pedir la autorización.
      if (esOperador) localStorage.setItem('lincoin_tipo_operador', tipoOperador);
    } catch { /* sin almacenamiento: la cuenta nace igual; los datos se piden después */ }
    return loginConProveedor(p, userRole === 'business' ? 'business' : esContador ? 'contador' : 'personal');
  };

  const casillaLegal = (id: string) => (
    <div className="flex items-start gap-3">
      <input type="checkbox" id={id} checked={privacyAccepted} onChange={(e) => setPrivacyAccepted(e.target.checked)}
        className="mt-1 w-4 h-4 rounded border-slate-500 cursor-pointer" />
      {/* La aceptación queda guardada con la versión de estos documentos
          (lib/datosLegales.ts) cuando la cuenta nace. */}
      <label htmlFor={id} className="text-xs text-slate-900 cursor-pointer leading-relaxed">
        Acepto los <a href="/terminos" target="_blank" rel="noopener noreferrer" className="text-[#0C0E0D] font-semibold underline">Términos y Condiciones</a>,
        la <a href="/privacidad" target="_blank" rel="noopener noreferrer" className="text-[#0C0E0D] font-semibold underline">Política de Tratamiento de Datos Personales</a> (incluida
        la autorización para tratar mis datos) y la <a href="/sarlaft" target="_blank" rel="noopener noreferrer" className="text-[#0C0E0D] font-semibold underline">Política SARLAFT</a> de Lincoin.
      </label>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-white">
      
      {/* LEFT SIDE: Form */}
      <div className="w-full lg:w-1/2 p-8 md:p-12 lg:p-16 flex flex-col overflow-y-auto relative">
        
        <button 
            onClick={onBack}
            className="absolute top-6 left-6 md:top-8 md:left-8 flex items-center gap-2 text-slate-800 hover:text-[#0C0E0D] transition-colors font-medium text-sm z-10"
        >
            <ArrowLeft size={18} />
            Volver al inicio
        </button>

        <div className="mb-8 flex justify-center lg:justify-start mt-8">
            <div className="scale-110">
                <Logo collapsed />
            </div>
        </div>

        {loginErrorDetail && (
            <div role="alert" className="px-4 py-3 rounded-lg text-sm mb-4 w-full max-w-lg mx-auto lg:mx-0 font-medium"
                style={{ background: '#121413', border: '1px solid rgba(248,113,113,0.28)', color: '#F4F4F2' }}>
                {loginErrorDetail}
            </div>
        )}

        {userRole === 'personal' ? (
            /* PERSONAL FORM */
            <div className="space-y-6 max-w-lg mx-auto lg:mx-0 w-full animate-in fade-in duration-500">
                <h1 className="text-2xl font-bold text-[#0C0E0D] text-center lg:text-left mb-4">
                  {esContador ? (revisor ? 'Crea tu cuenta de revisor fiscal' : 'Crea tu cuenta para Contabilidad') : 'Regístrate como operador'}
                </h1>

                {esOperador && (
                    <div className="space-y-3">
                        <p className="text-sm text-slate-900 font-semibold">¿Cómo te vas a registrar?</p>
                        <div className="grid grid-cols-2 gap-3">
                            {([['persona', 'Persona natural', 'Con tu cédula'], ['empresa', 'Empresa', 'Con el NIT de tu empresa']] as const).map(([v, t, d]) => (
                                <button key={v} type="button" onClick={() => setTipoOperador(v)}
                                    className="text-left rounded-lg px-4 py-3 transition-colors"
                                    style={{ border: `1.5px solid ${tipoOperador === v ? '#4ADE80' : 'rgba(255,255,255,0.16)'}`, background: tipoOperador === v ? 'rgba(74,222,128,0.08)' : 'rgba(255,255,255,0.03)' }}>
                                    <span className="block text-sm font-bold" style={{ color: '#F4F4F2' }}>{t}</span>
                                    <span className="block text-xs mt-0.5" style={{ color: '#878E88' }}>{d}</span>
                                </button>
                            ))}
                        </div>
                        {tipoOperador === 'empresa' && (
                            <div className="relative">
                                <input
                                    type="text"
                                    value={razonSocial}
                                    onChange={(e) => setRazonSocial(e.target.value.slice(0, 120))}
                                    className="peer w-full h-12 px-4 border border-slate-500 rounded-lg text-slate-900 focus:outline-none focus:border-[#5d87ff] focus:ring-1 focus:ring-[#5d87ff] bg-white pt-3"
                                    placeholder=" "
                                />
                                <label className="absolute left-4 top-0.5 text-[10px] text-slate-900 font-semibold transition-all peer-placeholder-shown:top-3.5 peer-placeholder-shown:text-sm peer-placeholder-shown:text-slate-800 peer-focus:top-0.5 peer-focus:text-[10px] peer-focus:text-[#5d87ff]">
                                    Razón social de la empresa
                                </label>
                            </div>
                        )}
                    </div>
                )}

                {/* Referral Code Field */}
                {!esContador && (
                <div className="relative">
                    <input
                        type="text"
                        value={referralCode}
                        onChange={(e) => setReferralCode(e.target.value)}
                        className="peer w-full h-12 px-4 border border-slate-500 rounded-lg text-slate-900 focus:outline-none focus:border-[#5d87ff] focus:ring-1 focus:ring-[#5d87ff] bg-white pt-3 pl-10"
                        placeholder=" "
                    />
                    <Users className="absolute left-3 top-3.5 text-slate-800" size={18} />
                    <label className="absolute left-10 top-0.5 text-[10px] text-slate-900 font-semibold transition-all peer-placeholder-shown:top-3.5 peer-placeholder-shown:text-sm peer-placeholder-shown:text-slate-800 peer-focus:top-0.5 peer-focus:text-[10px] peer-focus:text-[#5d87ff]">
                        Código de referido (Opcional)
                    </label>
                </div>
                )}

                {casillaLegal('privacy')}

                <BotonesIngreso accion="registrarse" onProveedor={registrarse} deshabilitado={!!falta} motivoDeshabilitado={falta ?? undefined} />
                {falta && <p className="text-xs text-slate-500 -mt-2">{falta}</p>}

                <div className="text-center text-sm text-slate-900 mt-8">
                    ¿Ya tienes una cuenta {esContador ? 'de contabilidad o revisor' : 'de operador'}? <button onClick={onLoginClick} className="text-[#5d87ff] font-bold underline hover:text-[#0C0E0D]">Iniciar sesión</button>
                </div>
            </div>
        ) : (
            /* BUSINESS FORM */
            <div className="space-y-5 max-w-lg mx-auto lg:mx-0 w-full animate-in fade-in duration-500">
                <h1 className="text-2xl font-bold text-[#0C0E0D] text-center lg:text-left mb-4">
                  Registra tu cuenta Lincoin Empresas
                </h1>

                 <div className="relative">
                    <input
                        type="text"
                        value={companyName}
                        onChange={(e) => setCompanyName(e.target.value)}
                        className="peer w-full h-12 px-4 border border-slate-500 rounded-lg text-slate-900 focus:outline-none focus:border-[#0C0E0D] focus:ring-1 focus:ring-[#0C0E0D] bg-white pt-3"
                        placeholder=" "
                    />
                    <label className="absolute left-4 top-0.5 text-[10px] text-slate-900 font-semibold transition-all peer-placeholder-shown:top-3.5 peer-placeholder-shown:text-sm peer-placeholder-shown:text-slate-800 peer-focus:top-0.5 peer-focus:text-[10px] peer-focus:text-[#0C0E0D]">
                        Nombre legal de la empresa
                    </label>
                </div>

                <div className="relative">
                    <select
                        value={companyCountry}
                        onChange={(e) => setCompanyCountry(e.target.value)}
                        className="w-full h-12 px-4 border border-slate-500 rounded-lg text-slate-900 focus:outline-none focus:border-[#0C0E0D] bg-white appearance-none cursor-pointer"
                    >
                        <option value="" disabled>País de constitución de la empresa</option>
                        {countries.map(country => (
                            <option key={country.name} value={country.name}>
                                {country.name}
                            </option>
                        ))}
                    </select>
                    <ChevronDown className="absolute right-4 top-4 text-slate-800 pointer-events-none" size={16} />
                </div>

                {casillaLegal('businessPrivacy')}

                <BotonesIngreso accion="registrarse" onProveedor={registrarse} deshabilitado={!!falta} motivoDeshabilitado={falta ?? undefined} />
                {falta && <p className="text-xs text-slate-500 -mt-2">{falta}</p>}

                <div className="text-center text-sm text-slate-900 mt-6">
                    ¿Ya tienes una cuenta? <button onClick={onLoginClick} className="text-[#0C0E0D] font-bold">Inicia sesión</button>
                </div>
            </div>
        )}
      </div>

      {/* LADO DERECHO: gráfico de marca Lincoin (oculto en móvil) */}
      <div className="hidden lg:flex w-1/2 relative overflow-hidden items-center justify-center p-12"
           style={{ background: 'linear-gradient(160deg, #161A17 0%, #0C0E0D 55%, #070808 100%)' }}>
        {/* Glow verde puntual */}
        <div className="absolute -top-24 -right-16 w-80 h-80 rounded-full pointer-events-none"
             style={{ background: 'radial-gradient(circle, rgba(74,222,128,0.14), transparent 65%)' }} />
        <div className="relative z-10 max-w-lg w-full">
            <div className="relative mb-12 min-h-[220px]">
                <div className={`rounded-2xl p-6 relative transition-all duration-300 ease-in-out transform ${isAnimating ? 'opacity-60 scale-[0.98]' : 'opacity-100 scale-100'}`}
                     style={{ background: '#121413', border: '1px solid rgba(255,255,255,0.08)', boxShadow: '0 30px 80px rgba(0,0,0,0.55)' }}>
                    <div className="flex items-center gap-2 text-xs font-semibold mb-4" style={{ color: '#878E88' }}>
                        <span style={{ width: 7, height: 7, borderRadius: 999, background: '#4ADE80', display: 'inline-block' }} />
                        <span>{currentSim.available}</span>
                    </div>
                    <div className="rounded-xl p-4 mb-2 flex justify-between items-center" style={{ background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.06)' }}>
                        <div>
                            <p className="text-xs mb-1" style={{ color: '#4ADE80' }}>Te pagan por llave Bre-B</p>
                            <p className="text-2xl font-bold transition-all duration-300" style={{ color: '#F4F4F2' }}>+$ {currentSim.send.amount}</p>
                        </div>
                        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all duration-300" style={{ background: 'rgba(74,222,128,0.12)', border: '1px solid rgba(74,222,128,0.3)' }}>
                            <span className="font-bold" style={{ color: '#4ADE80', fontSize: 12 }}>Recibido</span>
                        </div>
                    </div>
                    <div className="rounded-xl p-4 flex justify-between items-center" style={{ background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.06)' }}>
                         <div>
                            <p className="text-xs mb-1" style={{ color: '#878E88' }}>Pagas a un proveedor · Bre-B</p>
                            <p className="text-2xl font-bold transition-all duration-300" style={{ color: '#F4F4F2' }}>−$ {currentSim.receive.amount}</p>
                        </div>
                        <div className="flex items-center gap-2 transition-all duration-300">
                            <FlagImg code={currentSim.receive.currency} className="w-5 h-3.5 object-cover rounded-sm" />
                            <span className="font-bold" style={{ color: '#F4F4F2' }}>{currentSim.receive.currency}</span>
                        </div>
                    </div>
                </div>
            </div>
            <div className="text-center">
                <h2 className="text-3xl font-bold mb-4" style={{ color: '#F4F4F2', letterSpacing: '-0.5px' }}>
                    Cobra y paga, <span style={{ color: '#4ADE80' }}>en segundos</span>
                </h2>
                <p className="leading-relaxed text-sm max-w-md mx-auto" style={{ color: '#878E88' }}>
                    Recibe pagos por llave Bre-B o link de pago, y paga a proveedores y nómina en cualquier banco de Colombia por Bre-B o ACH. Todo desde una sola cuenta empresarial.
                </p>
            </div>
        </div>
      </div>
    </div>
  );
};