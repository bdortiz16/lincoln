// ══════════════════════════════════════════════════════════════════
//  CÓMO SE ABRIÓ LA SESIÓN — solo Google o Apple (22 dic)
//
//  Pedido del dueño: "quitar la opción de ingresar con correo y contraseña,
//  solo sea por Google o Apple en todos lados (admin, contabilidad, etc.)".
//  Quitar el formulario no basta: con la llave pública cualquiera puede
//  pedirle a Supabase una sesión con correo y contraseña. El cierre de
//  verdad es apagar el proveedor Email en Supabase (Authentication →
//  Providers); esto es la segunda capa, en el servidor de Lincoin:
//
//    · una sesión que no se abrió con Google o Apple (contraseña, enlace o
//      código al correo) no pasa por las funciones que la
//      usan (admin-data, contador, otc-mesa), así que nunca llega a anotar
//      el 2FA (raw_data.mfaSessions) ni a operar el panel o mover plata;
//    · las sesiones con contraseña que ya estaban abiertas antes del cambio
//      quedan sin servicio y hay que volver a entrar con Google o Apple.
//
//  El método sale del claim `amr` del JWT, que firma Supabase. Esto solo
//  BLOQUEA: un token falsificado sin `amr` no pasa nada de aquí, y lo
//  rechaza después la verificación del token de cada función (getUser).
//  Un token sin `amr` (anon, llave de servicio, GoTrue viejo) no se toca.
// ══════════════════════════════════════════════════════════════════

export const MSG_SOLO_GOOGLE_APPLE =
  'El ingreso con correo y contraseña ya no está habilitado. Cierra sesión y entra con Google o Apple.'

// Los métodos con que se abrió la sesión del token que llama
// ('oauth', 'password', 'otp'…). Vacío si no se pudo leer o no hay.
export function metodosDeIngreso(req: Request): string[] {
  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    const part = jwt.split('.')[1]
    if (!part) return []
    const pad = part.replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(pad + '='.repeat((4 - pad.length % 4) % 4)))
    const amr = Array.isArray(payload?.amr) ? payload.amr : []
    return amr.map((x: any) => String(typeof x === 'string' ? x : x?.method ?? '').toLowerCase()).filter(Boolean)
  } catch { return [] }
}

// ¿La sesión que llama se abrió SIN Google ni Apple? Google y Apple llegan
// como 'oauth'. Cualquier otro método ('password', y también 'recovery',
// 'otp' o 'magiclink': un enlace o un código al correo) es una sesión que
// ya no tiene por qué existir. Sin `amr` no se puede saber y no se toca.
export function abiertaSinGoogleNiApple(req: Request): boolean {
  const m = metodosDeIngreso(req)
  return m.length > 0 && !m.includes('oauth')
}
