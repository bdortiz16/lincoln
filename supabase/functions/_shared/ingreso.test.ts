import { assertEquals } from 'jsr:@std/assert@1'
import { abiertaSinGoogleNiApple, metodosDeIngreso } from './ingreso.ts'

// Un JWT de mentira con el payload dado (la firma no importa aquí: esto solo
// lee el claim para bloquear, la verificación del token es de cada función).
const token = (payload: unknown) => {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${b64({ alg: 'HS256' })}.${b64(payload)}.firma`
}
const req = (payload?: unknown) => new Request('https://x', { headers: payload === undefined ? {} : { Authorization: `Bearer ${token(payload)}` } })

Deno.test('sesión abierta con contraseña no pasa', () => {
  assertEquals(abiertaSinGoogleNiApple(req({ role: 'authenticated', amr: [{ method: 'password', timestamp: 1 }] })), true)
})
Deno.test('sesión de Google o Apple (oauth) pasa', () => {
  assertEquals(abiertaSinGoogleNiApple(req({ role: 'authenticated', amr: [{ method: 'oauth', timestamp: 1 }] })), false)
  assertEquals(metodosDeIngreso(req({ amr: [{ method: 'oauth', timestamp: 1 }] })), ['oauth'])
})
Deno.test('llave anónima, de servicio o token sin amr no se tocan', () => {
  assertEquals(abiertaSinGoogleNiApple(req({ role: 'anon' })), false)
  assertEquals(abiertaSinGoogleNiApple(req({ role: 'service_role' })), false)
  assertEquals(abiertaSinGoogleNiApple(req()), false)
  assertEquals(abiertaSinGoogleNiApple(new Request('https://x', { headers: { Authorization: 'Bearer basura' } })), false)
})
Deno.test('enlace de recuperación o código al correo no pasan', () => {
  assertEquals(abiertaSinGoogleNiApple(req({ amr: [{ method: 'recovery', timestamp: 1 }] })), true)
  assertEquals(abiertaSinGoogleNiApple(req({ amr: [{ method: 'otp', timestamp: 1 }] })), true)
  assertEquals(abiertaSinGoogleNiApple(req({ amr: [{ method: 'magiclink', timestamp: 1 }] })), true)
})
Deno.test('Google con 2FA nativo además (totp + oauth) pasa', () => {
  assertEquals(abiertaSinGoogleNiApple(req({ amr: [{ method: 'totp', timestamp: 2 }, { method: 'oauth', timestamp: 1 }] })), false)
})
Deno.test('amr como lista de textos (formato viejo)', () => {
  assertEquals(abiertaSinGoogleNiApple(req({ amr: ['password'] })), true)
})
