import { createClient } from '@supabase/supabase-js';

// Candado de sesión DESACTIVADO (no-op). supabase-js usa navigator.locks
// para coordinar el refresh del token entre pestañas; con varias pestañas
// de Lincoin abiertas el candado se "roba" entre ellas y aborta o cuelga
// peticiones en curso ("AbortError: Lock broken by another request with
// the 'steal' option") — el panel quedaba en "Cargando" eterno. Sin
// candado cada pestaña refresca por su cuenta; Supabase tolera refresh
// concurrente (ventana de reuso de ~10 s del refresh token).
const noLock = async <R,>(_name: string, _acquireTimeout: number, fn: () => Promise<R>): Promise<R> => fn();

// =====================================================
// EMPRESAS (Business) — Proyecto principal
// =====================================================
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

const isUrlConfigured = !!SUPABASE_URL && SUPABASE_URL.startsWith('https://');
const isKeyConfigured = !!SUPABASE_ANON_KEY;

export const isSupabaseConfigured = isUrlConfigured && isKeyConfigured;

if (!isSupabaseConfigured) {
    console.warn('Supabase Empresas no está configurado. Revisa VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.');
}

const validUrl = isSupabaseConfigured ? SUPABASE_URL : 'https://placeholder.supabase.co';
const validKey = isSupabaseConfigured ? SUPABASE_ANON_KEY : 'placeholder-key';

// ── Enlace del correo para crear o recuperar la contraseña ──────────────
// Llega como #access_token=…&type=recovery. El cliente de Supabase (abajo)
// lee ese token y BORRA el hash apenas se crea, y emite PASSWORD_RECOVERY en
// ese momento. El panel de colaboradores se carga después (lazy): ya no veía
// ni el hash ni el evento, la sesión del enlace quedaba como una sesión
// normal y la pantalla decía "tu sesión no es de administrador" en vez de
// pedir la contraseña (visto el 2026-11-04 con la primera invitación). Por
// eso se anota AQUÍ, antes de crear el cliente, y en sessionStorage para que
// sobreviva una recarga de la pestaña. Si el enlace venció o ya se usó,
// Supabase vuelve con #error_code=…: también se anota, para decirlo.
const CLAVE_ENLACE = 'lincoin_enlace_clave';
export const enlaceClave: { abierto: boolean; error: 'vencido' | string | null } = (() => {
    try {
        const crudo = `${window.location.hash || ''}&${window.location.search || ''}`.replace(/[#?]/g, '&');
        const p = new URLSearchParams(crudo);
        const codigo = p.get('error_code') || p.get('error');
        if (codigo) {
            const texto = `${codigo} ${p.get('error_description') || ''}`;
            return { abierto: false, error: /expired|invalid|otp/i.test(texto) ? 'vencido' : codigo };
        }
        if (p.get('type') === 'recovery' || p.get('type') === 'invite') {
            try { sessionStorage.setItem(CLAVE_ENLACE, '1'); } catch { /* sin almacenamiento: vale para esta carga */ }
            return { abierto: true, error: null };
        }
        let guardado = false;
        try { guardado = sessionStorage.getItem(CLAVE_ENLACE) === '1'; } catch { /* */ }
        return { abierto: guardado, error: null };
    } catch { return { abierto: false, error: null }; }
})();
// La invitación de colaboradores llega con el token en ?invitacion= y se usa
// al tocar un botón (verifyOtp). Esto deja la marca para que, al recargar, la
// pantalla abra el formulario de crear contraseña igual que con el enlace viejo.
export const marcarEnlaceClave = () => {
    enlaceClave.abierto = true;
    try { sessionStorage.setItem(CLAVE_ENLACE, '1'); } catch { /* */ }
};
export const olvidarEnlaceClave = () => {
    enlaceClave.abierto = false;
    try { sessionStorage.removeItem(CLAVE_ENLACE); } catch { /* */ }
};

// Desde el 22 dic se entra solo con Google o Apple: la sesión vuelve en la
// dirección. Los dos clientes la leerían a la vez y el primero la borraría
// de la barra; en /admin-personas la toma el cliente de Personas y en el
// resto el de Empresas, nunca los dos.
const EN_ADMIN_PERSONAS = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin-personas');

// Cliente Empresas (web) — usado por la app web actual
export const supabase = createClient(validUrl, validKey, {
    auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: !EN_ADMIN_PERSONAS,
        lock: noLock,
    },
    global: {
        headers: { 'x-my-custom-header': 'lincoin-empresas' },
    },
});

// =====================================================
// PERSONAS — Proyecto separado (para app móvil + admin de personas)
// =====================================================
// Si no hay proyecto Personas dedicado, se usa el mismo proyecto que Empresas
// (setup de un solo Supabase). Los componentes de /admin-personas ya hacen este
// mismo fallback, así que el cliente lo replica para ser consistente.
const SUPABASE_PERSONAS_URL = (import.meta.env.VITE_SUPABASE_PERSONAS_URL || import.meta.env.VITE_SUPABASE_URL) as string;
const SUPABASE_PERSONAS_ANON_KEY = (import.meta.env.VITE_SUPABASE_PERSONAS_ANON_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY) as string;

const isPersonasUrlConfigured = !!SUPABASE_PERSONAS_URL && SUPABASE_PERSONAS_URL.startsWith('https://');
const isPersonasKeyConfigured = !!SUPABASE_PERSONAS_ANON_KEY;

export const isSupabasePersonasConfigured = isPersonasUrlConfigured && isPersonasKeyConfigured;

if (!isSupabasePersonasConfigured) {
    console.warn('Supabase Personas no está configurado. Agrega VITE_SUPABASE_PERSONAS_URL y VITE_SUPABASE_PERSONAS_ANON_KEY en las variables de compilación del hosting (Cloudflare → Worker lincoln).');
}

const validPersonasUrl = isSupabasePersonasConfigured ? SUPABASE_PERSONAS_URL : 'https://placeholder-personas.supabase.co';
const validPersonasKey = isSupabasePersonasConfigured ? SUPABASE_PERSONAS_ANON_KEY : 'placeholder-key-personas';

// Para abrir el ingreso con Google o Apple del admin de Personas
// (PersonasAdminLogin), que pregunta a ESTE proyecto qué proveedores tiene.
export const personasAuth = { url: validPersonasUrl, anon: validPersonasKey };

// Cliente Personas — usado por:
//  - App móvil Android (vía Kotlin SDK con sus propias credenciales)
//  - Panel de admin de Personas en /admin-personas
export const supabasePersonas = createClient(validPersonasUrl, validPersonasKey, {
    auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: 'lincoin-personas-auth', // separa la sesión del cliente principal
        detectSessionInUrl: EN_ADMIN_PERSONAS,
        lock: noLock,
    },
    global: {
        headers: { 'x-my-custom-header': 'lincoin-personas' },
    },
});

// =====================================================
// SESIÓN VIGENTE EN TODAS LAS LLAMADAS A SUPABASE
// =====================================================
// Muchas pantallas arman su propio fetch a /functions/v1 o /rest/v1 con el
// token guardado en localStorage. Ese token puede estar vencido: el navegador
// deja de renovarlo con la pestaña oculta y, al volver, lo renueva tarde. El
// resultado eran 401 sueltos — una inscripción que no llegaba, una
// conversión que caía al camino de error. En vez de tocar cada llamada, se
// intercepta acá: si el token de usuario que viaja vence en menos de un
// minuto, se renueva la sesión y se manda el nuevo.
let renovando: Promise<string | null> | null = null;
function vencePronto(token: string): boolean {
    try {
        const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (p?.role !== 'authenticated' || !p?.exp) return false;
        return Number(p.exp) * 1000 - Date.now() < 60_000;
    } catch { return false; }
}
function renovarUnaVez(): Promise<string | null> {
    if (!renovando) {
        renovando = supabase.auth.refreshSession()
            .then(r => r.data?.session?.access_token ?? null)
            .catch(() => null)
            .finally(() => { setTimeout(() => { renovando = null; }, 5000); });
    }
    return renovando;
}
if (typeof window !== 'undefined' && isSupabaseConfigured && !(window as any).__lcFetchSesion) {
    (window as any).__lcFetchSesion = true;
    const fetchOriginal = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        try {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
            if (url.startsWith(SUPABASE_URL) && (url.includes('/functions/v1/') || url.includes('/rest/v1/'))) {
                const h = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
                const auth = h.get('Authorization') ?? h.get('authorization') ?? '';
                const tok = auth.replace(/^Bearer\s+/i, '');
                if (tok && vencePronto(tok)) {
                    const nuevo = await renovarUnaVez();
                    if (nuevo) {
                        h.set('Authorization', `Bearer ${nuevo}`);
                        if (input instanceof Request) return fetchOriginal(new Request(input, { ...init, headers: h }));
                        return fetchOriginal(input, { ...init, headers: h });
                    }
                }
            }
        } catch { /* ante cualquier duda, la llamada sale tal cual */ }
        return fetchOriginal(input as any, init);
    };
}
