// Llamador a las edge functions.
//
// Vivía copiado dentro de ContactsSection y, al volver a escribirlo en el
// dashboard, se me olvidó lo importante: mandar el TOKEN DE SESIÓN. Con solo
// la llave anónima el servidor no sabe quién llama y rechaza todo lo que es
// de un usuario — la consulta de antecedentes volvía vacía y un beneficiario
// bloqueado aparecía en verde. Por eso ahora está en un solo lugar.
import { supabase } from './supabaseClient';

// ── "no_autorizado" con un token de usuario ──────────────────────────────
// 10 dic: un cliente tocaba "Verificar" en la wallet de la mesa OTC y la
// pantalla decía "no_autorizado", sin más. Eso pasa cuando la sesión se
// cerró en el SERVIDOR mientras la página seguía abierta (restablecer el 2FA
// o recuperar el acceso desde el panel, "Entrar con otra cuenta" en el paso
// del código en otro aparato, cambio de contraseña): el token guardado sigue
// firmado y sin vencer, así que la página no se entera, pero las funciones le
// preguntan a Auth por la sesión y la rechazan. También puede ser un token
// que el navegador no alcanzó a renovar.
//
// Por eso, ante un 401 "no_autorizado" se renueva la sesión una vez y se
// repite. Es seguro repetir: en todas las funciones ese 401 sale del control
// de acceso, antes de hacer nada. Si la renovación falla porque la sesión ya
// no existe, supabase-js la borra y avisa SIGNED_OUT (la app vuelve al
// ingreso), y aquí se responde en palabras en vez del código.
//
// Una renovación sirve 30 s para todas las llamadas: un 401 por falta de
// PERMISO (sesión buena, sección ajena) no debe renovar en cada sondeo.
type Renovacion = { token: string | null; red: boolean };
let ultima: { at: number; p: Promise<Renovacion> } | null = null;
function renovarSesion(): Promise<Renovacion> {
  if (ultima && Date.now() - ultima.at < 30_000) return ultima.p;
  const p = supabase.auth.refreshSession()
    .then(({ data, error }): Renovacion => ({
      token: data?.session?.access_token ?? null,
      // Sin red no es lo mismo que sesión cerrada: no se le dice al cliente
      // que vuelva a entrar por un corte de conexión.
      red: !!error && (error.name === 'AuthRetryableFetchError' || (error as any).status === 0),
    }))
    .catch((): Renovacion => ({ token: null, red: true }));
  ultima = { at: Date.now(), p };
  return p;
}

export async function llamarFuncion(nombre: string, cuerpo: Record<string, unknown>, msTimeout = 45000): Promise<any> {
  const SURL = (import.meta as any).env?.VITE_SUPABASE_URL || '';
  const SKEY = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || '';
  let auth = `Bearer ${SKEY}`;
  try {
    // La sesión de ESTE proyecto primero: con otra clave 'sb-…' guardada (un
    // proyecto anterior o de pruebas) se mandaba ese token y todo respondía
    // "no autorizado".
    let propia: string | null = null;
    try { const ref = new URL(SURL).hostname.split('.')[0]; propia = ref ? `sb-${ref}-auth-token` : null; } catch { /* */ }
    const k = (propia && localStorage.getItem(propia) != null)
      ? propia
      : Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
    if (k) { const d = JSON.parse(localStorage.getItem(k) || '{}'); if (d.access_token) auth = `Bearer ${d.access_token}`; }
  } catch { /* sin sesión */ }
  const enviar = (autorizacion: string) => fetch(`${SURL}/functions/v1/${nombre}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: autorizacion },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(msTimeout),
  });
  try {
    let r = await enviar(auth);
    const conUsuario = auth !== `Bearer ${SKEY}`;
    if (r.status === 401 && conUsuario) {
      const rechazo = await r.clone().json().catch(() => null);
      if (rechazo?.error === 'no_autorizado') {
        const ren = await renovarSesion();
        if (!ren.token) {
          return {
            ...rechazo, ok: false, sesionCerrada: !ren.red,
            mensaje: ren.red
              ? 'No pudimos confirmar tu sesión. Revisa la conexión e intenta de nuevo.'
              : 'Tu sesión se cerró. Vuelve a iniciar sesión para continuar.',
          };
        }
        // Mismo token que ya se rechazó: la sesión está bien y el 401 es de
        // permisos. Se devuelve tal cual.
        if (ren.token === auth.replace(/^Bearer\s+/i, '')) return rechazo;
        r = await enviar(`Bearer ${ren.token}`);
      }
    }
    return await r.json();
  } catch (e: any) { return { ok: false, error: String(e?.message ?? e) }; }
}
