// ══════════════════════════════════════════════════════════════════
//  user-login — RETIRADO (22 dic)
//
//  Era el respaldo del ingreso con correo y contraseña: comparaba la
//  contraseña contra raw_data.passwordHash con la llave de servicio y, para
//  cuentas sin usuario de Auth, lo creaba con esa contraseña.
//
//  Desde el 22 dic (pedido del dueño: "quitar la opción de ingresar con
//  correo y contraseña, solo Google o Apple en todos lados") a Lincoin solo
//  se entra con Google o Apple. Este camino validaba contraseñas por fuera
//  de Supabase Auth, así que seguir respondiendo era dejar abierta la puerta
//  que se cerró en la pantalla.
//
//  Se deja respondiendo 410 (en vez de borrar la carpeta) porque el deploy
//  publica las funciones que existen y no da de baja las que faltan: sin este
//  archivo seguiría corriendo la versión vieja. Igual que admin-login.
// ══════════════════════════════════════════════════════════════════

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve((req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  return new Response(JSON.stringify({ error: 'gone', message: 'El ingreso con correo y contraseña ya no está disponible. Entra con Google o Apple.' }), {
    status: 410, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
