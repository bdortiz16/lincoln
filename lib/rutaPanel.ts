// A qué puerta del panel se manda una cuenta 'admin' que entró por la app de
// clientes. El dueño y el equipo comparten el rol 'admin' en `users`; lo que
// los distingue es la marca `colaborador` que pone la invitación
// (equipo_invitar / equipo_reenviar en admin-data). Antes todo admin iba a
// /admin-empresas y la colaboradora caía en el ingreso "Admin Empresas" en vez
// del suyo (visto el 2026-11-05).
//
// Es solo la puerta: los permisos los decide el servidor (`mi_acceso`), y el
// panel corrige la dirección si el rol real no coincide con la marca.
// ── admin.lincoin.me (11 dic) ───────────────────────────────────────────
// El panel se separa de la app de clientes en su propio subdominio: otra
// sesión guardada, otro origen. En admin.lincoin.me todo es panel: la raíz
// es el de empresas, /colaborador la entrada del equipo y /personas el de
// personas. Las direcciones viejas de lincoin.me (/admin-empresas, /admin,
// /colaboradores, /admin-personas) siguen funcionando mientras se hace el
// cambio, para no dejar a nadie afuera.
export const esHostAdmin = (host?: string): boolean => {
    const h = host ?? (typeof window !== 'undefined' ? window.location.hostname : '');
    return /^admin\./i.test(String(h || ''));
};
export type Panel = 'personas' | 'empresas' | 'colaboradores' | null;
export function panelDeLaDireccion(host?: string, path?: string): Panel {
    const p = path ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
    if (esHostAdmin(host)) {
        if (/^\/(admin-)?personas(\/|$)/.test(p)) return 'personas';
        if (/^\/colaborador(es)?\/?$/.test(p)) return 'colaboradores';
        return 'empresas';
    }
    if (p.startsWith('/admin-personas')) return 'personas';
    if (/^\/colaboradores\/?$/.test(p)) return 'colaboradores';
    if (p === '/admin-empresas' || p === '/admin') return 'empresas';
    return null;
}
// ¿Esta pestaña es el panel de empresas o el de colaboradores (el mismo)?
export const esPanelEmpresas = (): boolean => {
    const x = panelDeLaDireccion();
    return x === 'empresas' || x === 'colaboradores';
};

// Las puertas, según dónde se esté: en el subdominio, /colaborador y /;
// en lincoin.me, las de siempre.
export const RUTA_COLABORADORES_PRINCIPAL = '/colaboradores';
export const RUTA_ADMIN_PRINCIPAL = '/admin-empresas';
export const rutaColaboradores = (): string => esHostAdmin() ? '/colaborador' : RUTA_COLABORADORES_PRINCIPAL;
export const rutaAdmin = (): string => esHostAdmin() ? '/' : RUTA_ADMIN_PRINCIPAL;
export const RUTA_COLABORADORES = RUTA_COLABORADORES_PRINCIPAL;
export const RUTA_ADMIN = RUTA_ADMIN_PRINCIPAL;

// ── Solo desde el subdominio (11 dic) ───────────────────────────────────
// El panel ya no abre en lincoin.me (ni app./neo./www.): esas direcciones
// mandan a admin.lincoin.me con la ruta equivalente. Solo en los dominios
// de Lincoin; en local (localhost) y en las vistas previas de Cloudflare
// todo sigue como antes para poder probar.
export const ORIGEN_PANEL = 'https://admin.lincoin.me';
export const esDominioLincoin = (host?: string): boolean => {
    const h = String(host ?? (typeof window !== 'undefined' ? window.location.hostname : '')).toLowerCase();
    return h === 'lincoin.me' || h.endsWith('.lincoin.me');
};
/** Dirección completa del panel para una ruta del subdominio ('/', '/colaborador', '/personas'). */
export const urlPanel = (ruta: '/' | '/colaborador' | '/personas' = '/'): string =>
    esDominioLincoin() ? `${ORIGEN_PANEL}${ruta === '/' ? '/' : ruta}` : (ruta === '/colaborador' ? RUTA_COLABORADORES_PRINCIPAL : ruta === '/personas' ? '/admin-personas' : RUTA_ADMIN_PRINCIPAL);
/** Si esta pestaña es una dirección vieja del panel en un dominio de Lincoin, a dónde mandarla. */
export function redireccionAlPanel(host?: string, path?: string, search?: string): string | null {
    const h = host ?? (typeof window !== 'undefined' ? window.location.hostname : '');
    if (!esDominioLincoin(h) || esHostAdmin(h)) return null;
    const panel = panelDeLaDireccion(h, path);
    if (!panel) return null;
    const ruta = panel === 'colaboradores' ? '/colaborador' : panel === 'personas' ? '/personas' : '/';
    const q = search ?? (typeof window !== 'undefined' ? window.location.search : '');
    // La invitación de un colaborador trae ?invitacion=…: se conserva.
    return `${ORIGEN_PANEL}${ruta}${q || ''}`;
}

export const esCuentaColaborador = (perfil: any): boolean =>
  !!(perfil?.colaborador || perfil?.raw_data?.colaborador);

export const rutaDelPanel = (perfil: any): string =>
  urlPanel(esCuentaColaborador(perfil) ? '/colaborador' : '/');
