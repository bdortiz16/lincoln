// ══════════════════════════════════════════════════════════════════
//  Ingreso solo con Google o Apple (22 dic)
//
//  Pedido del dueño: "quitar en Lincoin la opción de ingresar con correo y
//  contraseña, solo sea por Google o Apple, en todos lados: admin,
//  contabilidad, etc.". Lo común a todas las puertas (empresas, operadores,
//  contador, panel, colaboradores, admin de personas):
//
//    · entrarConProveedor: abre el ingreso de Google o de Apple. Antes de
//      salir pregunta a Supabase si ese proveedor está encendido: si no lo
//      está (Apple, hasta que se configure en Supabase y en Apple Developer),
//      el navegador caía en una página de error cruda de Supabase. Ahora se
//      dice en la pantalla.
//    · sesionSinGoogleNiApple: si la sesión se abrió de otra forma
//      (contraseña, enlace o código al correo; claim `amr` del token). Esas
//      sesiones se cierran al llegar: son de antes del cambio o de alguien
//      que pidió la sesión directo a Supabase.
//      El servidor tampoco las atiende (supabase/functions/_shared/ingreso.ts).
//
//  El cierre de fondo es apagar el proveedor Email en Supabase
//  (Authentication → Providers → Email): sin eso, Supabase sigue dando
//  sesiones con contraseña a quien las pida con la llave pública.
// ══════════════════════════════════════════════════════════════════

export type ProveedorIngreso = 'google' | 'apple';

export const MSG_SOLO_GOOGLE_APPLE = 'El ingreso con correo y contraseña ya no está habilitado. Entra con Google o Apple.';

export const NOMBRE_PROVEEDOR: Record<ProveedorIngreso, string> = { google: 'Google', apple: 'Apple' };

// Los métodos con que se abrió la sesión de este token ('oauth', 'password'…).
export const metodosDelToken = (token?: string | null): string[] => {
  try {
    const part = String(token ?? '').split('.')[1];
    if (!part) return [];
    const pad = part.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(pad + '='.repeat((4 - pad.length % 4) % 4)));
    const amr = Array.isArray(payload?.amr) ? payload.amr : [];
    return amr.map((x: any) => String(typeof x === 'string' ? x : x?.method ?? '').toLowerCase()).filter(Boolean);
  } catch { return []; }
};

// ¿La sesión se abrió SIN Google ni Apple? Los dos llegan como 'oauth'; todo
// lo demás —contraseña, enlace de recuperación, código o enlace al correo—
// ya no es una forma de entrar. Sin `amr` no se puede saber: no se toca.
export const sesionSinGoogleNiApple = (token?: string | null): boolean => {
  const m = metodosDelToken(token);
  return m.length > 0 && !m.includes('oauth');
};

// ¿Supabase tiene encendido este proveedor? /auth/v1/settings es público
// (con la llave anónima). null = no se pudo saber: se intenta igual.
const cacheProveedores = new Map<string, { at: number; external: Record<string, boolean> }>();
export async function proveedorEncendido(url: string, anon: string, proveedor: ProveedorIngreso): Promise<boolean | null> {
  if (!url || !anon) return null;
  const c = cacheProveedores.get(url);
  if (c && Date.now() - c.at < 60_000) return c.external[proveedor] === true;
  try {
    const r = await fetch(`${url.replace(/\/$/, '')}/auth/v1/settings`, { headers: { apikey: anon }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const d = await r.json();
    const external = (d?.external && typeof d.external === 'object') ? d.external as Record<string, boolean> : {};
    cacheProveedores.set(url, { at: Date.now(), external });
    return external[proveedor] === true;
  } catch { return null; }
}

// Abre el ingreso con Google o Apple. Devuelve el motivo si no se pudo
// (y el navegador se queda en la pantalla); si sale bien, el navegador se
// va al proveedor y vuelve a `redirectTo` con la sesión.
export async function entrarConProveedor(
  cliente: { auth: { signInWithOAuth: (o: any) => Promise<{ error: any }> } },
  proveedor: ProveedorIngreso,
  o: { url: string; anon: string; redirectTo: string },
): Promise<string | null> {
  const encendido = await proveedorEncendido(o.url, o.anon, proveedor);
  if (encendido === false) {
    return proveedor === 'apple'
      ? 'El ingreso con Apple todavía no está activo. Por ahora entra con Google.'
      : 'El ingreso con Google no está activo en este momento. Intenta más tarde.';
  }
  try {
    const { error } = await cliente.auth.signInWithOAuth({ provider: proveedor, options: { redirectTo: o.redirectTo } });
    if (error) return `No se pudo abrir el ingreso con ${NOMBRE_PROVEEDOR[proveedor]}: ${error.message ?? 'error'}`;
    return null;
  } catch (e: any) {
    return `No se pudo abrir el ingreso con ${NOMBRE_PROVEEDOR[proveedor]}: ${e?.message ?? 'error de conexión'}`;
  }
}
