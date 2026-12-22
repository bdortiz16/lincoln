import React from 'react';
import { Terminal, AlertTriangle } from 'lucide-react';
import { supabasePersonas, isSupabasePersonasConfigured, personasAuth } from '../../lib/supabaseClient';
import { entrarConProveedor, type ProveedorIngreso } from '../../lib/ingreso';
import { BotonesIngreso } from '../BotonesIngreso';

interface PersonasAdminLoginProps {
    onLoginSuccess: () => void;
    /** Por qué se cerró la sesión (p. ej. se abrió con contraseña). */
    aviso?: string | null;
}

const BG = '#070808';      // navy más oscuro que la web de Empresas
const BG_CARD = '#111827';
const BORDER = '#1F2937';
const TEAL = '#4ADE80';
const TEXT_MUTED = '#64748B';

/**
 * Login del panel de admin Personas.
 *
 * Diseño intencionalmente distinto a la web pública de Empresas:
 *  - Fondo muy oscuro (no gradiente bonito)
 *  - Tipografía monoespaciada (look "consola/backend")
 *  - Sin logo LINCOIN grande (para no confundirse con la web pública)
 *  - Etiquetas claras: BACKEND · PERSONAS · ADMIN
 */
// 22 dic, el dueño: "solo sea por Google o Apple en todos lados". Aquí ya no
// hay correo ni contraseña. Al volver del proveedor, PersonasAdminApp lee la
// sesión y revisa admin_role como siempre (onLoginSuccess ya no hace falta:
// la página se recarga al volver).
export const PersonasAdminLogin: React.FC<PersonasAdminLoginProps> = ({ aviso = null }) => {
    const error = !isSupabasePersonasConfigured
        ? 'Supabase Personas no está configurado. Revisa VITE_SUPABASE_PERSONAS_URL y VITE_SUPABASE_PERSONAS_ANON_KEY en las variables de compilación del hosting (Cloudflare → Worker lincoln).'
        : aviso;
    const entrar = (p: ProveedorIngreso) => entrarConProveedor(supabasePersonas as any, p, {
        url: personasAuth.url, anon: personasAuth.anon, redirectTo: `${window.location.origin}/admin-personas`,
    });

    return (
        <div
            className="min-h-screen w-full flex items-center justify-center p-4"
            style={{
                backgroundColor: BG,
                backgroundImage: 'radial-gradient(circle at 50% 0%, rgba(45,212,191,0.08) 0%, transparent 50%)',
                fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace',
            }}
        >
            <div className="w-full max-w-md">

                {/* Header — etiquetas tipo "backend" */}
                <div className="mb-6">
                    <div className="flex items-center gap-2 mb-3">
                        <Terminal size={14} color={TEAL} />
                        <span style={{ color: TEAL, fontSize: '11px', letterSpacing: '0.2em' }}>
                            Lincoin · INTERNAL
                        </span>
                    </div>
                    <h1 className="text-white font-bold" style={{ fontSize: '20px', letterSpacing: '-0.01em' }}>
                        Backend · Personas
                    </h1>
                    <p style={{ color: TEXT_MUTED, fontSize: '13px', marginTop: '4px' }}>
                        Panel de operaciones para usuarios de la app móvil
                    </p>
                </div>

                {/* Card */}
                <div
                    className="rounded-lg overflow-hidden"
                    style={{
                        backgroundColor: BG_CARD,
                        border: `1px solid ${BORDER}`,
                    }}
                >
                    {/* Barra superior tipo IDE/terminal */}
                    <div
                        className="flex items-center gap-2 px-4 py-2.5"
                        style={{ borderBottom: `1px solid ${BORDER}`, backgroundColor: '#0C0E0D' }}
                    >
                        <div className="flex gap-1.5">
                            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: '#EF4444' }} />
                            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: '#F59E0B' }} />
                            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: '#22C55E' }} />
                        </div>
                        <span style={{ color: TEXT_MUTED, fontSize: '11px', marginLeft: '8px' }}>
                            ~/lincoin-personas/admin
                        </span>
                    </div>

                    <div className="p-6">
                        {error && (
                            <div
                                className="mb-4 flex items-start gap-2 rounded-md p-3"
                                style={{ backgroundColor: '#3F1D1D', border: '1px solid #7F1D1D' }}
                            >
                                <AlertTriangle size={14} color="#FCA5A5" className="mt-0.5 shrink-0" />
                                <p style={{ color: '#FCA5A5', fontSize: '12px', lineHeight: 1.5 }}>{error}</p>
                            </div>
                        )}

                        <p className="mb-4" style={{ color: TEAL, fontSize: '10px', letterSpacing: '0.15em' }}>$ AUTENTICAR CON</p>
                        <div style={{ fontFamily: "'Archivo', system-ui, sans-serif" }}>
                            <BotonesIngreso onProveedor={entrar} deshabilitado={!isSupabasePersonasConfigured} />
                        </div>
                    </div>

                    {/* Footer del card */}
                    <div
                        className="px-6 py-3 flex items-center justify-between"
                        style={{ borderTop: `1px solid ${BORDER}`, backgroundColor: '#0C0E0D' }}
                    >
                        <span style={{ color: TEXT_MUTED, fontSize: '10px', letterSpacing: '0.1em' }}>
                            DB: lincoin-personas
                        </span>
                        <span style={{ color: '#22C55E', fontSize: '10px', letterSpacing: '0.1em' }}>
                            ● ONLINE
                        </span>
                    </div>
                </div>

                {/* Aviso debajo */}
                <div className="mt-6 text-center">
                    <p style={{ color: TEXT_MUTED, fontSize: '11px', lineHeight: 1.6 }}>
                        Acceso restringido a personal autorizado.<br />
                        Entra con la cuenta de Google o Apple que tiene el rol de administrador.
                    </p>
                </div>

            </div>
        </div>
    );
};
