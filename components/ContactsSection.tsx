import React, { useState, useEffect, useRef, useMemo } from 'react';
import { BookUser, Plus, X, Trash2, CheckCircle, AlertTriangle, Landmark, Wallet, Search, SlidersHorizontal, Zap, Copy, Send, ShieldCheck } from 'lucide-react';
import { useDatabase } from '../context/DatabaseContext';
import { useSystemConfig } from '../context/SystemConfigContext';
import { supabase } from '../lib/supabaseClient';
import { llamarFuncion } from '../lib/edge';
import { validarNit, completarNit, nitSinDv, esNitEmpresa, validarCedula } from '../lib/nit';
import { MUNICIPIOS, municipioPorCodigo } from '../lib/municipios';
import { FlagImg } from './FlagImg';
import { callFinity } from './FinitySection';
import { ContabilidadDashboard } from './ContabilidadDashboard';
import { ComplianceDashboard } from './ComplianceDashboard';
import { CupoBeneficiario } from './CupoBeneficiario';
import { KycBeneficiarioModal, agruparHallazgos } from './KycBeneficiarioModal';
import { celdaCsv } from '../lib/csv';
import { SirelEmpresa } from './SirelEmpresa';
import { nombreCuenta } from '../lib/nombreCuenta';
import { motivoLegibleCliente } from '../lib/textoCliente';

declare const __BUILD_TS__: string;

// Proveedores por riel:
//   ACH   → FINITY: la cuenta destino SÍ se inscribe vía API
//           (create_external_account) y pasa por verificación —
//           queda EN PROCESO hasta que Finity la apruebe.
//   Bre-B → MOUV: la llave se resuelve al momento del envío
//           (resolve-key, SARLAFT) — no exige inscripción previa,
//           el destinatario queda usable de una.
//   Wallets / otros países → sin proveedor, aprobación automática.
// `callMouv` es el nombre histórico de este módulo — hoy apunta al
// proveedor de inscripciones ACH (Finity).
const callMouv = callFinity;

// Llamador a mouv-proxy (Bre-B / directorio de llaves). callFinity/callMouv van a
// FINITY-proxy — para acciones de Mouv (resolver llave Bre-B) hay que ir aquí.
async function callMouvProxy(action: string, userId: string, extra: Record<string, unknown> = {}): Promise<any> {
    const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
    const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
    let auth = `Bearer ${SKEY}`;
    try {
        const k = Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
        if (k) { const d = JSON.parse(localStorage.getItem(k) || '{}'); if (d.access_token) auth = `Bearer ${d.access_token}`; }
    } catch { /* sin sesión */ }
    try {
        const r = await fetch(`${SURL}/functions/v1/mouv-proxy`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: auth },
            body: JSON.stringify({ action, user_id: userId, ...extra }),
            signal: AbortSignal.timeout(20000),
        });
        const t = await r.text();
        if (!t) return { ok: false, status: r.status, error: 'empty' };
        try { return JSON.parse(t); } catch { return { ok: false, status: r.status, error: t.slice(0, 150) }; }
    } catch (e: any) { return { ok: false, error: String(e?.message ?? e) }; }
}

// Verificación de antecedentes: TusDatos o Sarblock, según cuál esté activo
// para esta cuenta (transición progresiva). Se le pregunta UNA vez por sesión
// a la función sarblock; si está apagada, no cubre la cuenta o todavía no
// está desplegada, todo sigue yendo a tusdatos como siempre. Las dos
// responden las mismas acciones y escriben la ficha en el mismo lugar.
//
// El PDF oficial (acción 'pdf') es de TusDatos y va siempre allá: el reporte
// de una ficha de Sarblock lo arma el navegador (ReporteLincoin).
let proveedorAntecedentes: Promise<'sarblock' | 'tusdatos'> | null = null;
let proveedorDe: string | null = null;
async function callTusdatos(cuerpo: Record<string, unknown>): Promise<any> {
    const uid = String(cuerpo.userId ?? '');
    if (cuerpo.action === 'pdf' || !uid) return llamarFuncion('tusdatos', cuerpo);
    if (!proveedorAntecedentes || proveedorDe !== uid) {
        proveedorDe = uid;
        proveedorAntecedentes = llamarFuncion('sarblock', { action: 'estado', userId: uid }, 15000)
            .then((r: any) => (r?.ok && r.activo && r.enLaPrueba ? 'sarblock' : 'tusdatos'))
            .catch(() => 'tusdatos' as const);
    }
    return llamarFuncion(await proveedorAntecedentes, cuerpo);
}
async function callKumplo(cuerpo: Record<string, unknown>): Promise<any> {
    return llamarFuncion('kumplo', cuerpo);
}

// ─────────────────────────────────────────────
// ContactsSection — Contactos (cuentas bancarias destino) de EMPRESAS.
//
// Antes de dispersar por ACH hay que INSCRIBIR la cuenta destino
// (external account) en FINITY. Aquí el cliente registra sus contactos:
//   1. ACH → se inscribe en Finity (create_external_account) y queda en
//      verificación; Bre-B → sin inscripción vía API (Mouv resuelve la
//      llave al enviar), queda usable de una.
//   2. Se guarda en raw_data.mouvContacts del usuario (clave histórica),
//      con el finityId si la inscripción pasó.
// El flujo de Enviar Dinero (COP) usa estos contactos inscritos.
// ─────────────────────────────────────────────

// Ciclo de vida:
//   ACH Colombia (Finity) → al inscribir queda EN PROCESO y Finity la pasa a
//              APROBADA o RECHAZADA (se sincroniza automáticamente).
//   Bre-B (Mouv), wallets y otros países → aprobación AUTOMÁTICA al inscribir.
export type ContactStatus = 'en_proceso' | 'aprobada' | 'rechazada';

// El documento se guarda y se escribe SIN guiones, puntos ni espacios: el
// banco lo exige solo con dígitos ("personal_id_number debe ser solo
// dígitos") y un NIT escrito 901258216-0 rebotaba. El pasaporte puede traer
// letras: ahí solo se quitan los separadores.
// El número tiene forma de NIT de empresa pero se eligió otro tipo.
const NIT_COMO_CEDULA = 'Ese número es el NIT de una empresa. Elige «NIT» como tipo de documento: así se verifican bien sus antecedentes.';

export const limpiarDoc = (v: string, tipo?: string): string =>
    tipo === 'PAS' ? String(v ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase() : String(v ?? '').replace(/\D/g, '');

// Cada cuánto se reintenta sola la inscripción de una cuenta que el
// proveedor no aceptó. Antes se reintentaba en cada sincronización (cada
// 15 s con algo en proceso): cientos de llamadas por hora al mismo
// endpoint, que es lo que hace que un proveedor bloquee (403). Un 400/409/
// 422 es un dato que hay que corregir y no se arregla insistiendo.
const ESPERA_REGISTRO_MS = (http?: number | null): number => {
    if (http === 400 || http === 409 || http === 422) return 6 * 3600_000;
    if (http === 401 || http === 403 || http === 429) return 30 * 60_000;
    return 5 * 60_000;
};
function puedeReintentarRegistro(c: { regIntentoAt?: string | null; regHttp?: number | null; lastError?: string | null; accountNumber?: string }): boolean {
    if (!c.regIntentoAt) return true;
    // Rechazada por guiones o espacios en el número de cuenta: ahora se envía
    // solo con dígitos, así que el reintento ya no es el mismo envío.
    const num = String(c.accountNumber ?? '');
    if (c.regHttp === 400 && /bank_account_number/i.test(c.lastError ?? '') && /\D/.test(num)
        && /^\d{6,20}$/.test(num.replace(/\D/g, ''))) return true;
    const t = new Date(c.regIntentoAt).getTime();
    return !Number.isFinite(t) || Date.now() - t >= ESPERA_REGISTRO_MS(c.regHttp);
}

export interface MouvContact {
    id: string;
    mouvId: string | null;   // id de la external account en el proveedor (null = pendiente)
    // id de la external account en FINITY (riel ACH). El backend de dispersión
    // lo reutiliza para no re-inscribir la cuenta en cada envío.
    finityId?: string | null;
    kind: 'persona' | 'empresa';
    name: string;
    docType: string;
    docNumber: string;
    country: string;
    bank: string;
    accountType: 'savings' | 'checking';
    accountNumber: string;     // cuenta bancaria — o dirección de la wallet
    status: ContactStatus;
    createdAt: string;
    // Tipo de destino: cuenta bancaria (default) o wallet cripto (solo
    // para envíos en USD). Las wallets se aprueban automáticamente.
    accountKind?: 'bank' | 'wallet';
    walletCoin?: 'USDT' | 'USDC';
    walletNetwork?: 'TRC-20' | 'BEP-20';
    // Última respuesta de Mouv al intentar inscribir (null = ok). Visible
    // en el detalle para diagnosticar rechazos de campos/validación.
    lastError?: string | null;
    // Último intento automático de inscribirla en el proveedor y el código
    // HTTP que devolvió: con eso se espacian los reintentos (ver
    // puedeReintentarRegistro).
    regIntentoAt?: string | null;
    regHttp?: number | null;
    // El estado TAL CUAL lo dijo el proveedor, sin traducir. Sirve para
    // rastrear una discrepancia entre lo que muestra su portal y lo que
    // muestra Lincoin, sin tener que adivinar qué campo se leyó.
    providerStatus?: string;
    // Tipo de destino Colombia (modelo Mouv): 'ach' = cuenta bancaria
    // (default, retrocompatible con contactos viejos) · 'breb' = llave Bre-B.
    destKind?: 'ach' | 'breb';
    // Solo Bre-B: tipo de llave y valor.
    brebKeyType?: 'celular' | 'cedula' | 'correo' | 'alfanumerico';
    brebKey?: string;
    // Contacto opcional del destinatario — SOLO notificaciones, no mueve dinero.
    notifyEmail?: string;
    notifyPhone?: string;
    // Ciudad (código DANE) y dirección del beneficiario en Colombia. Van al
    // tercero en Siigo: la DIAN rechaza el documento soporte si el tercero
    // no tiene país/ciudad ("Falta o es inválido el país del tercero").
    cityCode?: string;
    cityName?: string;
    stateCode?: string;
    address?: string;
}

// Tipos de llave Bre-B (igual que la consola de Mouv).
const BREB_KEY_TYPES = [
    { v: 'celular', l: 'Celular' },
    { v: 'cedula', l: 'Cédula' },
    { v: 'correo', l: 'Correo' },
    { v: 'alfanumerico', l: 'Llave alfanumérica' },
] as const;

const brebKeyLabel = (v?: string) => BREB_KEY_TYPES.find(k => k.v === v)?.l ?? 'Llave';

// Estado efectivo (contactos viejos sin campo status → en proceso si son
// de Colombia; aprobados si son de otro país).
export const contactStatus = (c: Partial<MouvContact>): ContactStatus => {
    // Bre-B (Mouv resuelve la llave al enviar) y wallets: usables de una —
    // nunca quedan "en proceso".
    if (c.accountKind === 'wallet' || c.destKind === 'breb') {
        return c.status === 'rechazada' ? 'rechazada' : 'aprobada';
    }
    // ACH (Finity): la cuenta pasa por verificación real del proveedor —
    // el estado guardado manda (en_proceso hasta que Finity apruebe).
    if (c.status) return c.status;
    return 'aprobada';
};

// Cuerpo EXACTO del contrato oficial (doc: Create External Account):
// POST /v0/external-accounts
// { account: { geo, account_type (savings|checking), account_number,
//   financial_institution_code, account_holder_fullname,
//   account_holder_id_type (CC|CE|NIT), account_holder_id_number } }
// → 201 { id: "ea_...", ... }
const buildMouvAccountBody = (c: { name: string; docType: string; docNumber: string; bank: string; accountType: string; accountNumber: string; kind?: string }) => ({
    account: {
        geo: 'CO',
        account_type: c.accountType,
        // Solo dígitos: Finity rechaza (400) "bank_account_number debe
        // contener solo dígitos (6-20 caracteres)" si va con guiones o espacios.
        account_number: String(c.accountNumber ?? '').replace(/\D/g, ''),
        financial_institution_code: codigoBancoCo(c.bank),
        account_holder_fullname: c.name,
        // Enum de Finity (doc oficial, revisada el 23 nov): CC | CE | NIT |
        // PASSPORT | PPT. Antes el pasaporte se mandaba como CE y su número
        // perdía las letras: el banco no lo encontraba y rechazaba la cuenta.
        account_holder_id_type: c.docType === 'PAS' ? 'PASSPORT' : c.docType,
        // Solo dígitos: Finity rechaza (400) un NIT con guion o puntos
        // ("901258216-0"). Con el dígito de verificación pegado, igual que
        // lo arma mouv-proxy al dispersar. El pasaporte sí lleva letras.
        account_holder_id_number: c.docType === 'PAS'
            ? String(c.docNumber ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase()
            : String(c.docNumber ?? '').replace(/\D/g, ''),
    },
});

// Cuerpo para inscribir una llave BRE-B como destino en Mouv.
// ⚠️ El contrato EXACTO del endpoint Bre-B aún no está confirmado en la doc
// (developer.mouvlatam.com está bloqueada desde aquí). Este body sigue la
// forma del create-external-account con la variante de llave; cuando llegue
// el cURL real, ajusta los nombres de campo en un solo lugar (aquí).
const buildMouvBrebBody = (c: { name: string; brebKeyType: string; brebKey: string; docType?: string; docNumber?: string }) => ({
    account: {
        geo: 'CO',
        rail: 'BREB',
        breb_key_type: c.brebKeyType,   // celular | cedula | correo | alfanumerico
        breb_key: c.brebKey,
        account_holder_fullname: c.name,
        ...(c.docType ? { account_holder_id_type: c.docType === 'PAS' ? 'CE' : c.docType } : {}),
        ...(c.docNumber && c.docNumber.replace(/\D/g, '') ? { account_holder_id_number: c.docNumber.replace(/\D/g, '') } : {}),
    },
});

const normalizeStatus = (v: unknown): ContactStatus | null => {
    const s = String(v ?? '').toLowerCase();
    if (!s) return null;
    if (/aprob|approv|active|activa|complete|enabled|verified|success/.test(s)) return 'aprobada';
    if (/rechaz|reject|denied|declin|fail/.test(s)) return 'rechazada';
    if (/proces|pend|review|revis|created|unconfirmed/.test(s)) return 'en_proceso';
    return null;
};

// Estado de una fila del proveedor. Mira TODOS los campos de estado y se queda
// con el MÁS RESTRICTIVO — no con el primero que aparezca.
//
// Esto no es un detalle: una cuenta puede venir con status "active" (el
// registro existe y está vivo) y a la vez verification_status "in_review" (el
// banco todavía no la aprueba). Son cosas distintas. Leyendo el primer campo
// que no fuera nulo, "active" ganaba y la cuenta se marcaba VERIFICADA en
// Lincoin mientras el banco la tenía en revisión — con el botón de enviar
// habilitado hacia una cuenta que el banco aún no acepta.
//
// Ante señales que se contradicen, manda la peor. Aprobar de más deja salir
// plata; aprobar de menos solo hace esperar.
// Y una cuenta bancaria SOLO se aprueba con una palabra que signifique
// aprobación de verdad: "aprobada", "approved", "verified". "active",
// "enabled" o "complete" describen el registro, no el veredicto del banco —
// una cuenta en revisión también es un registro activo. Confiar en esas
// palabras es lo que hacía que una cuenta que Finity tenía en revisión
// apareciera VERIFICADA en Lincoin.
//
// Si el proveedor no dice explícitamente que aprobó, la cuenta se queda en
// validación. Esperar de más solo demora un envío; aprobar de más lo deja
// salir hacia una cuenta que el banco no acepta.
const APRUEBA = /(^|[\s_-])(approved|verified|aprobad[ao]|verificad[ao])$/;
const NIEGA = /(un|not|no|dis|awaiting|pending|sin)[\s_-]?(verif|approv|aprob)/;
const estadoDeFila = (row: any): ContactStatus | null => {
    const textos = [row?.verification_status, row?.estado, row?.state, row?.status]
        .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
        .map(v => String(v).toLowerCase());
    if (textos.some(s => /rechaz|reject|denied|declin|fail|inactiv|block|bloque|suspend|cancel/.test(s))) return 'rechazada';
    // Negaciones ("unverified", "not_approved", "awaiting_approval") NO son
    // aprobación aunque contengan la palabra.
    if (textos.some(s => NIEGA.test(s))) return 'en_proceso';
    if (textos.some(s => /proces|pend|review|revis|created|unconfirmed|awaiting/.test(s))) return 'en_proceso';
    if (textos.some(s => APRUEBA.test(s.trim()))) return 'aprobada';
    // Solo "active" y compañía: el registro existe, pero nadie dijo que esté
    // aprobado. No alcanza.
    return textos.length ? 'en_proceso' : null;
};

// Lo que dijo el proveedor, tal cual, para poder rastrear una discrepancia sin
// tener que adivinar qué campo se leyó.
const estadoCrudo = (row: any): string =>
    [row?.verification_status, row?.estado, row?.state, row?.status]
        .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
        .map(v => String(v)).join(' · ') || '—';

const BANKS_CO = [
    'Bancolombia', 'Banco de Bogotá', 'Davivienda', 'BBVA Colombia',
    'Banco de Occidente', 'Banco Popular', 'Scotiabank Colpatria',
    'Banco AV Villas', 'Banco Agrario', 'Banco Caja Social', 'Itaú',
    // 12 nov: tenían código ACH (abajo) pero no salían en la lista.
    'Banco Falabella', 'Banco Pichincha', 'Bancoomeva', 'GNB Sudameris',
    'Citibank', 'Coopcentral',
    'Nequi', 'Daviplata', 'Nu Colombia', 'Lulo Bank', 'Movii', 'Otro',
];

// Códigos ACH Colombia (financial_institution_code — lo exige la
// validación de Mouv: "financial_institution_code should not be empty").
const BANK_CODES_CO: Record<string, string> = {
    'Banco de Bogotá': '1001',
    'Banco Popular': '1002',
    'Itaú': '1006',
    'Bancolombia': '1007',
    'Citibank': '1009',
    'GNB Sudameris': '1012',
    'BBVA Colombia': '1013',
    'Scotiabank Colpatria': '1019',
    'Banco de Occidente': '1023',
    'Banco Caja Social': '1032',
    'Banco Agrario': '1040',
    'Davivienda': '1051',
    'Banco AV Villas': '1052',
    'Banco Pichincha': '1060',
    'Bancoomeva': '1061',
    'Banco Falabella': '1062',
    'Coopcentral': '1066',
    'Lulo Bank': '1070',
    'Nequi': '1507',
    'Daviplata': '1551',
    'Movii': '1801',
    'Nu Colombia': '1809',
};

// El código ACH del banco que guarda el beneficiario. 23 nov: un beneficiario
// con "BANCO DAVIVIENDA" (cargado por API o importado) salía con el código
// vacío y Finity respondía 400. Se compara sin "banco", "S.A.", "Colombia",
// tildes ni mayúsculas, y con los alias conocidos: el mismo criterio que el
// servidor (_shared/mouv-ach.ts → codigoAchBanco).
const normBanco = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(banco|bank|s\.?a\.?s?|colombia)\b/g, '').replace(/[^a-z0-9]/g, '');
const ALIAS_BANCO_CO: Record<string, string> = {
    bcsc: 'Banco Caja Social', cajasocialbcsc: 'Banco Caja Social', colpatria: 'Scotiabank Colpatria', scotiabank: 'Scotiabank Colpatria',
    itaucorpbanca: 'Itaú', corpbanca: 'Itaú', coomeva: 'Bancoomeva', nubank: 'Nu Colombia', nufinanciera: 'Nu Colombia',
    nucompaniadefinanciamiento: 'Nu Colombia', bogota: 'Banco de Bogotá', occidente: 'Banco de Occidente',
};
function codigoBancoCo(banco: string | null | undefined): string {
    const b = String(banco ?? '').trim();
    if (/^\d{3,5}$/.test(b)) return b;
    if (BANK_CODES_CO[b]) return BANK_CODES_CO[b];
    const n = normBanco(b);
    if (!n) return '';
    const k = Object.keys(BANK_CODES_CO).find(x => normBanco(x) === n) ?? ALIAS_BANCO_CO[n];
    return k ? BANK_CODES_CO[k] ?? '' : '';
}

// PPT (28 dic): el permiso de los venezolanos en Colombia. Sin él, quien lo
// tenía quedaba inscrito como cédula y la Registraduría devolvía la cédula
// colombiana con ese mismo número, de otra persona (caso Omar Castellano).
// El servidor ya lo aceptaba en todo (antecedentes, ACH, facturación).
const DOC_TYPES = [
    { v: 'CC', l: 'Cédula de ciudadanía' },
    { v: 'CE', l: 'Cédula de extranjería' },
    { v: 'PPT', l: 'Permiso por protección temporal (PPT)' },
    { v: 'NIT', l: 'NIT (empresa)' },
    { v: 'PAS', l: 'Pasaporte' },
];

// "Nombre incorrecto" con un documento inscrito como cédula: si el
// beneficiario es extranjero, lo más común es que su PPT o su cédula de
// extranjería quedó como cédula, y la Registraduría devuelve la cédula
// colombiana con ese número, de otra persona (caso Omar Castellano, 28 dic).
const pistaTipoDoc = (tipo: unknown): string =>
    String(tipo ?? 'CC').toUpperCase() === 'CC'
        ? ' Si es extranjero, puede ser su PPT o su cédula de extranjería inscrita como cédula: bórralo e inscríbelo otra vez con el tipo correcto.'
        : '';

const CONTACT_COUNTRIES = [
    { code: 'CO', name: 'Colombia' },
    { code: 'CL', name: 'Chile' },
    { code: 'PE', name: 'Perú' },
    { code: 'MX', name: 'México' },
    { code: 'BR', name: 'Brasil' },
    { code: 'VE', name: 'Venezuela' },
    { code: 'US', name: 'Estados Unidos' },
];

const emptyForm = {
    kind: 'persona' as 'persona' | 'empresa',
    country: 'Colombia',
    name: '', docType: 'CC', docNumber: '', bank: '',
    accountType: 'savings' as 'savings' | 'checking', accountNumber: '',
    accountKind: 'bank' as 'bank' | 'wallet',
    walletCoin: 'USDT' as 'USDT' | 'USDC',
    walletNetwork: 'TRC-20' as 'TRC-20' | 'BEP-20',
    // Destino Colombia: Bre-B (llave) o ACH (cuenta bancaria).
    destKind: 'ach' as 'ach' | 'breb',
    brebKeyType: 'celular' as 'celular' | 'cedula' | 'correo' | 'alfanumerico',
    brebKey: '',
    notifyEmail: '',
    notifyPhone: '',
    // Ciudad (código DANE) y dirección: solo Colombia, van al tercero en Siigo.
    cityCode: '',
    address: '',
};

// Ciudad y dirección del beneficiario en Colombia, como van al contacto.
// Son opcionales: si faltan, la ciudad se toma del lugar de expedición de
// la cédula (Registraduría, vía la consulta de antecedentes) y la calle va
// como «Sin dirección informada». Van al tercero en Siigo, que sin país
// hace que la DIAN rechace el documento soporte.
const direccionDelForm = (f: { cityCode: string; address: string }): { cityCode?: string; cityName?: string; stateCode?: string; address?: string } | { error: string } => {
    const address = f.address.trim().slice(0, 256);
    if (!f.cityCode) return address ? { address } : {};
    const m = municipioPorCodigo(f.cityCode);
    if (!m) return { error: 'La ciudad elegida no está en la lista de municipios. Elígela de nuevo.' };
    return { cityCode: m.codigo, cityName: `${m.nombre}, ${m.deptoNombre}`, stateCode: m.depto, ...(address ? { address } : {}) };
};

// Selector de ciudad (municipios DANE agrupados por departamento).
const CiudadSelect: React.FC<{ value: string; onChange: (codigo: string) => void; style: React.CSSProperties }> = ({ value, onChange, style }) => {
    const grupos = useMemo(() => {
        const g = new Map<string, typeof MUNICIPIOS>();
        for (const m of MUNICIPIOS) { const l = g.get(m.deptoNombre) ?? []; l.push(m); g.set(m.deptoNombre, l); }
        return Array.from(g.entries());
    }, []);
    return (
        <select value={value} onChange={e => onChange(e.target.value)} style={style}>
            <option value="">Selecciona…</option>
            {grupos.map(([depto, lista]) => (
                <optgroup key={depto} label={depto}>
                    {lista.map(m => <option key={m.codigo} value={m.codigo}>{m.nombre}</option>)}
                </optgroup>
            ))}
        </select>
    );
};

const WALLET_ADDR_RX: Record<string, RegExp> = {
    'TRC-20': /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
    'BEP-20': /^0x[0-9a-fA-F]{40}$/,
};

// Chip de filtro reutilizable (buscador + filtros de la lista de contactos)
const FilterChip: React.FC<{ active: boolean; onClick: () => void; children: React.ReactNode }> = ({ active, onClick, children }) => (
    <button
        type="button"
        onClick={onClick}
        className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${active ? 'bg-[#4ADE80] text-[#0C0E0D] border-[#4ADE80]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
    >
        {children}
    </button>
);

// `vista` elige cuál de las tres caras de la lista se muestra. Las tres
// comparten los datos y la lógica (antecedentes, movimientos, modales); lo
// que cambia es qué se pone adelante: la cuenta destino, la plata, o quién
// puede recibirla.
export type VistaContactos = 'beneficiarios' | 'contabilidad' | 'compliance';
export const ContactsSection: React.FC<{
    onBack?: () => void;
    onSendTo?: (c: MouvContact) => void;
    vista?: VistaContactos;
    // Abre el detalle de un movimiento (el modal con el comprobante), que vive
    // en el dashboard principal. Contabilidad lo necesita para "Ver".
    onVerMovimiento?: (tx: any) => void;
    // Empresas (no operadores): pueden pagar por ACH · Cuentas 3 y 4.
    conCuentasAchExtra?: boolean;
}> = ({ onBack, onSendTo, vista = 'beneficiarios', onVerMovimiento, conCuentasAchExtra = false }) => {
    const { currentUser, updateUserRawData, actualizarListaRaw, transactions, refreshData } = useDatabase();
    const { config: sysConfig } = useSystemConfig();
    // ACH · Cuentas 1, 3 y 4 no esperan la validación de la cuenta destino
    // que hace ACH · Cuenta 2 (a veces tarda horas; hasta el 22 nov esa se
    // llamaba "Cuenta 1"): el servidor solo la exige ahí. Si alguna está
    // activa, a un beneficiario EN VALIDACIÓN ya se le puede enviar por ellas
    // — con el mismo AML de siempre. Y también a uno que esa validación
    // RECHAZÓ: las otras cuentas no la usan; su proveedor valida el destino al
    // enviar y, si no corresponde, el envío se rechaza y el saldo vuelve. Antes
    // quedaba sin poder recibir por ninguna (pedido del dueño, 2026-11-05).
    // La 1 está encendida salvo que la config diga achCuenta1 = false.
    // Cuenta 2 apagada (cuenta2Activa = false): Finity terminó el contrato
    // (29 dic). Sin ella no se inscribe nada allá ni corre la sincronización
    // con su lista. Esa sincronización quedaba dando vueltas cada 15 s por
    // las cuentas que ya nunca iban a salir de «en proceso», y al reescribir
    // la lista de beneficiarios pisaba al que se acababa de inscribir: el
    // beneficiario aparecía, desaparecía y había que inscribirlo otra vez.
    const c2Activa = (sysConfig as any)?.cuenta2Activa !== false;
    const cuentasAchSinValidacion = conCuentasAchExtra
        ? [1, 3, 4].filter(n => n === 1 ? (sysConfig as any)?.achCuenta1 !== false : (sysConfig as any)?.[`cuenta${n}`]?.ach === true)
        : [];
    const enviableSinValidar = (c: Partial<MouvContact> | null | undefined, st: string) =>
        !!c && (st === 'en_proceso' || st === 'rechazada') && c.accountKind !== 'wallet' && c.destKind !== 'breb' && cuentasAchSinValidacion.length > 0;
    const txtCuentasSinValidar = cuentasAchSinValidacion.map(n => `ACH · ${nombreCuenta(n)}`).join(' o ');
    // Motivo del rechazo de la inscripción que se puede mostrar. Revisión del
    // 6 nov: lastError guarda la respuesta cruda del registro bancario
    // ("[registro bancario] HTTP 400: {…}") y salía tal cual en la insignia y
    // en la ficha. Al cliente solo le llega si es un motivo que entiende
    // (mismo filtro que los comprobantes); el texto crudo, solo al admin.
    const motivoRechazoVisible = (e: unknown): string | null =>
        (currentUser as any)?.role === 'admin' ? (e ? String(e) : null) : motivoLegibleCliente(e);
    // Menú "···" del modal de detalle
    const [detailMenu, setDetailMenu] = useState(false);
    // Países habilitados desde Admin → Configuración → Países. Por defecto
    // solo Colombia (COP) y Estados Unidos (USDT); el resto se activa cuando
    // el riel del país esté listo.
    const countryStatus: Record<string, string> = { Colombia: 'on', 'Estados Unidos': 'on', ...(((sysConfig as any)?.countryStatus) || {}) };
    const AVAILABLE_COUNTRIES = CONTACT_COUNTRIES.filter(c => countryStatus[c.name] === 'on');
    // ── Antecedentes (TusDatos) ──────────────────────────────────────────
    // La consulta la hacemos NOSOTROS, directo contra TusDatos, y de ahí sale
    // la categoría: bajo, medio o alto. Antes se le pedía el veredicto a
    // Kumplo y Kumplo consultaba; ese camino nunca devolvió nada y desde acá
    // no había forma de saber de qué lado estaba el problema. Ahora el
    // resultado es nuestro, y a Kumplo se le envía.
    //
    // El estado se le pregunta al SERVIDOR: 'tusdatos' es una clave que solo
    // escribe el servidor y no siempre viaja fresca al navegador.
    const tdRaw: any = (currentUser as any)?.raw_data?.tusdatos ?? {};
    const [tdSrv, setTdSrv] = useState<{ activo: boolean; enLaPrueba: boolean; benef: Record<string, any> } | null>(null);

    // Una consulta que falla NO apaga la sección: solo una respuesta explícita
    // del servidor cambia el estado. Si no llega, se queda lo último que sí
    // supimos — antes cualquier tropiezo de red hacía desaparecer la columna.
    const leerTusdatos = React.useCallback(async (uid: string) => {
        const e = await callTusdatos({ action: 'estado', userId: uid });
        if (!e?.ok) return;
        setTdSrv({ activo: !!e.activo, enLaPrueba: !!e.enLaPrueba, benef: e.beneficiarios ?? {} });
    }, []);

    useEffect(() => {
        const uid = currentUser?.id;
        if (!uid) return;
        leerTusdatos(uid);
    }, [currentUser?.id, leerTusdatos]);

    const amlBenef: Record<string, any> = tdSrv ? tdSrv.benef : (tdRaw.beneficiarios ?? {});
    // La ficha de una EMPRESA la guarda Sarblock por los 9 dígitos base del
    // NIT; el beneficiario se inscribe con el DV pegado (9009691858). Sin
    // esto la pantalla no la encontraba: mostraba "consultando" para siempre
    // y seguía pidiendo la verificación cada minuto.
    // De las dos (con DV: la de la época de TusDatos; base: la de Sarblock)
    // manda la vigente y, si las dos lo están, la más reciente — la misma
    // regla que el servidor. Antes mandaba siempre la del número exacto, y
    // una ficha vieja o archivada tapaba a la nueva.
    const fichaAml = (doc: string) => {
        const a = amlBenef[doc];
        const b = esNitEmpresa(doc) ? amlBenef[nitSinDv(doc)] : undefined;
        const vig = (f: any) => !!f && String(f.estado ?? '') !== 'archivado';
        // Si la base (9 dígitos) es de Sarblock, manda la base, salvo que la
        // del DV sea un bloqueo terminado. Antes mandaba la más reciente y una
        // ficha con DV en error tapaba la de Sarblock (11 dic). Misma regla
        // que el servidor: supabase/functions/_shared/ficha-nit.ts.
        const bloquea = (f: any) => String(f?.estado ?? '') === 'finalizado'
            && (String(f?.categoria ?? '') === 'alto' || f?.operable === false || f?.nombreCoincide === false || f?.documentoVigente === false);
        if (a !== b && vig(a) && vig(b) && b.proveedor === 'sarblock' && !bloquea(a)) return b;
        if (vig(a) && vig(b)) return (Date.parse(String(b.at ?? '')) || 0) > (Date.parse(String(a.at ?? '')) || 0) ? b : a;
        return vig(a) ? a : vig(b) ? b : (a ?? b);
    };
    // La columna aparece si la verificación corre para esta cuenta O si ya hay
    // resultados guardados. Lo segundo importa: apagar la integración no debe
    // hacer desaparecer veredictos que ya se consultaron y ya están frenando
    // envíos — quedaría un bloqueo sin explicación a la vista.
    const amlCorre = !!tdSrv?.activo && !!tdSrv?.enLaPrueba;
    const amlActivo = amlCorre || Object.keys(amlBenef).length > 0;
    // Por qué NO está corriendo. Solo lo ve el administrador: al cliente no le
    // sirve, pero sin esto la columna simplemente no aparecía y no había forma
    // de saber si estaba apagada, si esta cuenta quedó fuera, o si algo se
    // rompió. Ese silencio ya costó varias vueltas.
    const amlMotivo = !tdSrv ? null
        : !tdSrv.activo ? 'La verificación de antecedentes está apagada. Enciéndela en Admin → TusDatos.'
            : !tdSrv.enLaPrueba ? 'Esta cuenta no está en la lista de «Cuentas en la prueba» de Admin → TusDatos, así que se omite.'
                : null;
    // Sin ficha todavía = consulta en curso. Es la verdad: el documento ya
    // salió hacia TusDatos y el resultado no ha vuelto.
    // Misma normalización que usa el servidor para comparar nombres: sin
    // tildes ni puntos, sin formas jurídicas ni palabras de unión. Sirve para
    // saber si el nombre inscrito CAMBIÓ respecto al de la ficha.
    const RELLENO_NOMBRE = new Set(['SAS', 'SA', 'SAC', 'LTDA', 'LTD', 'SCA', 'EU', 'BIC', 'ESAL', 'CIA', 'INC', 'CORP', 'DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'EN', 'SUCESION', 'SUC']);
    const claveNombre = (s: unknown) => String(s ?? '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toUpperCase().replace(/[.'`´]/g, '').replace(/[^A-Z0-9\s]/g, ' ')
        .split(/\s+/).filter(x => x.length > 1 && !RELLENO_NOMBRE.has(x)).join(' ');
    // Le falta alguna fuente: una "en curso" o Sarblock dijo PARTIAL. Misma
    // regla que el servidor (fichaIncompleta en sarblock/traductor.ts).
    const faltaFuente = (k: any) => Number(k?.fuentesEnCurso ?? 0) > 0 || k?.incompleta === true || k?.sarblock?.aggregateOutcome === 'PARTIAL';
    const amlDe = (c: Partial<MouvContact>) => {
        if (!amlActivo) return null;
        const doc = String(c?.docNumber ?? '').replace(/\D/g, '');
        if (!doc) return null;
        const f = fichaAml(doc);
        // 'archivado' = la consulta de un beneficiario borrado (queda en el
        // archivo de cumplimiento). Si vuelve a aparecer, espera una nueva.
        // Sin ficha: "consultando" SOLO si la verificación corre para esta
        // cuenta. Si está apagada o la cuenta no está en la prueba, nadie la
        // va a lanzar y el servidor no frena el envío: mostrarla
        // "consultando" la dejaba así para siempre y con Enviar apagado.
        if (!f || String(f.estado ?? '') === 'archivado') return amlCorre ? { estado: 'procesando' } : null;
        return f;
    };
    // El veredicto que frena. UN SOLO criterio, el mismo que aplica el
    // servidor en mouv-proxy, para que la insignia y el envío no se
    // contradigan: antes la fila decía BLOQUEADO y el envío salía igual.
    //
    // Frena con la consulta TERMINADA y alguna de estas: el servidor dijo que
    // no es operable, riesgo alto, el nombre no es el del documento, o el
    // documento no está vigente. Sin ficha o con la consulta a medias no se
    // frena nada — la ausencia de resultado no es una condena.
    const amlFrena = (c: Partial<MouvContact>) => {
        const k = amlDe(c);
        if (!k) return false;
        const est = String(k.estado ?? '');
        // SIN RESULTADO NO SE ENVÍA.
        //
        // Antes esto dejaba pasar mientras la consulta estuviera en curso, con
        // el argumento de que "la ausencia de resultado no es una condena".
        // Para no acusar a nadie es cierto — pero dejar salir la plata
        // mientras el control corre es peor: si el resultado llega negativo,
        // ya se fue. El control existe para decidir ANTES.
        //
        // La consulta tarda cerca de un minuto. Se espera.
        // Igual que el servidor: el titular que no autoriza la consulta no
        // frena (es su derecho y no se resuelve esperando), y si la
        // verificación no corre para esta cuenta no hay nada que esperar.
        if (est === 'sin_autorizacion') return false;
        // Ficha de la época de TusDatos sin terminar (en error, de antes del
        // 30 oct): no hay nada que esperar de ella. Enviar queda disponible y
        // el servidor la reverifica en Sarblock al intentarlo (23 nov).
        if (est !== 'finalizado' && est !== 'archivado' && k.proveedor !== 'sarblock' && est !== 'documento_invalido') return false;
        // Cumplimiento lo revisó y lo aprobó (también con la consulta en
        // curso, 22 dic): el servidor lo deja pasar.
        if (k.aprobadoManual === true) return false;
        if (est !== 'finalizado') return amlCorre;
        // Cerrada sin una fuente (casi siempre la Rama Judicial): el servidor
        // espera esa respuesta (mouv-proxy, fuentesPendientes), así que aquí
        // Enviar tampoco se ofrece. Antes la insignia decía VERIFICANDO y el
        // botón seguía activo.
        // Salvo que el resultado parcial deje pasar (23 dic): bajo, o medio
        // que no retiene sin que falte una fuente legal (el servidor manda).
        if (faltaFuente(k) && k.pasaParcial !== true) return amlCorre;
        return k.operable === false
            || String(k.categoria ?? '') === 'alto'
            || k.nombreCoincide === false
            || k.documentoVigente === false;
    };
    // Por qué está frenado, para decirlo en la interfaz: esperar un resultado
    // no es lo mismo que estar bloqueado, y la persona tiene que poder
    // distinguirlo — en un caso espera, en el otro no hay nada que esperar.
    const amlEsperando = (c: Partial<MouvContact>) => {
        const k = amlDe(c);
        if (!k) return false;
        // Un documento inválido no se arregla esperando: eso es un bloqueo.
        const e = String(k.estado ?? '');
        if (k.aprobadoManual === true) return false;
        if (e === 'finalizado' && faltaFuente(k) && k.pasaParcial !== true) return true;
        return e !== 'finalizado' && e !== 'documento_invalido';
    };
    // No poder ENVIAR y no poder BORRAR son cosas distintas.
    //
    // Un nombre que no corresponde al documento casi siempre es un error de
    // digitación: se escribió "Yadian lopez garcia" donde la cédula dice otra
    // cosa. Eso se corrige borrando e inscribiendo de nuevo con el nombre
    // bueno, así que ahí SÍ se puede borrar — trabarlo solo deja una ficha
    // muerta en la lista que nadie puede arreglar.
    //
    // Un hallazgo sobre la PERSONA es otra cosa: riesgo alto, o un documento
    // que no está vigente (una cédula cancelada por muerte recibiendo plata no
    // es un dedazo). Eso queda grabado: si alguien lo inscribe y al ver el
    // bloqueo borra la ficha, desaparece el rastro de que lo intentó.
    //
    // Nota: se mira la CATEGORÍA, no la etiqueta. Un beneficiario con el nombre
    // mal escrito Y riesgo alto no se puede borrar, aunque la insignia diga
    // "nombre incorrecto" (la identidad se muestra primero).
    const amlEsEvidencia = (c: Partial<MouvContact>) => {
        const k = amlDe(c);
        if (!k || String(k.estado ?? '') !== 'finalizado') return false;
        return String(k.categoria ?? '') === 'alto' || k.documentoVigente === false;
    };
    // 'corto' es la COLUMNA; largo es la ficha, donde hay ancho de sobra.
    //
    // En la columna la insignia lleva EL ESTADO y el motivo va debajo en
    // texto pequeño. Al revés se veía mal y, peor, se leía peor: con el
    // motivo dentro de la insignia cada fila tenía un ancho distinto y no
    // había forma de barrer la columna de un vistazo. Con el estado arriba,
    // todos los bloqueados se ven iguales y saltan solos.
    const kumploPill = (c: Partial<MouvContact>, corto = false) => {
        const k = amlDe(c);
        if (!k) return null;
        const base: React.CSSProperties = {
            fontSize: 9.5, fontWeight: 700, letterSpacing: '0.5px',
            padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap', display: 'inline-block',
        };
        const ROJO = { b: 'rgba(248,113,113,0.32)', c: '#F87171' };
        const AMBAR = { b: 'rgba(251,191,36,0.32)', c: '#FBBF24' };
        const GRIS = { b: 'rgba(255,255,255,0.14)', c: '#878E88' };
        const VERDE = { b: 'rgba(74,222,128,0.3)', c: '#4ADE80' };

        const cat = String(k.categoria ?? '');
        const est = String(k.estado ?? '');

        // Cada caso: el estado que va en la insignia, el motivo que va debajo,
        // y la explicación completa para la ficha y para el tooltip.
        let tono = GRIS, estado = '', motivo = '', ayuda = '';
        if (k.aprobadoManual === true && est !== 'finalizado') {
            // Aprobado por Cumplimiento con la consulta todavía en curso.
            tono = VERDE; estado = 'APROBADO';
            ayuda = 'Revisado y aprobado por el equipo de cumplimiento de Lincoin. Se puede transferir.';
        } else if (est === 'procesando' || !est) {
            estado = 'CONSULTANDO';
            ayuda = 'Estamos consultando los antecedentes de esta persona. Suele tardar alrededor de un minuto. Mientras tanto no se le puede transferir.';
        } else if (est === 'en_espera') {
            estado = 'EN COLA';
            ayuda = 'La verificación de antecedentes está en cola y se completa sola. Mientras tanto no se le puede transferir.';
        } else if (est === 'sin_autorizacion') {
            estado = 'SIN AUTORIZAR';
            ayuda = 'El titular del documento no autoriza la consulta de su información. No impide transferirle.';
        } else if (est === 'documento_invalido') {
            // Un dato mal inscrito no se arregla esperando: la insignia dice
            // qué corregir. Antes decía "SIN RESULTADO · se está reintentando"
            // y el cliente insistía con "Volver a consultar" sin saber por qué
            // no servía (caso Ider Luna, 2026-11-05).
            tono = ROJO; estado = 'DOCUMENTO INVÁLIDO'; motivo = 'Corrige el número';
            // Revisión del 6 nov: k.detalle es el texto que devolvió el
            // proveedor de la consulta (puede traer su nombre o un error
            // técnico). Al cliente, siempre el texto fijo; el detalle crudo
            // solo lo ve un administrador.
            const textoFijo = 'El número de documento no es válido. Borra el beneficiario e inscríbelo con el número correcto.';
            ayuda = (currentUser as any)?.role === 'admin' && k.detalle ? String(k.detalle) : textoFijo;
        } else if (est !== 'finalizado') {
            const agotado = Number(k.intentos ?? 0) >= 8;
            tono = AMBAR; estado = agotado ? 'EN REVISIÓN' : 'SIN RESULTADO';
            ayuda = agotado
                ? 'La verificación no pudo completarse después de varios intentos. El equipo de cumplimiento la revisa; mientras tanto no se le puede transferir.'
                : 'La verificación no pudo completarse y se está reintentando sola. Mientras no haya resultado no se le puede transferir.';
        } else if (k.aprobadoManual === true) {
            tono = VERDE; estado = 'APROBADO';
            ayuda = 'Revisado y aprobado por el equipo de cumplimiento de Lincoin. Se puede transferir.';
        } else if (k.nombreCoincide === false) {
            // La identidad va ANTES que los antecedentes: si el nombre no es el
            // del documento, saber que otra persona está limpia no sirve de nada.
            tono = ROJO; estado = k.operable === false ? 'BLOQUEADO' : 'REVISAR'; motivo = 'Nombre incorrecto';
            ayuda = `El nombre inscrito no corresponde al documento. Según la Registraduría es ${k.nombreReal ?? 'otra persona'}.${pistaTipoDoc(c.docType ?? k.tipoDocumento)}`;
        } else if (k.documentoVigente === false) {
            tono = ROJO; estado = k.operable === false ? 'BLOQUEADO' : 'REVISAR'; motivo = 'Documento no vigente';
            ayuda = `El documento no está vigente${k.estadoDocumento ? `: ${k.estadoDocumento}` : ''}.`;
        } else if (cat === 'alto') {
            tono = ROJO; estado = k.operable === false ? 'BLOQUEADO' : 'RIESGO ALTO'; motivo = 'Riesgo alto';
            ayuda = 'Hallazgos de riesgo alto. No se puede transferir a esta persona.';
        } else if (est === 'finalizado' && k.proveedor !== 'sarblock' && k.operable !== false) {
            // Ficha de la época de TusDatos que no bloquea (23 nov): ya no
            // habilita envíos. Se reverifica con el proveedor actual la
            // primera vez que se le envía; los bloqueos de TusDatos (riesgo
            // alto, nombre, documento) se muestran arriba como siempre.
            // Con la verificación corriendo para esta cuenta, la pantalla la
            // reverifica sola al abrirse (amlPendientes): ya está en curso.
            // Cuenta como si no tuviera ficha: igual que un recién inscrito.
            tono = AMBAR; estado = amlCorre ? 'VERIFICANDO' : 'POR ACTUALIZAR';
            ayuda = amlCorre
                ? 'Estamos verificando los antecedentes de este beneficiario. Suele tardar cerca de un minuto.'
                : 'La verificación de antecedentes se actualiza la primera vez que le envíes (cerca de un minuto). Después ya le puedes enviar normal.';
        } else if (cat === 'medio') {
            // Va ANTES que «Falta una fuente» (23 dic): Cumplimiento veía
            // RIESGO MEDIO y el cliente VERIFICANDO para la misma ficha. El
            // riesgo es lo que se sabe; la fuente que falta va como motivo.
            const falta = faltaFuente(k);
            tono = AMBAR; estado = k.operable === false ? 'EN REVISIÓN' : 'RIESGO MEDIO'; motivo = falta ? 'Falta una fuente' : 'Riesgo medio';
            // retiene: false (p. ej. solo BDME, 25 nov): el servidor deja salir
            // el envío, así que la ayuda no puede decir "en revisión".
            ayuda = (k.retiene === false
                ? 'Hallazgos de riesgo medio que no impiden transferirle. Quedan a la vista de cumplimiento.'
                : 'Hallazgos de riesgo medio. Queda en revisión de cumplimiento.')
                + (falta ? ' Además falta la respuesta de una de las fuentes de antecedentes.' : '');
        } else if ((Number(k.fuentesEnCurso ?? 0) > 0 || k.incompleta === true || k.sarblock?.aggregateOutcome === 'PARTIAL') && k.pasaParcial !== true) {
            // Cerró sin una fuente de antecedentes (casi siempre la judicial):
            // el envío espera. Decía "RIESGO BAJO" y no dejaba transferir.
            tono = AMBAR; estado = 'VERIFICANDO'; motivo = 'Falta una fuente';
            ayuda = 'Falta la respuesta de una de las fuentes de antecedentes. Mientras tanto no se le puede transferir; se completa sola o la revisa el equipo de cumplimiento.';
        } else if (cat === 'sin_validar' && k.documentoNoEncontrado === true && !k.nombreReal) {
            // 9 nov: la Registraduría contestó que el número
            // no existe. La insignia decía solo "SIN VALIDAR" y nadie sabía
            // si era una falla del proveedor o qué había que hacer: casi
            // siempre es un número mal escrito y lo arregla quien lo inscribió.
            tono = AMBAR;
            estado = String(k.tipoDocumento ?? 'CC') === 'CC' ? 'CÉDULA NO ENCONTRADA' : 'DOCUMENTO NO ENCONTRADO';
            ayuda = 'La Registraduría no encontró este número. Confírmalo con el beneficiario: si está mal escrito, borra el beneficiario e inscríbelo con el número correcto. No impide transferirle.';
        } else if (cat === 'sin_validar') {
            // Un documento que la Registraduría no validó no se puede
            // categorizar: no se sabe de quién son esos antecedentes.
            estado = 'SIN VALIDAR';
            // Con nombre oficial el documento existe (Sarblock no confirmó su
            // estado): pedirle al cliente que revise el número lo confunde.
            ayuda = k.nombreReal
                ? 'La Registraduría devolvió el nombre de este documento, pero no confirmó su estado. No se encontraron antecedentes. No impide transferirle.'
                : 'No se pudo validar el documento. Revisa que el número esté correcto.';
        } else if (cat === 'bajo') {
            tono = VERDE; estado = 'RIESGO BAJO';
            ayuda = 'Hallazgos menores. Se puede operar con esta persona.';
        } else if (cat === 'ninguno' || cat === 'informativo') {
            // Dice "Riesgo bajo" igual que la categoría bajo (pedido del dueño,
            // 23 nov: "Sin hallazgos" confundía). El detalle de que no se
            // encontró nada queda en la ayuda, en Cumplimiento y en el reporte.
            tono = VERDE; estado = 'RIESGO BAJO';
            ayuda = 'No se encontraron antecedentes. Se puede operar con esta persona.';
        } else {
            estado = 'SIN RESULTADO';
            ayuda = 'La consulta terminó sin una categoría. No impide transferirle.';
        }

        // En la ficha va todo en una línea: hay ancho y se lee de corrido.
        if (!corto) {
            // Con el riesgo ya conocido y una fuente pendiente (23 dic): la
            // insignia dice el riesgo y la fuente va debajo. «AML · FALTA UNA
            // FUENTE · RIESGO MEDIO» se leía como un bloqueo.
            if (motivo === 'Falta una fuente' && estado !== 'VERIFICANDO') {
                return (
                    <span title={ayuda} style={{ display: 'inline-block' }}>
                        <span style={{ ...base, border: `1px solid ${tono.b}`, color: tono.c }}>AML · {estado}</span>
                        <span style={{ display: 'block', fontSize: 10.5, color: '#878E88', marginTop: 4, paddingLeft: 2, lineHeight: 1.3 }}>Falta verificar una fuente</span>
                    </span>
                );
            }
            // Cuando el motivo y el estado dicen lo mismo (riesgo medio que no
            // llega a bloquear) salía "AML · RIESGO MEDIO · RIESGO MEDIO".
            const cola = motivo && motivo.toUpperCase() !== estado
                ? `${motivo.toUpperCase()} · ${estado}`
                : estado;
            return (
                <span title={ayuda} style={{ ...base, border: `1px solid ${tono.b}`, color: tono.c }}>
                    AML · {cola}
                </span>
            );
        }
        return (
            <span title={ayuda} style={{ display: 'inline-block' }}>
                <span style={{ ...base, border: `1px solid ${tono.b}`, color: tono.c }}>{estado}</span>
                {motivo && (
                    <span style={{ display: 'block', fontSize: 10.5, color: '#878E88', marginTop: 4, paddingLeft: 2, lineHeight: 1.3 }}>{motivo}</span>
                )}
            </span>
        );
    };

    // La columna AML existe cuando la verificación de beneficiarios corre para
    // esta cuenta (Sarblock) o ya hay resultados guardados. Sin eso, una
    // columna vacía en todas las filas es peor que no tenerla.
    const COLS = amlActivo
        ? 'minmax(230px,1.4fr) 128px 146px minmax(150px,1fr) 106px 78px'
        : 'minmax(230px,1.4fr) 146px minmax(150px,1fr) 110px 82px';
    const CABECERAS = amlActivo
        ? ['BENEFICIARIO', 'AML', 'PAÍS Y RIEL', 'BANCO Y CUENTA', 'ESTADO', 'ACCIONES']
        : ['BENEFICIARIO', 'PAÍS Y RIEL', 'BANCO Y CUENTA', 'ESTADO', 'ACCIONES'];

    // El PDF del reporte. TusDatos lo sirve autenticado, así que no se puede
    // abrir con un enlace: viene por el servidor y se abre desde la memoria
    // del navegador. La credencial no sale de la Bóveda.
    const [pdfCargando, setPdfCargando] = useState(false);
    const verPdf = async (reportId: string) => {
        if (!currentUser?.id || pdfCargando) return;
        setPdfCargando(true);
        const r = await callTusdatos({ action: 'pdf', userId: currentUser.id, reportId });
        setPdfCargando(false);
        if (!r?.ok) { setNotice({ ok: false, text: r?.motivo ?? 'No se pudo abrir el reporte.' }); return; }
        try {
            const bin = atob(r.pdf);
            const buf = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
            const url = URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }));
            window.open(url, '_blank');
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch { setNotice({ ok: false, text: 'No se pudo abrir el reporte.' }); }
    };

    // Revisión manual del cumplimiento de un beneficiario (id del contacto).
    const [revisando, setRevisando] = useState<string | null>(null);
    // Por qué falló el último "Volver a consultar" de cada beneficiario.
    const [falloConsulta, setFalloConsulta] = useState<Record<string, string>>({});
    const revisarCumplimiento = async (c: MouvContact) => {
        if (!currentUser?.id || revisando) return;
        setRevisando(c.id);
        const docR = String(c.docNumber ?? '').replace(/\D/g, '');
        detalleTraidoRef.current.delete(docR);
        setSinDetalle(x => { const y = { ...x }; delete y[docR]; return y; });
        // Se lanza y se recoge: la consulta tarda cerca de un minuto, así que
        // el primer intento de recoger casi nunca la encuentra lista. El
        // webhook la cierra después, o la siguiente vuelta del reloj.
        const r = await callTusdatos({
            action: 'verificar_beneficiario', userId: currentUser.id,
            nombre: c.name, documento: String(c.docNumber ?? '').replace(/\D/g, ''),
            tipoDocumento: String(c.docType ?? 'CC').toUpperCase(),
        });
        await callTusdatos({ action: 'recoger_pendientes', userId: currentUser.id });
        await leerTusdatos(currentUser.id);
        setRevisando(null);
        // Si no se pudo lanzar, se dice por qué. Antes no se miraba la
        // respuesta: el botón "no hacía nada" y el motivo solo quedaba en el
        // registro de auditoría.
        // Va junto al botón (la ficha abierta tapa el aviso de la página).
        // Revisión del 6 nov: r.motivo es el texto crudo del servidor y puede
        // nombrar al aliado de la consulta ("… respondió 502"). Al cliente le
        // va un texto fijo; el motivo real queda en la consola y, para un
        // administrador, en pantalla.
        const esAdminVista = (currentUser as any)?.role === 'admin';
        if (r && r.ok === false) { try { console.warn('[antecedentes] no se pudo consultar:', r.motivo ?? r.message ?? r); } catch { /* */ } }
        setFalloConsulta(x => {
            const y = { ...x };
            if (r && r.ok === false) y[c.id] = esAdminVista && (r.motivo ?? r.message)
                ? String(r.motivo ?? r.message)
                : 'No se pudo completar la verificación. Intenta de nuevo en unos minutos.';
            else delete y[c.id];
            return y;
        });
    };

    // Menú "···" abierto: el id del contacto Y la posición del botón.
    // El menú se dibuja en posición FIJA, no dentro de la fila. La tarjeta de
    // la tabla recorta lo que se sale (overflow: hidden, que es lo que le da
    // las esquinas redondeadas), así que un menú absoluto dentro de la fila
    // quedaba cortado a la mitad — y en la última fila no se veía en absoluto.
    const [menuFor, setMenuFor] = useState<{ id: string; x: number; y: number; arriba: boolean } | null>(null);
    const abrirMenu = (id: string, e: React.MouseEvent<HTMLButtonElement>) => {
        if (menuFor?.id === id) { setMenuFor(null); return; }
        const r = e.currentTarget.getBoundingClientRect();
        // Si no cabe abajo, se abre hacia arriba. Un menú que se sale de la
        // pantalla obliga a hacer scroll a ciegas para alcanzarlo.
        const arriba = window.innerHeight - r.bottom < 110;
        setMenuFor({ id, x: r.right, y: arriba ? r.top : r.bottom, arriba });
    };
    // Cerrarlo al hacer scroll: queda anclado a un punto de la pantalla, y si
    // la lista se mueve el menú se despega de su fila.
    useEffect(() => {
        if (!menuFor) return;
        const cerrar = () => setMenuFor(null);
        window.addEventListener('scroll', cerrar, true);
        window.addEventListener('resize', cerrar);
        return () => { window.removeEventListener('scroll', cerrar, true); window.removeEventListener('resize', cerrar); };
    }, [menuFor]);
    const [formOpen, setFormOpen] = useState(false);
    // Paso 0: ¿banco o wallet? → banco: país → datos · wallet: datos wallet
    const [formStep, setFormStep] = useState<'type' | 'country' | 'data' | 'wallet'>('type');
    const [form, setForm] = useState({ ...emptyForm });
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
    // El aviso de error dentro de la ventana de inscribir, encima de lo que
    // hay que corregir. Fuera de la ventana no se veía.
    const avisoModal = formOpen && notice && !notice.ok ? (
        <div role="alert" style={{ background: 'rgba(251,191,36,0.09)', border: '1px solid rgba(251,191,36,0.35)', borderRadius: 10, padding: '10px 13px', fontSize: 12.5, lineHeight: 1.5, color: '#FBBF24', fontWeight: 500 }}>
            {notice.text}
        </div>
    ) : null;
    // Consulta AUTOMÁTICA de la llave Bre-B en el directorio de Mouv: al escribir
    // la llave se resuelve el TITULAR (nombre + documento) y su BANCO, y se
    // autollenan los campos. Evita errores de digitación del beneficiario.
    // sinTipo: el directorio dio el número pero no el tipo de documento.
    const [brebLookup, setBrebLookup] = useState<{ loading: boolean; found?: boolean; bank?: string | null; msg?: string; sinTipo?: boolean } | null>(null);
    useEffect(() => { setBrebLookup(null); }, [formOpen]);
    const resolveBrebKey = async () => {
        const key = form.brebKey.trim();
        // Consulta SIEMPRE que haya llave (no se cachea la última): así, si borras
        // y vuelves a escribir la misma llave, se consulta de nuevo. Solo se evita
        // llamar dos veces MIENTRAS ya está cargando.
        if (!key || brebLookup?.loading) return;
        setBrebLookup({ loading: true });
        try {
            const r: any = await callMouvProxy('resolve_breb_key', currentUser!.id, { keyValue: key, keyType: form.brebKeyType });
            if (r?.ok && r?.found) {
                // TODO junto o nada, y atado a LA LLAVE QUE SE CONSULTÓ.
                //
                // Antes esto era la fábrica de beneficiarios mezclados: el
                // nombre y el documento se negaban a pisar lo que ya hubiera
                // ("no le borro lo que escribió"), pero el banco SIEMPRE se
                // reemplazaba. Así que consultar una llave, corregirla por otra
                // y guardar dejaba inscrito el nombre y la cédula del PRIMER
                // titular con la llave del SEGUNDO. Eso es exactamente lo que
                // se vio en producción, y desde ahí toda la app lo repetía sin
                // contradecirse: pantalla, comprobante y control de
                // antecedentes, todos sobre la cédula equivocada.
                //
                // Ahora los tres campos vienen del MISMO titular. Si el usuario
                // ya había escrito un nombre o un documento distinto, no se le
                // pisa en silencio: se le dice y decide él.
                setForm(fm => {
                    // La respuesta llegó tarde y la llave ya es otra: se
                    // descarta. Sin esto, una consulta lenta aterrizaba sobre
                    // el formulario siguiente.
                    if (fm.brebKey.trim() !== key) return fm;
                    const real = String(r.fullName ?? '').trim();
                    // El directorio entrega el NIT sin dígito de verificación;
                    // acá va completo, así que se le calcula y se le agrega.
                    const docCrudo = String(r.idValue ?? '').trim();
                    // Si el titular es una EMPRESA (su número tiene forma de NIT
                    // de empresa), el tipo pasa a NIT. Antes se quedaba en
                    // "Cédula", que es el de arranque: la empresa quedaba
                    // inscrita con CC y la consulta de antecedentes, hecha como
                    // cédula, la marcaba de riesgo alto.
                    const esEmpresa = esNitEmpresa(docCrudo);
                    // El tipo que dé el directorio manda sobre el de arranque
                    // (Cédula): un PPT inscrito como cédula se consultaba en
                    // la Registraduría y salía a nombre de otra persona.
                    const tipoDir = DOC_TYPES.some(d => d.v === r.idType) ? String(r.idType) : null;
                    const tipo = esEmpresa ? 'NIT' : (tipoDir ?? fm.docType);
                    const doc = tipo === 'NIT' ? completarNit(docCrudo) : docCrudo;
                    const escritoNombre = fm.name.trim();
                    const escritoDoc = fm.docNumber.trim();
                    const chocaN = !!real && !!escritoNombre && escritoNombre.toLowerCase() !== real.toLowerCase();
                    const chocaD = !!doc && !!escritoDoc && nitSinDv(escritoDoc) !== nitSinDv(doc);
                    if (chocaN || chocaD) return { ...fm, bank: fm.bank };   // no se toca nada: manda el aviso
                    return {
                        ...fm,
                        kind: esEmpresa ? 'empresa' : fm.kind,
                        name: real || fm.name,
                        docNumber: doc || fm.docNumber,
                        docType: doc ? (tipo || 'CC') : fm.docType,
                        bank: r.bank ?? fm.bank,
                    };
                });
                const realN = String(r.fullName ?? '').trim();
                const realD = String(r.idValue ?? '').trim();
                const chocaAviso =
                    (!!realN && !!form.name.trim() && form.name.trim().toLowerCase() !== realN.toLowerCase())
                    || (!!realD && !!form.docNumber.trim() && nitSinDv(form.docNumber.trim()) !== nitSinDv(realD));
                setBrebLookup({
                    loading: false, found: true, bank: r.bank ?? null,
                    sinTipo: !!realD && !esNitEmpresa(realD) && !DOC_TYPES.some(d => d.v === r.idType),
                    msg: chocaAviso
                        ? `Esta llave es de ${realN || 'otra persona'}${realD ? ` (${realD})` : ''}, no de lo que escribiste. Borra el nombre y el documento para que se llenen solos, o revisa la llave.`
                        : (r.fuente === 'respaldo' || r.fuente === 'finity')
                            // Respaldo (Mouv caído): Finity no trae la cédula.
                            ? `Titular: ${realN || 'verificado'}. Escribe su documento: el directorio no lo trajo.`
                            : (realN ? `Titular: ${realN}` : 'Llave verificada'),
                });
                return;
            }
            if (r?.found === false) {
                setBrebLookup({ loading: false, found: false, msg: 'La llave no existe o no está activa.' });
            } else {
                // El servidor dice por qué (p. ej. directorio Bre-B caído).
                setBrebLookup({ loading: false, msg: r?.message || 'No se pudo consultar la llave ahora. Puedes escribir el nombre manualmente.' });
            }
        } catch {
            setBrebLookup({ loading: false, msg: 'No se pudo consultar la llave ahora.' });
        }
    };
    // Contacto abierto en el modal de detalle (clic sobre la fila)
    const [detail, setDetail] = useState<MouvContact | null>(null);
    // Completar ciudad y dirección de un beneficiario ya inscrito (los de
    // antes no las tienen, y sin ellas el documento soporte sale rechazado).
    const [dirEdit, setDirEdit] = useState<{ cityCode: string; address: string; guardando: boolean; error: string | null } | null>(null);
    const guardarDireccion = async (c: MouvContact) => {
        if (!dirEdit) return;
        const d = direccionDelForm(dirEdit);
        if ('error' in d) { setDirEdit({ ...dirEdit, error: d.error }); return; }
        if (!d.cityCode) { setDirEdit({ ...dirEdit, error: 'Elige la ciudad.' }); return; }
        setDirEdit({ ...dirEdit, guardando: true, error: null });
        const actualizado: MouvContact = { ...c, ...d, address: d.address ?? '' };
        const ok = await cambiarContactos({ [c.id]: { ...d, address: d.address ?? '' } });
        if (!ok) { setDirEdit({ ...dirEdit, guardando: false, error: 'No se pudo guardar (sesión vencida o permisos). Vuelve a entrar e inténtalo otra vez.' }); return; }
        setDirEdit(null);
        setDetail(actualizado);
    };
    // Al abrir una ficha sin ciudad, se propone la del lugar de expedición
    // de la cédula (Registraduría), si la consulta de antecedentes la trajo.
    useEffect(() => {
        if (!detail || detail.cityCode || (detail.country ?? 'Colombia') !== 'Colombia' || detail.accountKind === 'wallet') { setDirEdit(null); return; }
        const cod = String(amlDe(detail)?.lugarExpedicionCodigo ?? '');
        setDirEdit(cod && municipioPorCodigo(cod) ? { cityCode: cod, address: detail.address ?? '', guardando: false, error: null } : null);
    }, [detail?.id]); // eslint-disable-line react-hooks/exhaustive-deps
    // Los hallazgos van PLEGADOS. Treinta y cinco renglones empujan el resto
    // de la ficha fuera de la pantalla y esconden lo que de verdad importa:
    // el veredicto y los botones.
    const [verHallazgos, setVerHallazgos] = useState(false);
    // Ficha KYC abierta encima del detalle. Se cierra al cambiar de
    // beneficiario o al cerrar el detalle.
    const [kycAbierto, setKycAbierto] = useState(false);
    useEffect(() => { setKycAbierto(false); }, [detail?.id]);

    // Al abrir la ficha, si la consulta ya terminó pero el detalle de los
    // hallazgos no quedó guardado —consultas anteriores a que se empezara a
    // guardar—, se trae del reporte. Leer un reporte que YA existe no gasta un
    // crédito: el crédito se gastó al lanzar la consulta.
    const detalleTraidoRef = useRef<Set<string>>(new Set());
    // Documentos cuyo bloqueo no trae el porqué ni hay de dónde leerlo: ahí
    // se ofrece volver a consultar (que ya no reusa un bloqueo sin detalle).
    const [sinDetalle, setSinDetalle] = useState<Record<string, boolean>>({});
    useEffect(() => {
        const uid = currentUser?.id;
        if (!uid || !detail) return;
        setVerHallazgos(false);
        const doc = String(detail.docNumber ?? '').replace(/\D/g, '');
        if (!doc || detalleTraidoRef.current.has(doc)) return;
        const k = fichaAml(doc);
        if (!k || k.estado !== 'finalizado') return;
        if (Array.isArray(k.hallazgos) && k.hallazgos.length) return;
        // Un "riesgo alto" sin conteo también tiene que mostrar el porqué:
        // antes solo se pedía el detalle si había hallazgos contados, y un
        // bloqueo reusado sin conteo quedaba sin explicación.
        const bloquea = k.categoria === 'alto' || k.categoria === 'medio';
        if (((k.altos ?? 0) + (k.medios ?? 0)) === 0 && !bloquea) return;
        detalleTraidoRef.current.add(doc);
        if (!k.reportId) { setSinDetalle(x => ({ ...x, [doc]: true })); return; }
        (async () => {
            const r = await callTusdatos({ action: 'hallazgos', userId: uid, documento: doc });
            if (r?.ok) await leerTusdatos(uid);
            else setSinDetalle(x => ({ ...x, [doc]: true }));
        })();
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [detail?.id, currentUser?.id]);


    // Buscador + filtros de la lista
    const [search, setSearch] = useState('');
    const [showFilters, setShowFilters] = useState(false);
    const [fCountry, setFCountry] = useState('all');
    const [fType, setFType] = useState<'all' | 'bank' | 'wallet'>('all');
    const [fStatus, setFStatus] = useState<'all' | 'aprobada' | 'en_proceso' | 'rechazada'>('all');

    // ── INFRAESTRUCTURA SEPARADA ─────────────────────────────
    // Cuentas bancarias (mouvContacts) y wallets (walletContacts) viven
    // en LISTAS DISTINTAS de raw_data: guardar una jamás pisa a la otra.
    // Cada lista puede venir anidada (raw_data.X, recién guardada) o
    // aplanada al nivel superior (perfil recargado) — se lee donde esté.
    const cu: any = currentUser as any;
    const readList = (key: string): MouvContact[] =>
        Array.isArray(cu?.raw_data?.[key]) ? cu.raw_data[key]
        : Array.isArray(cu?.[key]) ? cu[key]
        : [];
    const rawBankList = readList('mouvContacts');
    // Compat: wallets viejas que quedaron dentro de mouvContacts
    const bankContacts: MouvContact[] = rawBankList.filter((c: any) => c?.accountKind !== 'wallet');
    const walletContacts: MouvContact[] = [
        ...readList('walletContacts'),
        ...rawBankList.filter((c: any) => c?.accountKind === 'wallet'),
    ];
    // Vista combinada (lista e interfaz)
    // Lo más reciente primero: una cuenta recién inscrita aparece arriba,
    // sin depender del orden en que quedó guardada la lista.
    const fechaDe = (c: any) => { const t = Date.parse(String(c?.createdAt ?? '')); return Number.isFinite(t) ? t : 0; };
    const contacts: MouvContact[] = [...walletContacts, ...bankContacts]
        .map((c, i) => ({ c, i }))
        .sort((a, b) => (fechaDe(b.c) - fechaDe(a.c)) || (a.i - b.i))
        .map(x => x.c);

    // Guarda UNA lista bajo SU llave a TRAVÉS DEL SERVIDOR (service-role):
    // la edge function escribe raw_data sin pasar por RLS ni el candado —
    // así se acabó el "se guarda en memoria y desaparece al recargar".
    // Actualiza el estado local con lo que la base confirma que quedó.
    // Cada cambio se aplica sobre la lista FRESCA de la base (no sobre la copia
    // en memoria): la sincronización con el banco corre cada 15 s con la lista
    // que había al arrancar, y cuando guardaba la lista completa borraba al
    // beneficiario que se acababa de inscribir. Ahora se agrega, se cambia o
    // se quita UN contacto por id, y lo demás queda como está en la base.
    const listaDe = (c: any): 'mouvContacts' | 'walletContacts' =>
        rawBankList.some((b: any) => b?.id === c?.id) ? 'mouvContacts' : c?.accountKind === 'wallet' ? 'walletContacts' : 'mouvContacts';
    const agregarContacto = async (c: MouvContact): Promise<boolean> => {
        if (!currentUser?.id) return false;
        const key = c.accountKind === 'wallet' ? 'walletContacts' : 'mouvContacts';
        const local = key === 'walletContacts' ? readList('walletContacts') : rawBankList;
        return actualizarListaRaw(currentUser.id, key, l => [c, ...l.filter((x: any) => x?.id !== c.id)], local);
    };
    const cambiarContactos = async (cambios: Record<string, Partial<MouvContact>>, key: 'mouvContacts' | 'walletContacts' = 'mouvContacts'): Promise<boolean> => {
        if (!currentUser?.id) return false;
        if (!Object.keys(cambios).length) return true;
        return actualizarListaRaw(currentUser.id, key, l => l.map((x: any) => (x?.id && cambios[x.id]) ? { ...x, ...cambios[x.id] } : x));
    };
    const quitarContacto = async (c: MouvContact): Promise<boolean> => {
        if (!currentUser?.id) return false;
        return actualizarListaRaw(currentUser.id, listaDe(c), l => l.filter((x: any) => x?.id !== c.id));
    };

    // Normaliza un número de cuenta / dirección para comparar (solo dígitos en
    // bancos; minúsculas y sin espacios en wallets) → detectar duplicados.
    const normAccount = (v: string, isWallet: boolean) =>
        isWallet ? v.trim().toLowerCase() : v.replace(/\D/g, '');

    // `numeroConfirmado`: el cliente ya vio la cuenta completa en la ventana
    // de confirmación y dijo que es la correcta.
    const saveContact = async (numeroConfirmado?: boolean) => {
        if (!currentUser?.id || saving) return;
        let f = form;

        // ── Wallet (solo USD): validar dirección y guardar aprobada ──
        if (f.accountKind === 'wallet') {
            if (!f.name.trim()) { setNotice({ ok: false, text: 'Ponle un nombre o alias al destinatario.' }); return; }
            if (!WALLET_ADDR_RX[f.walletNetwork]?.test(f.accountNumber.trim())) {
                setNotice({ ok: false, text: f.walletNetwork === 'TRC-20'
                    ? 'Dirección TRC-20 inválida: debe empezar con T y tener 34 caracteres.'
                    : 'Dirección BEP-20 inválida: debe empezar con 0x y tener 42 caracteres.' });
                return;
            }
            // Deduplicar: la misma dirección + red ya inscrita → no repetir.
            const wAddr = normAccount(f.accountNumber, true);
            const dupW = walletContacts.find(c => normAccount(c.accountNumber, true) === wAddr && (c.walletNetwork ?? 'TRC-20') === f.walletNetwork);
            if (dupW) { setNotice({ ok: false, text: `Ya tienes esta wallet inscrita como “${dupW.name}”. No es necesario inscribirla de nuevo.` }); return; }
            setSaving(true);
            const wc: MouvContact = {
                id: `ct_${Math.random().toString(36).slice(2, 10)}`,
                mouvId: null,
                kind: f.kind,
                name: f.name.trim(),
                docType: '—', docNumber: '—',
                country: 'Estados Unidos',
                bank: `Wallet ${f.walletCoin} ${f.walletNetwork}`,
                accountType: 'savings',
                accountNumber: f.accountNumber.trim(),
                status: 'aprobada',
                createdAt: new Date().toISOString(),
                lastError: null,
                accountKind: 'wallet',
                walletCoin: f.walletCoin,
                walletNetwork: f.walletNetwork,
            };
            const okW = await agregarContacto(wc);
            setSaving(false);
            setFormOpen(false);
            setForm({ ...emptyForm });
            setNotice(okW
                ? { ok: true, text: `✅ Wallet inscrita (${wc.name}). Ya puedes enviarle USD.` }
                : { ok: false, text: '⚠ El contacto NO quedó guardado en el servidor (sesión vencida o permisos de la base). Cierra sesión, vuelve a entrar e inscríbelo otra vez. Si persiste, avísale al administrador.' });
            return;
        }

        // ── BRE-B (solo Colombia): inscribir por llave ──
        if (f.country === 'Colombia' && f.destKind === 'breb') {
            if (!f.name.trim()) { setNotice({ ok: false, text: 'Ponle un alias al destinatario.' }); return; }
            if (!f.brebKey.trim()) { setNotice({ ok: false, text: 'Escribe la llave Bre-B.' }); return; }
            if (f.docType !== 'NIT' && esNitEmpresa(f.docNumber)) { setNotice({ ok: false, text: NIT_COMO_CEDULA }); return; }
            // En Bre-B el documento es opcional; si es un NIT, va completo.
            if (f.docType === 'NIT' && f.docNumber.trim()) {
                const v = validarNit(f.docNumber);
                if (!v.ok) { setNotice({ ok: false, text: v.texto }); return; }
            }
            if (f.docType === 'CC' && f.docNumber.trim()) {
                const v = validarCedula(f.docNumber);
                if (!v.ok) { setNotice({ ok: false, text: v.texto }); return; }
            }
            const keyNorm = f.brebKey.trim().toLowerCase();
            const dupK = bankContacts.find(c => c.destKind === 'breb' && (c.brebKey ?? '').trim().toLowerCase() === keyNorm);
            if (dupK) { setNotice({ ok: false, text: `Ya tienes esta llave inscrita como “${dupK.name}”.` }); return; }
            const dirK = direccionDelForm(f);
            if ('error' in dirK) { setNotice({ ok: false, text: dirK.error }); return; }
            setSaving(true); setNotice(null);
            // Bre-B no exige inscripción previa vía API: Mouv resuelve la llave
            // (resolve-key, SARLAFT) al momento del envío. El destinatario
            // queda APROBADO y usable de una.
            const brebContact: MouvContact = {
                id: `ct_${Math.random().toString(36).slice(2, 10)}`,
                mouvId: null, kind: f.kind, name: f.name.trim(),
                docType: f.docType, docNumber: limpiarDoc(f.docNumber, f.docType) || '—',
                country: 'Colombia', bank: f.bank.trim() || `Bre-B · ${brebKeyLabel(f.brebKeyType)}`,
                accountType: 'savings', accountNumber: f.brebKey.trim(),
                status: 'aprobada', createdAt: new Date().toISOString(), lastError: null,
                destKind: 'breb', brebKeyType: f.brebKeyType, brebKey: f.brebKey.trim(),
                notifyEmail: f.notifyEmail.trim() || undefined, notifyPhone: f.notifyPhone.trim() || undefined,
                ...dirK,
            };
            const okK = await agregarContacto(brebContact);
            setSaving(false); setFormOpen(false); setForm({ ...emptyForm });
            if (!okK) { setNotice({ ok: false, text: '⚠ El destinatario NO quedó guardado en el servidor (sesión vencida o permisos). Vuelve a entrar e inscríbelo otra vez.' }); return; }
            setNotice({ ok: true, text: `✅ Destinatario Bre-B inscrito (${brebContact.name}). Ya puedes dispersarle.` });
            return;
        }

        if (!f.name.trim() || !f.docNumber.trim() || !f.bank.trim() || !f.accountNumber.trim()) {
            setNotice({ ok: false, text: 'Completa nombre, documento, banco y número de cuenta.' });
            return;
        }
        if (f.country === 'Colombia') {
            const nd = f.accountNumber.replace(/\D/g, '');
            if (nd.length < 6 || nd.length > 20) { setNotice({ ok: false, text: 'El número de cuenta debe tener entre 6 y 20 dígitos, sin guiones ni espacios.' }); return; }
            f = { ...f, accountNumber: nd };
        }
        // ── CONFIRMAR EL NÚMERO DE CUENTA ─────────────────────────────────
        // 4 nov: 2.000.000 por ACH salieron a la cuenta …4304 cuando la del
        // beneficiario era …4309: un dígito mal escrito. Por ACH nadie compara
        // el número con el titular (ni nosotros, ni el aliado, ni ACH): la plata
        // llega a quien tenga ese número. Mientras no haya validación de
        // titularidad con el banco, se confirma viendo el número completo.
        // (El campo para escribirlo dos veces se quitó el 10 nov a pedido del
        // equipo; queda la ventana de confirmación.)
        const normNum = (v: string) => f.country === 'Colombia' ? String(v ?? '').replace(/\D/g, '') : String(v ?? '').replace(/[\s-]/g, '')
        if (numeroConfirmado !== true) {
            const num = normNum(f.accountNumber);
            const agrupado = num.replace(/(\d{4})(?=\d)/g, '$1 ');
            setConfirmar({
                titulo: '¿El número de cuenta es correcto?',
                cuerpo: `${f.bank} · ${f.accountType === 'checking' ? 'Corriente' : 'Ahorros'}\n${agrupado}\nA nombre de ${f.name.trim()} · ${f.docType} ${f.docNumber.trim()}\n\nRevísalo dígito por dígito con el beneficiario. Si un número está mal, la plata le llega a otra persona y recuperarla depende del banco.`,
                okLabel: 'Sí, es correcto',
                tono: 'normal',
                onOk: () => { void saveContact(true); },
            });
            return;
        }
        if (f.country === 'Colombia' && f.docType !== 'NIT' && esNitEmpresa(f.docNumber)) { setNotice({ ok: false, text: NIT_COMO_CEDULA }); return; }
        // Un NIT va completo: 10 dígitos, con el de verificación, y que cuadre.
        if (f.docType === 'NIT') {
            const v = validarNit(f.docNumber);
            if (!v.ok) { setNotice({ ok: false, text: v.texto }); return; }
        }
        // Una cédula de 11 dígitos se inscribía y la consulta de antecedentes
        // la rechazaba en cada intento: se frena aquí, donde se corrige.
        if (f.country === 'Colombia' && f.docType === 'CC') {
            const v = validarCedula(f.docNumber);
            if (!v.ok) { setNotice({ ok: false, text: v.texto }); return; }
        }
        // Deduplicar: mismo banco + mismo número de cuenta ya inscrito → no repetir.
        const bAcc = normAccount(f.accountNumber, false);
        // Solo contra otras cuentas BANCARIAS (ACH). Un beneficiario Bre-B
        // guarda su LLAVE en accountNumber y el banco de la llave (p. ej.
        // Nequi): con la llave de celular @3234197556 y la cuenta Nequi
        // 3234197556 —el mismo número— la regla creía que era la misma cuenta
        // y no dejaba inscribir por ACH a quien ya estaba por Bre-B. Una misma
        // persona puede tener Bre-B y varias cuentas (Nequi, Daviplata,
        // Davivienda…); lo que no se repite es el mismo banco + número.
        const dupB = bankContacts.find(c => c.destKind !== 'breb' && c.accountKind !== 'wallet'
            && normAccount(c.accountNumber, false) === bAcc && (c.bank || '').toLowerCase() === f.bank.toLowerCase() && (c.country || 'Colombia') === f.country);
        if (dupB) { setNotice({ ok: false, text: `Ya tienes esta cuenta de ${f.bank} inscrita como “${dupB.name}”. No es necesario inscribirla de nuevo.` }); return; }
        const dirB: ReturnType<typeof direccionDelForm> = f.country === 'Colombia' ? direccionDelForm(f) : {};
        if ('error' in dirB) { setNotice({ ok: false, text: dirB.error }); return; }
        setSaving(true);
        setNotice(null);

        // ── ACH → inscripción REAL en Finity (create_external_account). La
        // cuenta queda EN PROCESO hasta que Finity la verifique y apruebe —
        // la sincronización (automática al entrar aquí, o el botón) trae el
        // estado. Si el registro falla, el contacto se guarda igual con el
        // error visible y la sync lo reintenta.
        const isColombiaAch = f.country === 'Colombia';
        let finityId: string | null = null;
        let status: ContactStatus = isColombiaAch ? 'en_proceso' : 'aprobada';
        let lastError: string | null = null;
        let regHttp: number | null = null;
        if (isColombiaAch && c2Activa) {
            try {
                const rr = await callFinity('create_external_account', currentUser.id, {
                    data: buildMouvAccountBody({ ...f, name: f.name.trim(), docNumber: limpiarDoc(f.docNumber, f.docType), accountNumber: f.accountNumber.trim() }),
                });
                const dd = (rr?.data ?? {}) as any;
                const fid = rr?.id ?? dd.id ?? dd.external_account_id ?? dd.account_id ?? dd?.account?.id ?? dd?.data?.id ?? null;
                if (rr?.ok && fid) {
                    finityId = String(fid);
                    // La respuesta de CREACIÓN puede venir con un estado
                    // optimista ('active') aunque el banco AÚN esté
                    // verificando — confiar en él dejaba enviar antes de
                    // tiempo y el envío rebotaba. La cuenta SIEMPRE arranca
                    // en validación; la aprobación real llega por la
                    // sincronización con la LISTA del proveedor.
                    const st0 = estadoDeFila(dd);
                    status = st0 === 'rechazada' ? 'rechazada' : 'en_proceso';
                } else {
                    lastError = `[registro bancario] HTTP ${rr?.status ?? '—'}: ${JSON.stringify(rr?.data ?? rr).slice(0, 260)}`;
                    regHttp = Number(rr?.status) || 0;
                }
            } catch (e: any) {
                lastError = `[registro bancario] ${String(e?.message ?? e)}`;
                regHttp = 0;
            }
        }

        const contact: MouvContact = {
            id: `ct_${Math.random().toString(36).slice(2, 10)}`,
            mouvId: finityId,
            finityId,
            kind: f.kind,
            name: f.name.trim(),
            docType: f.docType,
            docNumber: limpiarDoc(f.docNumber, f.docType),
            country: f.country,
            bank: f.bank,
            accountType: f.accountType,
            accountNumber: f.accountNumber.trim(),
            status,
            createdAt: new Date().toISOString(),
            lastError,
            // Si falló, el reintento automático respeta la espera según el
            // código (5 min sin respuesta; 30 min si Finity frenó).
            ...(regHttp !== null ? { regIntentoAt: new Date().toISOString(), regHttp } : {}),
            destKind: 'ach',
            ...dirB,
        };
        const okB = await agregarContacto(contact);
        setSaving(false);
        setFormOpen(false);
        setForm({ ...emptyForm });
        if (!okB) { setNotice({ ok: false, text: '⚠ El contacto NO quedó guardado en el servidor (sesión vencida o permisos de la base). Cierra sesión, vuelve a entrar e inscríbelo otra vez. Si persiste, avísale al administrador.' }); return; }
        setNotice(status === 'aprobada' || (!c2Activa && enviableSinValidar(contact, status))
            ? { ok: true, text: `✅ Contacto inscrito (${contact.name}). Ya puedes transferirle${!c2Activa && status !== 'aprobada' ? ` por ${txtCuentasSinValidar}` : ''}.` }
            : { ok: true, text: `✅ Cuenta inscrita (${contact.name}) — quedó EN VALIDACIÓN con el banco. Te avisaremos por correo cuando quede aprobada; suele tardar poco.` });
    };

    // ── Sincronizar estados con FINITY (solo cuentas ACH de Colombia) ──
    // Lee las external accounts de Finity y empareja por id o número de
    // cuenta: el estado del proveedor (Aprobada / Rechazada / En proceso)
    // manda. Bre-B NO pasa por aquí: Mouv resuelve la llave al enviar.
    const [syncing, setSyncing] = useState(false);
    // Respuesta cruda de la lista de cuentas de Finity (debug del matching)
    const [listRaw, setListRaw] = useState<any>(null);
    const isFinityAch = (c: MouvContact) =>
        (c.country ?? 'Colombia') === 'Colombia' && c.destKind !== 'breb' && c.accountKind !== 'wallet';
    // Candado real (no el estado de React): el reloj de 15 s guarda una copia
    // vieja de 'syncing' y podía lanzar dos sincronizaciones a la vez.
    const syncEnCurso = useRef(false);
    const syncStatuses = async (silent = false) => {
        if (!currentUser?.id || syncEnCurso.current || !c2Activa) return;
        const targets = bankContacts.filter(isFinityAch);
        if (targets.length === 0) return;
        syncEnCurso.current = true;
        setSyncing(true);
        try {
            // 0) Reintentar la inscripción de cuentas ACH que quedaron sin ID
            //    de Finity (la primera inscripción falló — auth o red).
            let retried = bankContacts;
            const cambiosReg: Record<string, Partial<MouvContact>> = {};
            const pendingReg = bankContacts
                .filter(c => isFinityAch(c) && !(c.finityId ?? c.mouvId) && puedeReintentarRegistro(c))
                .slice(0, 3);
            for (const c0 of pendingReg) {
                const intentoAt = new Date().toISOString();
                // El número queda guardado ya limpio: así ese reintento por
                // guiones ocurre una sola vez, nunca en bucle.
                const numLimpio = String(c0.accountNumber ?? '').replace(/\D/g, '');
                const c = numLimpio && numLimpio !== c0.accountNumber ? { ...c0, accountNumber: numLimpio } : c0;
                if (c !== c0) cambiosReg[c.id] = { accountNumber: numLimpio };
                try {
                    const rr = await callFinity('create_external_account', currentUser.id, {
                        data: buildMouvAccountBody(c),
                    });
                    const dd = (rr?.data ?? {}) as any;
                    const fid = rr?.id ?? dd.id ?? dd.external_account_id ?? dd.account_id ?? dd?.account?.id ?? dd?.data?.id ?? null;
                    if (rr?.ok && fid) {
                        cambiosReg[c.id] = { ...cambiosReg[c.id], mouvId: String(fid), finityId: String(fid), status: estadoDeFila(dd) === 'rechazada' ? 'rechazada' : 'en_proceso', lastError: null, regIntentoAt: intentoAt, regHttp: Number(rr?.status) || 201 };
                    } else {
                        // Guardar el rechazo de Finity — visible en el detalle del contacto
                        cambiosReg[c.id] = { ...cambiosReg[c.id], lastError: `[${new Date().toLocaleTimeString('es-CO')}] HTTP ${rr?.status ?? '—'} en ${rr?.path ?? '¿?'}: ${JSON.stringify(rr?.data ?? rr).slice(0, 260)}`, regIntentoAt: intentoAt, regHttp: Number(rr?.status) || 0 };
                    }
                } catch (e: any) {
                    cambiosReg[c.id] = { ...cambiosReg[c.id], lastError: String(e?.message ?? e), regIntentoAt: intentoAt, regHttp: 0 };
                }
            }
            if (Object.keys(cambiosReg).length) {
                retried = retried.map(x => cambiosReg[x.id] ? { ...x, ...cambiosReg[x.id] } as MouvContact : x);
                await cambiarContactos(cambiosReg);
            }

            const r = await callFinity('external_accounts', currentUser.id);
            setListRaw({ status: r?.status, path: r?.path, data: r?.data });
            const d: any = r?.data ?? {};
            let rows: any[] = Array.isArray(d) ? d
                : Array.isArray(d.data) ? d.data
                : Array.isArray(d.items) ? d.items
                : Array.isArray(d.accounts) ? d.accounts
                : Array.isArray(d.external_accounts) ? d.external_accounts
                : Array.isArray(d.results) ? d.results : [];
            // Fallback: primer array de objetos que aparezca (hasta 2 niveles)
            if (rows.length === 0 && d && typeof d === 'object') {
                outer: for (const v of Object.values(d)) {
                    if (Array.isArray(v) && v.length && typeof v[0] === 'object') { rows = v as any[]; break; }
                    if (v && typeof v === 'object') {
                        for (const vv of Object.values(v as Record<string, unknown>)) {
                            if (Array.isArray(vv) && vv.length && typeof vv[0] === 'object') { rows = vv as any[]; break outer; }
                        }
                    }
                }
            }
            if (rows.length > 0) {
                let changed = false;
                const cambiosSync: Record<string, Partial<MouvContact>> = {};
                const newlyApproved: MouvContact[] = [];
                const next = retried.map(c => {
                    if (!isFinityAch(c)) return c;
                    const cid = c.finityId ?? c.mouvId;
                    const idDe = (x: any) => String(x.id ?? x.external_account_id ?? x.account_id ?? '');
                    const accDe = (x: any) => String(x.account_number ?? x.accountNumber ?? x.number ?? x.account ?? '');
                    const cDigits = String(c.accountNumber).replace(/\D/g, '');
                    const cDoc = String(c.docNumber ?? '').replace(/\D/g, '');
                    // EN ORDEN, y no "la primera fila que cumpla cualquiera":
                    // 1) por el id de Finity; 2) por el número COMPLETO; 3) por
                    // un número enmascarado (****1185) SOLO si una única fila
                    // termina así y, si trae documento, es el del beneficiario.
                    // Antes una fila de otra cuenta que terminaba igual podía
                    // ganarle a la propia: el contacto copiaba su estado y su id.
                    const porId = cid ? rows.find((x: any) => idDe(x) === String(cid)) : null;
                    const porNumero = !porId && cDigits ? rows.find((x: any) => accDe(x).replace(/\D/g, '') === cDigits) : null;
                    const enmascaradas = !porId && !porNumero && cDigits ? rows.filter((x: any) => {
                        const acc = accDe(x); const d = acc.replace(/\D/g, '');
                        if (!/[*·•]/.test(acc) || d.length < 4 || !cDigits.endsWith(d.slice(-4))) return false;
                        const docFila = String(x.account_holder_id_number ?? x.account?.account_holder_id_number ?? '').replace(/\D/g, '');
                        return !docFila || !cDoc || docFila === cDoc || docFila.startsWith(cDoc) || cDoc.startsWith(docFila);
                    }) : [];
                    const row = porId ?? porNumero ?? (enmascaradas.length === 1 ? enmascaradas[0] : null);
                    if (!row) return c;
                    const st = estadoDeFila(row);
                    const crudo = estadoCrudo(row);
                    const fid = row.id ?? row.external_account_id ?? row.account_id ?? c.mouvId;
                    if ((st && st !== contactStatus(c)) || (fid && fid !== c.mouvId) || crudo !== (c as any).providerStatus) {
                        changed = true;
                        const wasApproved = contactStatus(c) === 'aprobada';
                        const cambio = { status: st ?? contactStatus(c), providerStatus: crudo, mouvId: fid ? String(fid) : c.mouvId, finityId: fid ? String(fid) : (c.finityId ?? c.mouvId) } as Partial<MouvContact>;
                        cambiosSync[c.id] = cambio;
                        const updated = { ...c, ...cambio } as MouvContact;
                        if (st === 'aprobada' && !wasApproved) newlyApproved.push(updated);
                        return updated;
                    }
                    return c;
                });
                if (changed) {
                    void next;
                    await cambiarContactos(cambiosSync);
                    // Correo "Contacto aprobado" — server-side, al correo del
                    // propio usuario. Solo en la TRANSICIÓN a aprobada (la
                    // persistencia evita reenviarlo en cada sincronización).
                    for (const c of newlyApproved) {
                        // El texto lo arma el servidor (lista cerrada de
                        // eventos); acá solo va el nombre, que allá se escapa.
                        callMouv('email_event', currentUser!.id, {
                            evento: 'contacto_aprobado',
                            nombre: c.name,
                        }).catch(() => {});
                    }
                    if (!silent) setNotice({ ok: true, text: 'Estados sincronizados con el banco.' });
                } else if (!silent) {
                    setNotice({ ok: true, text: 'Estados al día — sin cambios.' });
                }
            } else if (!silent) {
                // Mostrar la respuesta cruda ayuda a mapear el formato real de la lista
                setNotice({ ok: false, text: `El banco no devolvió cuentas para comparar. Respuesta (${r?.status ?? '—'}): ${JSON.stringify(r?.data ?? r).slice(0, 220)}` });
            }
        } catch { /* red flaky: se reintenta en la próxima visita */ }
        syncEnCurso.current = false;
        setSyncing(false);
    };
    // El reloj llama SIEMPRE a la versión más reciente (con los contactos
    // actuales): antes usaba la de cuando arrancó y un contacto agregado
    // después no se reintentaba hasta recargar la página.
    const syncRef = useRef(syncStatuses);
    syncRef.current = syncStatuses;

    // Sincronización automática con Finity al entrar: trae la aprobación de
    // las cuentas ACH que quedaron en verificación (y reintenta inscripciones
    // fallidas). Solo actualiza estados — NUNCA borra contactos.
    useEffect(() => { syncStatuses(true); }, [currentUser?.id]);

    // Mientras haya algo EN PROCESO (la cuenta en validación con el banco o la
    // consulta de antecedentes sin veredicto), se vuelve a preguntar solo cada
    // 15 s: el estado bancario al proveedor y el AML al servidor. Antes eso
    // pasaba una sola vez al entrar y, si la verificación no "corría" para la
    // cuenta, nunca más: había que recargar la página para ver el cambio.
    // Se detiene solo cuando ya no queda nada pendiente, o a los 10 minutos.
    const hayEnProceso = (c2Activa && bankContacts.some(c => c.status === 'en_proceso'))
        || Object.values(amlBenef).some((k: any) => String(k?.estado ?? '') === 'procesando')
        || bankContacts.some(c => { const d = String(c.docNumber ?? '').replace(/\D/g, ''); return d && !fichaAml(d); });
    useEffect(() => {
        const uid = currentUser?.id;
        if (!uid || !hayEnProceso) return;
        let vivo = true;
        let vueltas = 0;
        const t = setInterval(async () => {
            vueltas += 1;
            if (vueltas > 40) { clearInterval(t); return; }
            if (!vivo) return;
            await leerTusdatos(uid);
            if (!vivo) return;
            // Con Finity, una vez por minuto (no cada 15 s): cada navegador
            // abierto sumaba llamadas a la misma ruta y Finity terminó
            // bloqueando las inscripciones.
            if (vueltas % 4 === 0) await syncRef.current(true);
            if (!vivo) return;
            refreshData?.();
        }, 15000);
        return () => { vivo = false; clearInterval(t); };
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [currentUser?.id, hayEnProceso, leerTusdatos]);

    // ── El AML llega después ─────────────────────────────────────────────
    // La consulta a Kumplo tarda: al entrar, un beneficiario recién inscrito
    // todavía no tiene veredicto. Sin esto la columna se quedaba en
    // "VERIFICANDO" hasta recargar la página a mano, y parecía que el
    // resultado nunca llegaba. Se vuelve a preguntar cada 15 s mientras
    // FALTE algún veredicto, y se para: ni deja la pantalla colgada ni
    // consulta para siempre.
    // OJO con las dependencias: 'amlBenef' es un objeto nuevo en cada render
    // cuando todavía no hay datos, así que ponerlo acá reiniciaba el reloj en
    // cada pintada y el tick de 15 s no llegaba a dispararse nunca. Se depende
    // de la CANTIDAD, que es estable.
    const amlHechos = Object.keys(amlBenef).length;
    // Qué le falta trabajo al servidor: sin ficha, consulta a medias, o el
    // nombre inscrito ya no es el de la ficha (se borró y se volvió a
    // inscribir corregido; la ficha, que vive por documento, seguía con el
    // nombre viejo y el bloqueo viejo). Es una clave estable: el efecto
    // vuelve a correr cuando cambia y se detiene solo cuando queda vacía.
    const amlPendientes = bankContacts.map(c => {
        const doc = String(c.docNumber ?? '').replace(/\D/g, '');
        if (!doc) return '';
        const k = fichaAml(doc);
        const estK = String(k?.estado ?? '');
        if (!k || estK === 'procesando' || estK === 'archivado') return doc;
        // Ficha vieja de TusDatos que no bloquea: el servidor la reverifica
        // con Sarblock (verificar_pendientes). Misma regla que allá.
        if (estK === 'finalizado' && k.proveedor !== 'sarblock' && k.operable !== false && k.categoria !== 'alto'
            && k.nombreCoincide !== false && k.documentoVigente !== false) return `${doc}:td`;
        // Las que no terminaron se reintentan solas en el servidor: el reloj
        // tiene que seguir corriendo mientras existan (hasta que se agoten).
        if ((estK === 'error' || estK === 'expirado' || estK === 'en_espera') && Number(k.intentos ?? 0) < 8) return `${doc}:${estK}`;
        if (String(k.estado ?? '') === 'finalizado' && c.name && k.nombreInscrito
            && claveNombre(k.nombreInscrito) !== claveNombre(c.name)) return `${doc}:nombre`;
        return '';
    }).filter(Boolean).join(',');
    useEffect(() => {
        const uid = currentUser?.id;
        // Se dispara solo si la verificación CORRE para esta cuenta. Con
        // resultados guardados pero la integración apagada, la columna se
        // sigue viendo pero no hay nada que lanzar.
        if (!uid || !amlCorre) return;
        if (!amlPendientes) return;
        let vueltas = 0;
        let vivo = true;
        // Cada vuelta le pide al SERVIDOR que procese un lote de los que
        // faltan y después relee. El navegador no encadena una consulta por
        // beneficiario: con sesenta contactos eso son minutos de llamadas que
        // se cortan apenas la persona cambia de pantalla, y ningún veredicto
        // alcanza a guardarse.
        // Dos cosas por vuelta: LANZAR las consultas que faltan y RECOGER las
        // que ya terminaron. El webhook de TusDatos es el camino principal
        // para recoger; esto es el respaldo, porque un aviso perdido dejaría a
        // alguien «consultando» para siempre.
        const vuelta = async () => {
            if (!vivo) return;
            await callTusdatos({ action: 'verificar_pendientes', userId: uid, limite: 4 });
            if (!vivo) return;
            await callTusdatos({ action: 'recoger_pendientes', userId: uid });
            if (!vivo) return;
            await leerTusdatos(uid);
        };
        vuelta();
        // Cada 15 s los primeros ~6 minutos (lo normal es que termine en uno);
        // después cada minuto durante una hora, para recoger los reintentos.
        // Antes se rendía a los 6 minutos y lo que no había terminado quedaba
        // "consultando" hasta volver a abrir la pantalla.
        const t = setInterval(() => {
            vueltas += 1;
            if (vueltas > 25 + 240) { clearInterval(t); return; }
            if (vueltas > 25 && vueltas % 4 !== 0) return;
            vuelta();
        }, 15000);
        return () => { vivo = false; clearInterval(t); };
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [currentUser?.id, amlCorre, amlHechos, amlPendientes, bankContacts.length, leerTusdatos]);

    // Fichas cerradas con una fuente pendiente («Falta una fuente»): el
    // servidor la completa solo (barrido), pero el reloj de arriba ya no las
    // cuenta y la pantalla seguía diciendo «Falta una fuente» hasta recargar
    // (24 nov, dos beneficiarios ya completos en Sarblock). Aquí solo se
    // RELEE la ficha, cada minuto y por una hora: no lanza ni reintenta nada,
    // no gasta créditos.
    const amlFuentePendiente = bankContacts.map(c => {
        const doc = String(c.docNumber ?? '').replace(/\D/g, '');
        const k = doc ? fichaAml(doc) : null;
        return k && String(k.estado ?? '') === 'finalizado' && faltaFuente(k) ? doc : '';
    }).filter(Boolean).join(',');
    useEffect(() => {
        const uid = currentUser?.id;
        if (!uid || !amlFuentePendiente) return;
        let vueltas = 0;
        const t = setInterval(() => {
            vueltas += 1;
            if (vueltas > 60) { clearInterval(t); return; }
            leerTusdatos(uid);
        }, 60000);
        return () => clearInterval(t);
    }, [currentUser?.id, amlFuentePendiente, leerTusdatos]);

    // El registro con el banco se reintenta SOLO: la sincronización al entrar
    // vuelve a inscribir las cuentas ACH que quedaron sin id. Eso es trabajo
    // nuestro y no se le cuenta al cliente — para él la cuenta está EN
    // VALIDACIÓN hasta que el banco la resuelva, que es lo que el banco mismo
    // dice. Los reintentos y sus errores quedan en la Auditoría, que es donde
    // sirven: quien los tiene que leer es quien puede hacer algo con ellos.

    // ── Confirmación ─────────────────────────────────────────────────────
    // El confirm del navegador es del sistema operativo, no de Lincoin: rompe
    // la pantalla, no dice a QUIÉN se va a borrar y en iOS aparece pegado
    // arriba, encima de otra fila. Para una acción que no se deshace, la
    // ventana tiene que decir el nombre y verse como el resto del producto.
    const [confirmar, setConfirmar] = useState<{ titulo: string; cuerpo: string; onOk: () => void; okLabel?: string; tono?: 'peligro' | 'normal' } | null>(null);
    useEffect(() => {
        if (!confirmar) return;
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setConfirmar(null); };
        window.addEventListener('keydown', esc);
        return () => window.removeEventListener('keydown', esc);
    }, [confirmar]);
    const pedirEliminar = (c: MouvContact) => setConfirmar({
        titulo: `¿Eliminar a ${prettyName(c.name)}?`,
        cuerpo: amlEsEvidencia(c)
            ? 'Se quita de tu lista. El resultado de antecedentes no se borra: queda archivado para cumplimiento. Si lo inscribiste con el tipo de documento equivocado (por ejemplo cédula cuando era NIT), inscríbelo otra vez con el correcto y se hará una consulta nueva.'
            : 'Se quita de tu lista y se des-inscribe la cuenta. Para volver a transferirle tendrás que inscribirla otra vez y esperar la validación del banco.',
        onOk: () => { setDetail(null); removeContact(c.id); },
    });

    const removeContact = async (id: string) => {
        const target = contacts.find(c => c.id === id);
        // Un beneficiario con resultado de cumplimiento (riesgo alto, documento
        // no vigente) SÍ se puede quitar —pasa cuando se inscribió con el tipo
        // de documento equivocado—, pero antes su consulta se ARCHIVA en el
        // servidor: el registro no se pierde y la inscripción nueva arranca
        // limpia. Si no se pudo archivar, no se borra.
        // También un NOMBRE INCORRECTO: se borra para inscribirlo de nuevo con
        // el nombre bueno, y si su ficha no se archiva, la inscripción nueva
        // caía en ella con el nombre viejo y el bloqueo viejo (caso Mexite).
        if (target && (amlEsEvidencia(target) || amlDe(target)?.nombreCoincide === false)) {
            const doc = String(target.docNumber ?? '').replace(/\D/g, '');
            const otroConMismoDoc = contacts.some(x => x.id !== target.id && String(x.docNumber ?? '').replace(/\D/g, '') === doc);
            if (doc && !otroConMismoDoc) {
                const r = await callTusdatos({ action: 'archivar_beneficiario', userId: currentUser!.id, documento: doc, motivo: `eliminado por el cliente (${target.docType ?? 'documento'} ${doc})` });
                if (!r?.ok) { setNotice({ ok: false, text: r?.message ?? 'No se pudo archivar el resultado de antecedentes. Reintenta.' }); return; }
                if (currentUser?.id) leerTusdatos(currentUser.id);
            }
        }
        const isWallet = walletContacts.some(c => c.id === id);
        // 1) Quitar de la lista local del usuario (cada tipo de SU lista).
        void isWallet;
        const removedOk = target ? await quitarContacto(target) : false;
        if (!removedOk) { setNotice({ ok: false, text: 'No se pudo eliminar el contacto. Reintenta.' }); return; }
        // 2) Des-inscribir en Finity (solo cuentas ACH de Colombia con id).
        //    El backend verifica que NINGÚN otro usuario la siga usando antes de
        //    borrarla allá — Finity es una sola cuenta de empresa compartida.
        if (target && target.accountKind !== 'wallet' && target.destKind !== 'breb' && (target.country ?? 'Colombia') === 'Colombia' && (target.finityId ?? target.mouvId)) {
            try {
                const r = await callFinity('delete_external_account', currentUser!.id, {
                    finityId: target.finityId ?? target.mouvId,
                    accountNumber: target.accountNumber,
                });
                if (r?.deletedInFinity || r?.deletedInMouv) setNotice({ ok: true, text: 'Contacto eliminado — también des-inscrito en el banco.' });
                else if (r?.reason === 'still_used') setNotice({ ok: true, text: 'Contacto eliminado de tu lista. La cuenta sigue inscrita porque otro usuario también la tiene.' });
                // Que no diga «eliminado» a secas cuando la cuenta sigue en el
                // banco con los datos viejos: reinscribirla la reusa tal cual.
                else if (r?.message) setNotice({ ok: false, text: `Contacto eliminado de tu lista. ${r.message}` });
                else setNotice({ ok: true, text: 'Contacto eliminado.' });
            } catch { setNotice({ ok: true, text: 'Contacto eliminado de tu lista.' }); }
        } else {
            setNotice({ ok: true, text: 'Contacto eliminado.' });
        }
    };

    const mask = (acc: string) => acc.length > 4 ? `···${acc.slice(-4)}` : acc;

    // ── Cuánto se le ha movido a cada beneficiario ───────────
    // Mes calendario en curso y año calendario en curso. Es la misma pregunta
    // que responde el detalle del beneficiario ("Total enviado"), calculada
    // con el mismo criterio para que las dos pantallas no discrepen: envíos y
    // dispersiones de esta cuenta hacia esa cuenta destino o ese nombre, en
    // estado Completado o Procesando. Procesando cuenta porque la plata ya
    // salió — que el riel tarde en confirmar no la devuelve a la cuenta.
    //
    // Se suma POR MONEDA y se muestra la dominante. Sumar COP con USDT en una
    // sola cifra sería inventar un número, y a un beneficiario de Colombia se
    // le manda COP; a una wallet, USDT. Casi nunca las dos.
    //
    // Revisión del 6 nov, tres arreglos:
    //  · Moneda: los envíos COP se guardan con el saldo del que salieron
    //    (COP_BREB, COP_ACH, COP_C3, COP_C4…). Se agrupaba por esa clave y se
    //    mostraba solo la mayor, así que a quien se le pagaba por Bre-B y por
    //    ACH se le veía solo una parte. Todo COP_* cuenta como COP y se suma.
    //  · Quién: se emparejaba también por NOMBRE, y dos beneficiarios con el
    //    mismo nombre (o la misma persona con dos cuentas) se sumaban la plata
    //    del otro. Ahora solo por la cuenta o la llave destino.
    //  · Cuándo: el mes y el año empiezan en hora de Bogotá (UTC−5), no en la
    //    hora del navegador.
    const llaveDeBenef = (c: MouvContact) => {
        const isWallet = c.accountKind === 'wallet';
        const isBreb = c.destKind === 'breb';
        return String((isWallet ? c.accountNumber : (isBreb ? (c.brebKey ?? c.accountNumber) : c.accountNumber)) ?? '');
    };
    const normCuenta = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/[\s-]/g, '');
    const esDelBenef = (t: any, llave: string) => {
        const k = normCuenta(llave);
        if (!k) return false;
        const destino = t.account ?? t.recipient?.key ?? t.recipient?.accountNumber ?? '';
        return normCuenta(destino) === k;
    };
    const monedaMovido = (cur: unknown) => {
        const m = String(cur ?? 'COP');
        return /^COP(_|$)/.test(m) ? 'COP' : m;
    };
    const movidoPor = useMemo(() => {
        // Inicio del mes y del año en Bogotá, como instantes UTC (00:00 de
        // Bogotá = 05:00 UTC).
        const bog = new Date(Date.now() - 5 * 3600 * 1000);
        const inicioMes = Date.UTC(bog.getUTCFullYear(), bog.getUTCMonth(), 1, 5);
        const inicioAnio = Date.UTC(bog.getUTCFullYear(), 0, 1, 5);
        const cuando = (t: any) => new Date(t.createdAt ?? t.created_at ?? t.date ?? 0).getTime() || 0;
        const mios = (transactions as any[]).filter(t =>
            t.userId === currentUser?.id &&
            (t.type === 'dispersion' || t.type === 'send') &&
            (t.status === 'Completado' || t.status === 'Procesando'));
        const out: Record<string, { mes: number; anio: number; moneda: string; envios: number }> = {};
        for (const c of contacts) {
            const isWallet = c.accountKind === 'wallet';
            const llave = llaveDeBenef(c);
            const porMoneda: Record<string, { mes: number; anio: number; envios: number }> = {};
            for (const t of mios) {
                if (!esDelBenef(t, llave)) continue;
                const ts = cuando(t);
                if (ts < inicioAnio) continue;
                const m = monedaMovido(t.currency);
                const acc = porMoneda[m] ?? (porMoneda[m] = { mes: 0, anio: 0, envios: 0 });
                const monto = Number(t.amount) || 0;
                acc.anio += monto; acc.envios += 1;
                if (ts >= inicioMes) acc.mes += monto;
            }
            const dominante = Object.entries(porMoneda).sort((a, b) => b[1].anio - a[1].anio)[0];
            out[c.id] = dominante
                ? { ...dominante[1], moneda: dominante[0] }
                : { mes: 0, anio: 0, envios: 0, moneda: isWallet ? (c.walletCoin ?? 'USDT') : 'COP' };
        }
        return out;
    }, [contacts, transactions, currentUser?.id]);
    const fmtMovido = (v: number, moneda: string) =>
        `${(moneda === 'COP' ? Math.round(v) : v).toLocaleString('es-CO', { maximumFractionDigits: moneda === 'COP' ? 0 : 2 })} ${moneda}`;
    // La referencia de las barras: el año más grande entre los beneficiarios
    // de la MISMA moneda. Así el largo de la barra compara personas entre sí
    // — quien más recibe tiene la barra más larga — y el mes nunca supera al
    // año. Una barra sin referencia es decoración.
    const topAnioPorMoneda = useMemo(() => {
        const top: Record<string, number> = {};
        for (const mv of Object.values(movidoPor) as { moneda: string; anio: number }[]) top[mv.moneda] = Math.max(top[mv.moneda] ?? 0, mv.anio);
        return top;
    }, [movidoPor]);
    // Los movimientos hacia UN beneficiario, con el mismo criterio que las
    // barras y que el detalle. Una sola función para que las tres pantallas no
    // cuenten distinto la misma plata.
    // Empareja igual que las barras: por cuenta o llave, no por nombre
    // (revisión del 6 nov).
    const movimientosDe = (c: MouvContact) => {
        const llave = llaveDeBenef(c);
        const cuando = (t: any) => new Date(t.createdAt ?? t.created_at ?? t.date ?? 0).getTime() || 0;
        return (transactions as any[])
            .filter(t =>
                t.userId === currentUser?.id &&
                (t.type === 'dispersion' || t.type === 'send') &&
                esDelBenef(t, llave))
            .sort((a, b) => cuando(b) - cuando(a));
    };

    // Panel abierto desde los botones bajo las barras: el extracto contable o
    // el expediente de cumplimiento de ESE beneficiario.
    const [panel, setPanel] = useState<{ c: MouvContact; tipo: 'contabilidad' | 'compliance' } | null>(null);
    // La situación de cumplimiento de un beneficiario, en UNA palabra, para
    // contar y filtrar. Sale de los mismos criterios que la insignia y que el
    // freno de envío.
    const situacionAml = (c: MouvContact): 'bloqueado' | 'esperando' | 'revision' | 'limpio' | 'sin_consulta' => {
        const k = amlDe(c);
        if (!k) return 'sin_consulta';
        if (amlEsperando(c)) return 'esperando';
        if (amlFrena(c)) return 'bloqueado';
        // Un medio que no retiene (retiene: false) no es un envío retenido.
        if (k.aprobadoManual !== true && ((String(k.categoria ?? '') === 'medio' && k.retiene !== false) || k.operable === false)) return 'revision';
        return 'limpio';
    };
    useEffect(() => {
        if (!panel) return;
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPanel(null); };
        window.addEventListener('keydown', esc);
        return () => window.removeEventListener('keydown', esc);
    }, [panel]);

    // Descarga del extracto como CSV. Se arma en el navegador: son los mismos
    // movimientos que ya están en pantalla, no hace falta pedirle nada al
    // servidor. El BOM del principio es para que Excel abra las tildes bien.
    const descargarCsv = (c: MouvContact) => {
        const filas = movimientosDe(c);
        // celdaCsv: un nombre que empieza por "=" no se ejecuta al abrir el CSV.
        const esc = (v: any) => celdaCsv(v);
        const lineas = [
            ['Fecha', 'Beneficiario', 'Cuenta o llave', 'Tipo', 'Monto', 'Moneda', 'Estado', 'Referencia'].map(esc).join(','),
            ...filas.map(t => [
                new Date(t.createdAt ?? t.created_at ?? t.date ?? 0).toISOString(),
                c.name, c.accountKind === 'wallet' ? c.accountNumber : (c.brebKey ?? c.accountNumber),
                t.type === 'dispersion' ? 'Dispersión' : 'Envío',
                Number(t.amount) || 0, t.currency ?? 'COP', t.status ?? '',
                t.providerRef ?? t.reference ?? t.txHash ?? t.id ?? '',
            ].map(esc).join(',')),
        ];
        const blob = new Blob(['﻿' + lineas.join('\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `lincoin-extracto-${String(c.name).replace(/[^\w]+/g, '-').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    };

    // El cupo mensual de cada beneficiario (normativa de cumplimiento). Lo
    // calcula el servidor, el mismo que frena el envío: lo que se ve en la
    // fila es lo que se aplica. Se vuelve a pedir al abrir o cerrar una ficha
    // (ahí se solicita el aumento) y cuando entra un movimiento nuevo.
    const [cupos, setCupos] = useState<{ general: { persona: number; empresa: number } | null; porContacto: Record<string, any> }>({ general: null, porContacto: {} });
    useEffect(() => {
        const uid = currentUser?.id;
        if (!uid || contacts.length === 0) return;
        let vivo = true;
        llamarFuncion('admin-data', { action: 'cupos_estado', userId: uid })
            .then(r => { if (vivo && r?.ok) setCupos({ general: r.general ?? null, porContacto: r.porContacto ?? {} }); })
            .catch(() => { /* sin cupo a la vista; el envío igual lo controla el servidor */ });
        return () => { vivo = false; };
    }, [currentUser?.id, contacts.length, transactions.length, detail?.id]);
    // "Solicitar aumento de cupo" desde el menú de la fila: abre la ficha con
    // el formulario ya desplegado.
    const [cupoPedir, setCupoPedir] = useState<string | null>(null);
    useEffect(() => { if (!detail) setCupoPedir(null); }, [detail]);
    const fmtMillones = (v: number) => {
        const n = Number(v) || 0;
        if (n <= 0) return '$0';
        return `$${(n / 1e6).toLocaleString('es-CO', { maximumFractionDigits: n < 1e7 ? 1 : 0 })} M`;
    };

    // Las barras, debajo del nombre. Es lo primero que se lee después de
    // quién es: cuánto se le movió este mes y en el año, y cuánto cupo
    // mensual lleva usado. El extracto y el expediente se abren desde
    // Contabilidad y Compliance, en el menú.
    const barrasMovido = (c: MouvContact, compacto = false) => {
        const id = c.id;
        const mv = movidoPor[id];
        if (!mv) return null;
        const top = topAnioPorMoneda[mv.moneda] || 0;
        const hay = mv.anio > 0 && top > 0;
        const pct = (v: number) => (hay ? Math.max(v > 0 ? 3 : 0, Math.min(100, (v / top) * 100)) : 0);
        const cu = c.accountKind !== 'wallet' ? cupos.porContacto[String(id)] : null;
        const filaCupo = (() => {
            if (!cu || !(Number(cu.cupo) > 0)) return null;
            const usado = Number(cu.usado) || 0;
            const p = Math.min(100, (usado / Number(cu.cupo)) * 100);
            const color = p >= 100 ? '#F87171' : p >= 80 ? '#FBBF24' : '#4ADE80';
            const enProceso = cu.solicitud?.estado === 'en_proceso';
            const quien = cu.tipo === 'empresa' ? 'empresa' : 'persona';
            return (
                <>
                    <div className="flex items-center" style={{ gap: 7, marginTop: 3 }}
                        title={`Cupo mensual de ${quien}${cu.origen === 'aprobado' ? ' aprobado por cumplimiento' : ''}: llevas $${Math.round(usado).toLocaleString('es-CO')} de $${Math.round(Number(cu.cupo)).toLocaleString('es-CO')}. Te quedan $${Math.round(Number(cu.disponible) || 0).toLocaleString('es-CO')}.`}>
                        <span style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.7px', color: '#878E88', width: 32, flexShrink: 0 }}>CUPO</span>
                        <div style={{ flex: 1, height: 4, borderRadius: 999, background: 'rgba(255,255,255,0.08)', overflow: 'hidden', minWidth: 40, maxWidth: compacto ? 90 : 120 }}>
                            <div style={{ width: `${usado > 0 ? Math.max(3, p) : 0}%`, height: '100%', borderRadius: 999, background: color }} />
                        </div>
                        <span style={{ fontSize: 11, fontWeight: 600, color: p >= 100 ? '#F87171' : '#F4F4F2', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                            {fmtMillones(usado)} <span style={{ color: '#878E88', fontWeight: 500 }}>de {fmtMillones(Number(cu.cupo))}</span>
                        </span>
                    </div>
                    {enProceso && (
                        <span style={{ display: 'inline-block', marginTop: 5, marginLeft: 39, fontSize: 9, fontWeight: 700, letterSpacing: '0.6px', color: '#FBBF24', border: '1px solid rgba(251,191,36,0.35)', borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>AUMENTO EN PROCESO</span>
                    )}
                </>
            );
        })();
        const fila = (rot: string, v: number, fuerte: boolean) => (
            <div className="flex items-center" style={{ gap: 7, marginTop: 3 }}>
                <span style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.7px', color: '#878E88', width: 32, flexShrink: 0 }}>{rot}</span>
                <div style={{ flex: 1, height: 4, borderRadius: 999, background: 'rgba(255,255,255,0.08)', overflow: 'hidden', minWidth: 40, maxWidth: compacto ? 90 : 120 }}>
                    <div style={{ width: `${pct(v)}%`, height: '100%', borderRadius: 999, background: fuerte ? '#4ADE80' : 'rgba(74,222,128,0.55)' }} />
                </div>
                <span style={{ fontSize: 11, fontWeight: fuerte ? 700 : 500, color: hay ? (fuerte ? '#F4F4F2' : '#878E88') : 'rgba(244,244,242,0.35)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {fmtMovido(v, mv.moneda)}
                </span>
            </div>
        );
        // Sin botones debajo: Contabilidad y Compliance viven en el menú. Acá
        // solo van las barras.
        return (
            <div style={{ marginTop: 4 }}>
                <div title={hay ? `${mv.envios} envío${mv.envios === 1 ? '' : 's'} este año` : 'Sin envíos este año'}>
                    {fila('MES', mv.mes, true)}
                    {fila('AÑO', mv.anio, false)}
                </div>
                {filaCupo}
            </div>
        );
    };

    // ── Buscador + filtros ───────────────────────────────────
    // Países: los que el usuario ya tiene inscritos, primero; luego el resto
    // de países soportados por la app (para poder filtrar aunque no tenga
    // contactos en todos todavía).
    const presentCountries = Array.from(new Set(contacts.map(c => c.country || 'Colombia')));
    const countryOptions = Array.from(new Set([...presentCountries, ...CONTACT_COUNTRIES.map(c => c.name)]));
    const q = search.trim().toLowerCase();
    const filteredContacts = contacts.filter(c => {
        const isWallet = c.accountKind === 'wallet';
        if (fType === 'wallet' && !isWallet) return false;
        if (fType === 'bank' && isWallet) return false;
        if (fStatus !== 'all' && contactStatus(c) !== fStatus) return false;
        if (fCountry !== 'all' && (c.country || 'Colombia') !== fCountry) return false;
        if (q) {
            const hay = [c.name, c.bank, c.accountNumber, c.docNumber, c.country, c.walletCoin, c.walletNetwork]
                .filter(Boolean).join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });
    const activeFilters = (fCountry !== 'all' ? 1 : 0) + (fType !== 'all' ? 1 : 0) + (fStatus !== 'all' ? 1 : 0);
    const clearFilters = () => { setFCountry('all'); setFType('all'); setFStatus('all'); };

    // ── Diseño "Beneficiarios": helpers de fila ─────────────────────────
    // Banderas en CSS puro (círculo, sin imágenes) — patrón del handoff.
    const FLAG_BG: Record<string, string> = {
        Colombia:  'linear-gradient(180deg,#FCD116 0%,#FCD116 50%,#003893 50%,#003893 75%,#CE1126 75%,#CE1126 100%)',
        'Brasil':  'radial-gradient(circle at 50% 50%, #002776 0 24%, #FFDF00 25% 46%, #009C3B 47%)',
        'México':  'linear-gradient(90deg,#006847 0 33%,#FFFFFF 33% 66%,#CE1126 66%)',
        'Perú':    'linear-gradient(90deg,#D91023 0 33%,#FFFFFF 33% 66%,#D91023 66%)',
        'Chile':   'linear-gradient(90deg, #0039A6 0 40%, rgba(0,0,0,0) 40%) 0 0/100% 50% no-repeat, linear-gradient(180deg,#FFFFFF 0 50%,#D52B1E 50%)',
        'Venezuela':'linear-gradient(180deg,#FFCC00 0 33%,#00247D 33% 66%,#CF142B 66%)',
        'Ecuador': 'linear-gradient(180deg,#FFD100 0 50%,#0072CE 50% 75%,#EF3340 75%)',
        'Argentina':'linear-gradient(180deg,#74ACDF 0 33%,#FFFFFF 33% 66%,#74ACDF 66%)',
        // Trece franjas y el cantón azul arriba a la izquierda. Sin estrellas:
        // a 15 px no se distinguen y solo ensucian el círculo.
        'Estados Unidos': 'linear-gradient(#3C3B6E 0 0) 0 0/50% 54% no-repeat, repeating-linear-gradient(180deg,#B22234 0 15.38%,#FFFFFF 15.38% 30.76%)',
    };
    // Riel y moneda por país (paso 1 del modal) — config, no hardcode en UI.
    const COUNTRY_RAILS: Record<string, string> = {
        Colombia: 'Bre-B · ACH · COP', Chile: 'Transferencia · CLP', 'Perú': 'Transferencia · PEN',
        'México': 'Transferencia · MXN', Brasil: 'Transferencia · BRL', Venezuela: 'Transferencia · VES',
        'Estados Unidos': 'Wallet USDT · TRC-20',
    };
    // Tokens de inputs del modal (diseño: 46px, fondo translúcido, sin blanco)
    const INP: React.CSSProperties = {
        width: '100%', height: 46, marginTop: 6, padding: '0 14px',
        background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)',
        borderRadius: 10, color: '#F4F4F2', fontSize: 14, outline: 'none', fontFamily: 'inherit',
    };
    const LBL: React.CSSProperties = { fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: '#878E88', textTransform: 'uppercase' as const, display: 'block' };
    const ShieldCheckIcon = () => (
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="#878E88" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: 1 }}>
            <path d="M10 2.5l6 2.2v4.5c0 3.6-2.4 6.4-6 8.3-3.6-1.9-6-4.7-6-8.3V4.7l6-2.2z" />
            <path d="M7.5 10l1.8 1.8 3.2-3.6" />
        </svg>
    );
    const initialsOf = (name: string) => {
        const parts = String(name || '').trim().split(/\s+/);
        return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase() || '·';
    };
    // Capitalización normal aunque el nombre venga en MAYÚSCULAS sostenidas.
    const prettyName = (name: string) => {
        const n = String(name || '').trim();
        if (n && n === n.toUpperCase() && n.length > 3) {
            return n.toLowerCase().replace(/(^|\s|\.)\p{L}/gu, ch => ch.toUpperCase());
        }
        return n;
    };
    const last4 = (v?: string) => { const d = String(v ?? '').replace(/\s/g, ''); return d.length > 4 ? d.slice(-4) : d; };
    const rowMeta = (c: MouvContact) => {
        const isWallet = c.accountKind === 'wallet';
        const country = isWallet ? null : (c.country || 'Colombia');
        const railLine = isWallet
            ? `${c.walletCoin ?? 'USDT'} · ${c.walletNetwork ?? 'TRC-20'}`
            : c.destKind === 'breb' ? `Bre-B · ${brebKeyLabel(c.brebKeyType)}`
            : country === 'Colombia' ? 'ACH · Cuenta bancaria'
            : 'Transferencia local';
        const bankName = isWallet ? 'Wallet' : (c.destKind === 'breb' ? (c.bank?.startsWith('Bre-B') ? '—' : c.bank) : (c.bank || '—'));
        const maskLine = isWallet
            ? `${mask(c.accountNumber)} · USDT`
            : c.destKind === 'breb'
                ? `Llave ···${last4(c.brebKey ?? c.accountNumber)} · COP`
                : `${c.accountType === 'savings' ? 'Ahorros' : 'Corriente'} ···${last4(c.accountNumber)} · ${country === 'Colombia' ? 'COP' : 'Local'}`;
        const created = c.createdAt ? new Date(c.createdAt).toLocaleDateString('es-CO', { day: '2-digit', month: 'short' }) : '';
        const meta = `${isWallet ? 'Wallet' : c.kind === 'empresa' ? 'Empresa' : 'Persona'}${created ? ` · Inscrito el ${created}` : ''}`;
        return { isWallet, country, railLine, bankName, maskLine, meta };
    };
    // Chips por país derivados de los datos (+ Wallets si hay + En validación al final)
    const chipCountries = Array.from(new Set(contacts.filter(c => c.accountKind !== 'wallet').map(c => c.country || 'Colombia')));
    const walletCount = contacts.filter(c => c.accountKind === 'wallet').length;
    const pendingCount = contacts.filter(c => contactStatus(c) === 'en_proceso').length;

    return (
        <div className="space-y-6 animate-in fade-in duration-500 pt-6">
            {onBack && (
                <button onClick={onBack} style={{ color: '#121413' }} className="flex items-center gap-2 font-bold text-sm hover:underline">
                    ← Volver al inicio
                </button>
            )}
            <div className="flex items-start justify-between flex-wrap gap-3">
                <div>
                    <h1 style={{ fontSize: 25, fontWeight: 800, letterSpacing: '-0.8px', color: '#F4F4F2' }}>
                        {vista === 'contabilidad' ? 'Contabilidad' : vista === 'compliance' ? 'Compliance' : 'Beneficiarios'}
                    </h1>
                    <p style={{ fontSize: 14, color: '#878E88', maxWidth: 560, marginTop: 4, lineHeight: 1.5 }}>
                        {vista === 'contabilidad'
                            ? 'Cuánto entró, cuánto salió y cada movimiento con su comprobante. Por moneda y por periodo. Se descarga en CSV.'
                            : vista === 'compliance'
                                ? 'Quién puede recibir plata y quién no, y por qué. El mismo criterio que frena los envíos.'
                                : 'Cuentas inscritas y validadas. Las transferencias locales solo salen hacia beneficiarios aprobados.'}
                    </p>
                </div>
                {vista === 'beneficiarios' && (
                    <button
                        onClick={() => { setFormOpen(true); setFormStep('country'); setForm({ ...emptyForm }); setNotice(null); }}
                        className="lincoin-btn-white flex items-center gap-2 transition-colors"
                        style={{ fontWeight: 700, fontSize: 13.5, padding: '11px 20px', borderRadius: 9, border: 'none' }}
                    >
                        <Plus size={15} strokeWidth={2.5} /> Inscribir beneficiario
                    </button>
                )}
            </div>

            {/* Por qué no se ve la columna AML. SOLO para el administrador: al
                cliente no le sirve saberlo, pero sin esto la columna
                simplemente no aparecía y no había manera de distinguir
                «apagada» de «rota». */}
            {(currentUser as any)?.role === 'admin' && amlMotivo && (
                <div style={{
                    display: 'flex', alignItems: 'flex-start', gap: 9, marginTop: 14,
                    background: '#0C0E0D', border: '1px solid rgba(251,191,36,0.26)', borderRadius: 12, padding: '12px 15px',
                }}>
                    <AlertTriangle size={15} color="#FBBF24" style={{ flexShrink: 0, marginTop: 1 }} />
                    <p style={{ fontSize: 12.5, color: '#878E88', margin: 0, lineHeight: 1.55 }}>
                        <b style={{ color: '#FBBF24' }}>No se está consultando el AML.</b> {amlMotivo}
                    </p>
                </div>
            )}

            {/* Un error del formulario se muestra DENTRO del formulario. Acá,
                en la página, quedaba tapado por la ventana y parecía que no
                pasaba nada al guardar. */}
            {notice && !(formOpen && !notice.ok) && (
                <div className={`rounded-xl border p-3 text-sm font-medium ${notice.ok ? 'bg-green-50 border-green-200 text-green-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
                    {notice.text}
                </div>
            )}

            {/* El JSON técnico de la lista de cuentas del proveedor ya NO se
                muestra al cliente (exponía cuentas de otros clientes) — vive
                en Admin → Contabilidad OTC → "Cuentas inscritas en el
                proveedor (debug)". */}

            {/* Modal "Inscribir beneficiario" — 2 pasos (handoff inscribir_beneficiario) */}
            {formOpen && (
                <div className="fixed inset-0 z-50 p-4" style={{ background: 'rgba(4,5,4,0.72)', display: 'grid', placeItems: 'center' }} onClick={() => !saving && setFormOpen(false)}>
                <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" className="w-full animate-in zoom-in-95 duration-300"
                    style={{ maxWidth: 520, background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 18, overflow: 'hidden', maxHeight: '92vh', display: 'flex', flexDirection: 'column', fontFamily: "'Archivo', system-ui, sans-serif" }}>
                    {/* Cabecera */}
                    <div style={{ padding: '18px 22px 14px' }}>
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <h3 style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.3px', color: '#F4F4F2' }}>Inscribir beneficiario</h3>
                                {formStep === 'country' ? (
                                    <p style={{ fontSize: 12.5, color: '#878E88', marginTop: 3 }}>¿En qué país está la cuenta de destino?</p>
                                ) : (
                                    <div className="flex items-center gap-1.5" style={{ marginTop: 4 }}>
                                        <span style={{ width: 15, height: 15, borderRadius: '50%', display: 'inline-block', background: FLAG_BG[form.country] ?? '#2E3330', flexShrink: 0 }} />
                                        <span style={{ fontSize: 12.5, color: '#878E88' }}>{form.country}</span>
                                        <button onClick={() => setFormStep('country')} style={{ fontSize: 12.5, color: '#F4F4F2', textDecoration: 'underline', marginLeft: 4 }}>cambiar país</button>
                                    </div>
                                )}
                            </div>
                            <button onClick={() => setFormOpen(false)} style={{ width: 30, height: 30, borderRadius: 8, border: '1px solid rgba(255,255,255,0.1)', background: 'transparent', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                                <X size={13} style={{ color: '#878E88' }} strokeWidth={1.7} />
                            </button>
                        </div>
                        {/* Barra de progreso 2 segmentos */}
                        <div className="flex" style={{ gap: 5, marginTop: 14 }}>
                            <div style={{ flex: 1, height: 3, borderRadius: 2, background: '#4ADE80' }} />
                            <div style={{ flex: 1, height: 3, borderRadius: 2, background: formStep === 'country' ? 'rgba(255,255,255,0.1)' : '#4ADE80' }} />
                        </div>
                    </div>

                    {/* Cuerpo scrolleable */}
                    <div style={{ padding: '6px 22px 20px', overflowY: 'auto' }} className="space-y-4">
                    {formStep !== 'data' && avisoModal}

                    {/* PASO WALLET — datos de la wallet USDT (Estados Unidos) */}
                    {formStep === 'wallet' && (<>
                        <div>
                            <label style={LBL}>Nombre / alias del destinatario</label>
                            <input value={form.name} onChange={e => setForm(fm => ({ ...fm, name: e.target.value }))} placeholder="Ej: Proveedor XYZ" style={INP} />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label style={LBL}>Moneda</label>
                                <select value={form.walletCoin} onChange={e => setForm(fm => ({ ...fm, walletCoin: e.target.value as 'USDT' | 'USDC' }))} style={INP}>
                                    <option value="USDT">USDT (Tether)</option>
                                    <option value="USDC">USDC</option>
                                </select>
                            </div>
                            <div>
                                <label style={LBL}>Red</label>
                                <select value={form.walletNetwork} onChange={e => setForm(fm => ({ ...fm, walletNetwork: e.target.value as 'TRC-20' | 'BEP-20' }))} style={INP}>
                                    <option value="TRC-20">TRON (TRC-20)</option>
                                    <option value="BEP-20">BNB Chain (BEP-20)</option>
                                </select>
                            </div>
                        </div>
                        <div>
                            <label style={LBL}>Dirección de la wallet</label>
                            <input value={form.accountNumber} onChange={e => setForm(fm => ({ ...fm, accountNumber: e.target.value.trim() }))}
                                placeholder={form.walletNetwork === 'TRC-20' ? 'T…' : '0x…'}
                                style={{ ...INP, fontFamily: 'ui-monospace, monospace' }} />
                        </div>
                        <div className="flex items-start" style={{ gap: 11, border: '1px solid rgba(255,255,255,0.1)', borderLeft: '2px solid #4ADE80', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '12px 15px' }}>
                            <ShieldCheckIcon />
                            <span style={{ fontSize: 12, color: '#878E88', lineHeight: 1.5 }}>Verifica la dirección y la red: un envío a una dirección equivocada <span style={{ color: '#F4F4F2', fontWeight: 700 }}>no se puede recuperar</span>.</span>
                        </div>
                    </>)}

                    {/* PASO 1 — País de la cuenta: tarjetas-radio 2 columnas */}
                    {formStep === 'country' && (<>
                        <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: 8 }}>
                            {AVAILABLE_COUNTRIES.map(c => {
                                const sel = form.country === c.name;
                                const railLabel = COUNTRY_RAILS[c.name] ?? 'Transferencia local';
                                return (
                                    <button
                                        key={c.code}
                                        type="button"
                                        onClick={() => setForm(fm => ({ ...fm, country: c.name, bank: '', docType: c.name === 'Colombia' ? (fm.kind === 'empresa' ? 'NIT' : 'CC') : fm.docType }))}
                                        className="flex items-center gap-3 text-left transition-colors"
                                        style={{
                                            padding: '12px 14px', borderRadius: 12,
                                            border: sel ? '1px solid rgba(74,222,128,0.35)' : '1px solid rgba(255,255,255,0.1)',
                                            background: sel ? 'rgba(74,222,128,0.06)' : 'rgba(255,255,255,0.025)',
                                        }}
                                    >
                                        <span style={{ width: 30, height: 30, borderRadius: '50%', flexShrink: 0, display: 'block', background: FLAG_BG[c.name] ?? '#2E3330' }} />
                                        <span className="flex-1 min-w-0">
                                            <span style={{ display: 'block', fontSize: 13.5, fontWeight: 700, color: '#F4F4F2' }}>{c.name}</span>
                                            <span style={{ display: 'block', fontSize: 11, color: '#878E88', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{railLabel}</span>
                                        </span>
                                        <span style={{ width: 17, height: 17, borderRadius: '50%', flexShrink: 0, border: sel ? '5px solid #4ADE80' : '1.5px solid rgba(255,255,255,0.25)', background: sel ? '#0C0E0D' : 'transparent' }} />
                                    </button>
                                );
                            })}
                        </div>
                        <div className="flex items-center" style={{ gap: 8 }}>
                            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#4ADE80', flexShrink: 0 }} />
                            <span style={{ fontSize: 12, color: '#878E88' }}>Cada país usa su riel local. La cuenta se valida antes del primer envío.</span>
                        </div>
                    </>)}

                    {formStep === 'data' && (<>
                    {/* Segmentado Persona / Empresa */}
                    <div className="flex" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 10, padding: 3 }}>
                        {(['persona', 'empresa'] as const).map(k => (
                            <button
                                key={k}
                                onClick={() => setForm(fm => ({ ...fm, kind: k, docType: k === 'empresa' ? 'NIT' : 'CC' }))}
                                style={{
                                    flex: 1, padding: '9px 0', borderRadius: 8, fontSize: 13,
                                    fontWeight: form.kind === k ? 700 : 500,
                                    background: form.kind === k ? 'rgba(255,255,255,0.09)' : 'transparent',
                                    color: form.kind === k ? '#F4F4F2' : '#878E88',
                                }}
                            >
                                {k === 'persona' ? 'Persona' : 'Empresa'}
                            </button>
                        ))}
                    </div>
                    {avisoModal}
                    {/* Riel de envío (solo Colombia): Bre-B o ACH */}
                    {form.country === 'Colombia' && (<div>
                        <label style={LBL}>Riel de envío</label>
                        <div className="grid grid-cols-2" style={{ gap: 8, marginTop: 6 }}>
                            {([{ v: 'breb', l: 'Bre-B', pill: 'SEGUNDOS', s: 'Por llave · 24/7' }, { v: 'ach', l: 'ACH', pill: null, s: 'Cuenta bancaria · L–V' }] as const).map(t => {
                                const sel = form.destKind === t.v;
                                return (
                                    <button key={t.v} type="button" onClick={() => setForm(fm => ({ ...fm, destKind: t.v }))}
                                        className="text-left transition-colors"
                                        style={{
                                            padding: '11px 13px', borderRadius: 11,
                                            border: sel ? '1px solid rgba(74,222,128,0.35)' : '1px solid rgba(255,255,255,0.1)',
                                            background: sel ? 'rgba(74,222,128,0.06)' : 'rgba(255,255,255,0.025)',
                                        }}>
                                        <div className="flex items-center gap-2">
                                            <p style={{ fontSize: 13.5, fontWeight: 700, color: '#F4F4F2' }}>{t.l}</p>
                                            {t.pill && <span style={{ border: '1px solid rgba(74,222,128,0.3)', color: '#4ADE80', fontSize: 8.5, fontWeight: 700, letterSpacing: '0.6px', padding: '2px 6px', borderRadius: 999 }}>{t.pill}</span>}
                                        </div>
                                        <p style={{ fontSize: 11, color: '#878E88', marginTop: 2 }}>{t.s}</p>
                                    </button>
                                );
                            })}
                        </div>
                    </div>)}

                    {/* ── Rama BRE-B: chips de tipo de llave + llave + identidad ── */}
                    {form.country === 'Colombia' && form.destKind === 'breb' ? (
                        <>
                            <div>
                                <label style={LBL}>Tipo de llave Bre-B</label>
                                <div className="flex flex-wrap" style={{ gap: 6, marginTop: 6 }}>
                                    {BREB_KEY_TYPES.map(k => {
                                        const sel = form.brebKeyType === k.v;
                                        return (
                                            <button key={k.v} type="button" onClick={() => setForm(fm => ({ ...fm, brebKeyType: k.v as any }))}
                                                style={{
                                                    borderRadius: 999, padding: '7px 14px', fontSize: 12, fontWeight: sel ? 700 : 500,
                                                    border: sel ? '1px solid rgba(74,222,128,0.35)' : '1px solid rgba(255,255,255,0.1)',
                                                    background: sel ? 'rgba(74,222,128,0.06)' : 'rgba(255,255,255,0.025)',
                                                    color: sel ? '#F4F4F2' : '#878E88',
                                                }}>
                                                {k.l}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                            <div>
                                <label style={LBL}>Llave Bre-B ({brebKeyLabel(form.brebKeyType)})</label>
                                <input value={form.brebKey}
                                    onChange={e => { setForm(fm => ({ ...fm, brebKey: e.target.value })); if (brebLookup) setBrebLookup(null); }}
                                    onBlur={resolveBrebKey}
                                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); resolveBrebKey(); } }}
                                    placeholder={form.brebKeyType === 'celular' ? '+57 300 1234567' : form.brebKeyType === 'correo' ? 'correo@empresa.com' : form.brebKeyType === 'cedula' ? 'Número de cédula' : '@LLAVE123'}
                                    style={INP} />
                                {brebLookup && (
                                    <p style={{ fontSize: 11.5, marginTop: 6, fontWeight: 600, color: brebLookup.loading ? '#878E88' : brebLookup.found ? '#4ADE80' : brebLookup.found === false ? '#F87171' : '#878E88' }}>
                                        {brebLookup.loading ? '🔎 Consultando la llave…' : (brebLookup.msg ?? '')}
                                    </p>
                                )}
                            </div>
                            <div>
                                <label style={LBL}>{form.kind === 'empresa' ? 'Razón social' : 'Nombre completo'}</label>
                                <input value={form.name} onChange={e => setForm(fm => ({ ...fm, name: e.target.value }))}
                                    placeholder={brebLookup?.loading ? 'Consultando…' : 'Se autollenará con la llave'} style={INP} />
                            </div>
                            <div>
                                <label style={LBL}>Banco</label>
                                <input value={form.bank} onChange={e => setForm(fm => ({ ...fm, bank: e.target.value }))}
                                    placeholder={brebLookup?.loading ? 'Consultando…' : 'Se autollena con la llave (o escríbelo)'} style={INP} />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label style={LBL}>Tipo de documento</label>
                                    <select value={form.docType} onChange={e => { const t = e.target.value; setForm(fm => ({ ...fm, docType: t, docNumber: t === 'NIT' ? completarNit(fm.docNumber) : fm.docNumber })); }} style={INP}>
                                        {DOC_TYPES.map(d => <option key={d.v} value={d.v}>{d.l}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label style={LBL}>Número de documento</label>
                                    <input value={form.docNumber} onChange={e => setForm(fm => ({ ...fm, docNumber: limpiarDoc(e.target.value, fm.docType) }))} inputMode="numeric" style={INP}
                                        placeholder={form.docType === 'NIT' ? '10 dígitos, con el de verificación' : undefined} />
                                </div>
                            </div>
                            {/* El banco da el número del documento, no siempre el
                                tipo. Un extranjero inscrito como cédula se busca en
                                la Registraduría como colombiano y puede salir a
                                nombre de otra persona (caso Omar Castellano). */}
                            {brebLookup?.found && brebLookup.sinTipo && form.docType === 'CC' && (
                                <p style={{ fontSize: 11, color: '#FBBF24', lineHeight: 1.5, marginTop: -4 }}>
                                    El banco no indica el tipo de documento. Si el titular es extranjero, elige cédula de extranjería o PPT.
                                </p>
                            )}
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label style={LBL}>Ciudad (opcional)</label>
                                    <CiudadSelect value={form.cityCode} onChange={c => setForm(fm => ({ ...fm, cityCode: c }))} style={INP} />
                                </div>
                                <div>
                                    <label style={LBL}>Dirección (opcional)</label>
                                    <input value={form.address} onChange={e => setForm(fm => ({ ...fm, address: e.target.value }))} placeholder="Calle 10 # 20-30" style={INP} />
                                </div>
                            </div>
                            <p style={{ fontSize: 11, color: '#878E88', lineHeight: 1.5, marginTop: -4 }}>Van al tercero del documento soporte (facturación electrónica). Si no eliges ciudad, se toma la del lugar de expedición de la cédula (Registraduría).</p>
                        </>
                    ) : (
                    /* ── Rama ACH / otros países: cuenta bancaria ── */
                    <>
                        <div>
                            <label style={LBL}>{form.kind === 'empresa' ? 'Razón social' : 'Nombre completo'}</label>
                            <input value={form.name} onChange={e => setForm(fm => ({ ...fm, name: e.target.value }))} style={INP} />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label style={LBL}>Tipo de documento</label>
                                <select value={form.docType} onChange={e => { const t = e.target.value; setForm(fm => ({ ...fm, docType: t, docNumber: t === 'NIT' ? completarNit(fm.docNumber) : fm.docNumber })); }} style={INP}>
                                    {DOC_TYPES.map(d => <option key={d.v} value={d.v}>{d.l}</option>)}
                                </select>
                            </div>
                            <div>
                                <label style={LBL}>Número de documento</label>
                                <input value={form.docNumber} onChange={e => setForm(fm => ({ ...fm, docNumber: limpiarDoc(e.target.value, fm.docType) }))} inputMode="numeric" style={INP}
                                    placeholder={form.docType === 'NIT' ? '10 dígitos, con el de verificación' : undefined} />
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label style={LBL}>Banco destino</label>
                                {form.country === 'Colombia' ? (
                                    <select value={form.bank} onChange={e => setForm(fm => ({ ...fm, bank: e.target.value }))} style={INP}>
                                        <option value="">Selecciona…</option>
                                        {BANKS_CO.map(b => <option key={b} value={b}>{b}</option>)}
                                    </select>
                                ) : (
                                    <input value={form.bank} onChange={e => setForm(fm => ({ ...fm, bank: e.target.value }))} placeholder="Nombre del banco" style={INP} />
                                )}
                            </div>
                            <div>
                                <label style={LBL}>Tipo de cuenta</label>
                                <select value={form.accountType} onChange={e => setForm(fm => ({ ...fm, accountType: e.target.value as 'savings' | 'checking' }))} style={INP}>
                                    <option value="savings">Ahorros</option>
                                    <option value="checking">Corriente</option>
                                </select>
                            </div>
                        </div>
                        <div>
                            <label style={LBL}>Número de cuenta</label>
                            <input value={form.accountNumber} onChange={e => setForm(fm => ({ ...fm, accountNumber: fm.country === 'Colombia' ? e.target.value.replace(/\D/g, '').slice(0, 20) : e.target.value.replace(/[^\d-]/g, '') }))} inputMode="numeric" autoComplete="off" style={INP} />
                        </div>
                        {form.country === 'Colombia' && (
                            <>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label style={LBL}>Ciudad (opcional)</label>
                                        <CiudadSelect value={form.cityCode} onChange={c => setForm(fm => ({ ...fm, cityCode: c }))} style={INP} />
                                    </div>
                                    <div>
                                        <label style={LBL}>Dirección (opcional)</label>
                                        <input value={form.address} onChange={e => setForm(fm => ({ ...fm, address: e.target.value }))} placeholder="Calle 10 # 20-30" style={INP} />
                                    </div>
                                </div>
                                <p style={{ fontSize: 11, color: '#878E88', lineHeight: 1.5, marginTop: -4 }}>Van al tercero del documento soporte (facturación electrónica). Si no eliges ciudad, se toma la del lugar de expedición de la cédula (Registraduría).</p>
                            </>
                        )}
                    </>
                    )}

                    {/* Nota de validación con filo verde */}
                    <div className="flex items-start" style={{ gap: 11, border: '1px solid rgba(255,255,255,0.1)', borderLeft: '2px solid #4ADE80', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '12px 15px' }}>
                        <ShieldCheckIcon />
                        <span style={{ fontSize: 12, color: '#878E88', lineHeight: 1.5 }}>Validamos que la cuenta exista y que el titular coincida con el documento. <span style={{ color: '#F4F4F2', fontWeight: 700 }}>Suele tardar minutos.</span></span>
                    </div>
                    </>)}
                    </div>

                    {/* Botonera */}
                    <div className="flex" style={{ gap: 9, padding: '14px 22px 20px', borderTop: '1px solid rgba(255,255,255,0.07)' }}>
                        <button
                            onClick={() => formStep === 'country' ? setFormOpen(false) : setFormStep('country')}
                            disabled={saving}
                            style={{ flex: 1, background: 'rgba(255,255,255,0.055)', border: '1px solid rgba(255,255,255,0.11)', color: '#F4F4F2', fontWeight: 600, fontSize: 14, padding: '13px 0', borderRadius: 10 }}
                            className="hover:bg-white/[0.09] transition-colors"
                        >
                            {formStep === 'country' ? 'Cancelar' : 'Atrás'}
                        </button>
                        {formStep === 'country' ? (
                            <button
                                onClick={() => {
                                    if (!form.country) return;
                                    if (form.country === 'Estados Unidos') { setForm(fm => ({ ...fm, accountKind: 'wallet', bank: '' })); setFormStep('wallet'); }
                                    else { setForm(fm => ({ ...fm, accountKind: 'bank' })); setFormStep('data'); }
                                }}
                                disabled={!form.country}
                                className="lincoin-btn-white transition-colors"
                                style={{ flex: 1.5, fontWeight: 700, fontSize: 14, padding: '13px 0', borderRadius: 10, border: 'none', opacity: form.country ? 1 : 0.45, cursor: form.country ? 'pointer' : 'not-allowed' }}
                            >
                                Continuar
                            </button>
                        ) : (
                            <button
                                onClick={() => { void saveContact(); }}
                                disabled={saving}
                                className="lincoin-btn-white transition-colors"
                                style={{ flex: 1.5, fontWeight: 700, fontSize: 14, padding: '13px 0', borderRadius: 10, border: 'none', opacity: saving ? 0.45 : 1 }}
                            >
                                {saving ? 'Inscribiendo…' : 'Inscribir beneficiario'}
                            </button>
                        )}
                    </div>
                </div>
                </div>
            )}

            {vista === 'beneficiarios' && (<>
            {/* Buscador + chips de filtro por país (diseño Beneficiarios) */}
            <div className="space-y-3">
                <div className="relative" style={{ maxWidth: 440 }}>
                    <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: '#878E88' }} />
                    <input
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        placeholder="Buscar por nombre, banco, cuenta o documento"
                        style={{ width: '100%', height: 42, paddingLeft: 38, paddingRight: 12, background: 'rgba(255,255,255,0.045)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 9, color: '#F4F4F2', fontSize: 13.5, outline: 'none' }}
                    />
                </div>
                <div className="flex flex-wrap gap-2 overflow-x-auto">
                    {([
                        { key: 'all', label: `Todos · ${contacts.length}`, active: fCountry === 'all' && fType === 'all' && fStatus === 'all', onClick: clearFilters },
                        ...chipCountries.map(co => ({
                            key: co,
                            label: `${co} · ${contacts.filter(c => c.accountKind !== 'wallet' && (c.country || 'Colombia') === co).length}`,
                            active: fCountry === co && fType !== 'wallet',
                            onClick: () => { setFStatus('all'); setFType('bank'); setFCountry(co); },
                        })),
                        ...(walletCount > 0 ? [{ key: '__wallets', label: `Wallets · ${walletCount}`, active: fType === 'wallet', onClick: () => { setFStatus('all'); setFCountry('all'); setFType('wallet'); } }] : []),
                        { key: '__pending', label: `En validación · ${pendingCount}`, active: fStatus === 'en_proceso', onClick: () => { setFCountry('all'); setFType('all'); setFStatus(fStatus === 'en_proceso' ? 'all' : 'en_proceso'); } },
                    ]).map(chip => (
                        <button key={chip.key} type="button" onClick={chip.onClick}
                            style={{
                                borderRadius: 999, padding: '8px 16px', fontSize: 12.5, whiteSpace: 'nowrap',
                                fontWeight: chip.active ? 700 : 500,
                                border: chip.active ? '1px solid rgba(74,222,128,0.35)' : '1px solid rgba(255,255,255,0.1)',
                                background: chip.active ? 'rgba(74,222,128,0.07)' : 'rgba(255,255,255,0.03)',
                                color: chip.active ? '#F4F4F2' : '#878E88',
                            }}>
                            {chip.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Cupo mensual por beneficiario: la regla, a la vista antes de
                la lista, y cómo pedir más. */}
            {cupos.general && contacts.some(c => c.accountKind !== 'wallet') && (() => {
                // Por beneficiario, no por ficha: la llave Bre-B y la cuenta ACH
                // de la misma persona comparten cupo y contaban dos veces.
                const porClave = new Map<string, any>();
                for (const c of contacts) {
                    if (c.accountKind === 'wallet') continue;
                    const x = cupos.porContacto[String(c.id)];
                    if (x) porClave.set(String(x.clave || c.id), x);
                }
                const filas = [...porClave.values()];
                const enProceso = filas.filter((x: any) => x.solicitud?.estado === 'en_proceso').length;
                const agotados = filas.filter((x: any) => Number(x.cupo) > 0 && Number(x.disponible) <= 0).length;
                const millones = (v: number) => `$${(Number(v) / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 1 })} millones`;
                return (
                    <div style={{ background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: '14px 18px', display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                            <span style={{ display: 'block', fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: '#878E88', marginBottom: 5 }}>CUPO MENSUAL POR BENEFICIARIO</span>
                            <p style={{ fontSize: 13, color: '#F4F4F2', lineHeight: 1.5 }}>
                                Cada mes puedes enviar hasta <b>{millones(cupos.general.persona)}</b> a cada persona y hasta <b>{millones(cupos.general.empresa)}</b> a cada empresa.
                            </p>
                            <p style={{ fontSize: 12, color: '#878E88', lineHeight: 1.5, marginTop: 3 }}>
                                ¿Necesitas enviar más? Abre el beneficiario y toca <b style={{ color: '#F4F4F2' }}>Solicitar aumento de cupo</b>. Adjuntas el RUT (obligatorio) y, si quieres, cámara de comercio y origen de fondos; cumplimiento lo revisa y define el nuevo cupo.
                            </p>
                        </div>
                        {(enProceso > 0 || agotados > 0) && (
                            <div className="flex flex-col" style={{ gap: 6 }}>
                                {enProceso > 0 && <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.5px', color: '#FBBF24', border: '1px solid rgba(251,191,36,0.35)', borderRadius: 999, padding: '4px 10px', whiteSpace: 'nowrap' }}>{enProceso} EN PROCESO DE AUMENTO</span>}
                                {agotados > 0 && <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.5px', color: '#F87171', border: '1px solid rgba(248,113,113,0.35)', borderRadius: 999, padding: '4px 10px', whiteSpace: 'nowrap' }}>{agotados} SIN CUPO ESTE MES</span>}
                            </div>
                        )}
                    </div>
                );
            })()}

            {/* Tabla de beneficiarios (diseño Beneficiarios) */}
            <div style={{ background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, overflow: 'hidden' }}>
                {/* Encabezados — solo desktop */}
                <div className="hidden lg:grid" style={{ gridTemplateColumns: COLS, padding: '9px 22px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    {CABECERAS.map((h, i) => (
                        <span key={h} style={{ color: '#878E88', fontSize: 10.5, fontWeight: 700, letterSpacing: '1.2px', textAlign: i === CABECERAS.length - 1 ? 'right' : 'left' }}>{h}</span>
                    ))}
                </div>
                {contacts.length === 0 && (
                    <div className="p-12 text-center">
                        <p style={{ color: '#F4F4F2', fontWeight: 600, fontSize: 14 }}>Aún no tienes beneficiarios inscritos</p>
                        <p style={{ color: '#878E88', fontSize: 12.5, marginTop: 4 }}>Inscribe la primera cuenta destino para poder transferir.</p>
                        <button onClick={() => { setFormOpen(true); setFormStep('country'); setForm({ ...emptyForm }); setNotice(null); }}
                            className="lincoin-btn-white transition-colors" style={{ marginTop: 16, fontWeight: 700, fontSize: 13, padding: '10px 18px', borderRadius: 9, border: 'none' }}>
                            Inscribir beneficiario
                        </button>
                    </div>
                )}
                {contacts.length > 0 && filteredContacts.length === 0 && (
                    <div className="p-12 text-center" style={{ color: '#878E88', fontSize: 13 }}>
                        Ningún beneficiario coincide con la búsqueda o los filtros.
                    </div>
                )}
                {filteredContacts.map(c => {
                    const m = rowMeta(c);
                    const st = contactStatus(c);
                    const statusPill = st === 'aprobada'
                        ? <span className="inline-flex items-center gap-1" style={{ border: '1px solid rgba(74,222,128,0.3)', color: '#4ADE80', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.5px', padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap' }}><CheckCircle size={10} /> VERIFICADO</span>
                        : st === 'rechazada'
                            ? <span style={{ border: '1px solid rgba(255,255,255,0.14)', color: '#878E88', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.5px', padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap' }} title={motivoRechazoVisible(c.lastError) ?? undefined}>RECHAZADO</span>
                            // En validación pero ya se le puede pagar por la Cuenta 1, 3 o 4
                            // (29 dic: Finity cortó la API y las inscripciones de la
                            // Cuenta 2 no avanzan): «EN VALIDACIÓN» en amarillo hacía
                            // creer que el beneficiario estaba bloqueado. No se marca
                            // VERIFICADO porque ningún banco lo validó.
                            : enviableSinValidar(c, st)
                                ? <span title={`Se le puede enviar por ${txtCuentasSinValidar}. La validación de ACH · ${nombreCuenta(2)} sigue pendiente.`} className="inline-flex items-center gap-1" style={{ border: '1px solid rgba(74,222,128,0.3)', color: '#4ADE80', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.5px', padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap' }}>ACTIVO</span>
                                : <span style={{ border: '1px solid rgba(251,191,36,0.32)', color: '#FBBF24', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.5px', padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap' }}>EN VALIDACIÓN</span>;
                    const avatar = (
                        <div style={{ width: 38, height: 38, borderRadius: '50%', background: 'linear-gradient(140deg, #2E3330, #1A1D1B)', border: '1px solid rgba(255,255,255,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            <span style={{ color: '#878E88', fontWeight: 800, fontSize: 13 }}>{initialsOf(c.name)}</span>
                        </div>
                    );
                    const flagEl = m.isWallet
                        ? <span style={{ width: 22, height: 22, borderRadius: '50%', background: '#26A17B', color: '#fff', fontWeight: 800, fontSize: 10, display: 'grid', placeItems: 'center', flexShrink: 0 }}>₮</span>
                        : <span style={{ width: 22, height: 22, borderRadius: '50%', flexShrink: 0, display: 'block', background: FLAG_BG[m.country ?? ''] ?? '#2E3330' }} />;
                    // "Enviar" no puede estar disponible para alguien a quien el
                    // cumplimiento ya bloqueó: el servidor rechaza el envío de
                    // todos modos, y ofrecerlo solo lleva a un error al final.
                    const frenado = amlFrena(c);
                    const sinValidar = enviableSinValidar(c, st);
                    const puedeEnviar = !!onSendTo && (st === 'aprobada' || sinValidar) && !frenado;
                    // Revisión del 6 nov: el texto de ayuda de Enviar decía "Sigue
                    // en validación" también a un beneficiario que la Cuenta 2 ya
                    // RECHAZÓ, y "Bloqueado por cumplimiento" a una cédula mal
                    // digitada (documento_invalido), que no es un bloqueo: se
                    // corrige el número.
                    const estAml = String(amlDe(c)?.estado ?? '');
                    const tituloEnviar = frenado
                        ? (estAml === 'documento_invalido'
                            ? 'Corrige el documento del beneficiario: el número no es válido. Bórralo e inscríbelo con el número correcto.'
                            : amlEsperando(c) ? 'Esperando el resultado de antecedentes. Suele tardar cerca de un minuto.' : 'Bloqueado por cumplimiento. No se puede transferir a esta persona.')
                        : sinValidar
                            ? (st === 'rechazada'
                                ? `La validación de ACH · Cuenta 2 rechazó esta cuenta. Puedes enviarle por ${txtCuentasSinValidar}.`
                                : `Sigue en validación para ACH · Cuenta 2. Ya puedes enviarle por ${txtCuentasSinValidar}.`)
                            : undefined;
                    const actions = (
                        <div className="flex items-center justify-end gap-2" style={{ position: 'relative' }}>
                            <button onClick={() => onSendTo?.(c)} disabled={!puedeEnviar}
                                title={tituloEnviar}
                                style={{ fontSize: 12.5, fontWeight: 600, color: puedeEnviar ? '#F4F4F2' : '#878E88', cursor: puedeEnviar ? 'pointer' : 'not-allowed' }}
                                className="hover:text-[#4ADE80] transition-colors">Enviar</button>
                            <button onClick={e => abrirMenu(c.id, e)} style={{ color: '#878E88', fontWeight: 700, fontSize: 14, padding: '2px 6px', borderRadius: 6 }} className="hover:bg-white/[0.06] transition-colors">···</button>
                        </div>
                    );
                    return (
                    <div key={c.id}>
                        {/* Fila desktop */}
                        <div className="hidden lg:grid items-center hover:bg-white/[0.02] transition-colors" style={{ gridTemplateColumns: COLS, padding: '14px 22px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                            {/* El nombre es un botón (abre el detalle) y las barras
                                llevan botones propios. Un botón dentro de otro no
                                es HTML válido y los clics se pisan, así que van
                                como hermanos dentro de la celda. */}
                            <div className="flex items-start gap-3 min-w-0" style={{ paddingRight: 12 }}>
                                {avatar}
                                <div className="min-w-0" style={{ flex: 1 }}>
                                    <button onClick={() => setDetail(c)} className="block min-w-0 text-left cursor-pointer" style={{ maxWidth: '100%' }}>
                                        <p style={{ fontSize: 14, fontWeight: 700, color: '#F4F4F2', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{prettyName(c.name)}</p>
                                        <p style={{ fontSize: 11.5, color: '#878E88', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.meta}</p>
                                    </button>
                                    {barrasMovido(c)}
                                </div>
                            </div>
                            {/* AML — el veredicto de cumplimiento, pegado al
                                nombre: se lee junto con QUIÉN es la persona,
                                no con su banco. */}
                            {amlActivo && (
                                <div className="min-w-0">
                                    {kumploPill(c, true) ?? <span style={{ fontSize: 12, color: 'rgba(244,244,242,0.45)' }}>—</span>}
                                </div>
                            )}
                            <div className="flex items-center gap-2 min-w-0">
                                {flagEl}
                                <div className="min-w-0">
                                    <p style={{ fontSize: 13, fontWeight: 600, color: '#F4F4F2' }}>{m.isWallet ? (c.walletCoin ?? 'USDT') : m.country}</p>
                                    <p style={{ fontSize: 11.5, color: '#878E88', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.railLine}</p>
                                </div>
                            </div>
                            <div className="min-w-0">
                                <p style={{ fontSize: 13, fontWeight: 600, color: '#F4F4F2', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.bankName}</p>
                                <p style={{ fontSize: 11.5, color: '#878E88', fontFamily: 'ui-monospace, monospace' }}>{m.maskLine}</p>
                            </div>
                            <div>{statusPill}</div>
                            {actions}
                        </div>
                        {/* Tarjeta móvil */}
                        <div className="lg:hidden" style={{ padding: '14px 18px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                            <div className="flex items-center justify-between gap-3">
                                <div className="flex items-start gap-3 min-w-0 flex-1">
                                    {avatar}
                                    <div className="min-w-0" style={{ flex: 1 }}>
                                        <button onClick={() => setDetail(c)} className="block min-w-0 text-left" style={{ maxWidth: '100%' }}>
                                            <p style={{ fontSize: 14, fontWeight: 700, color: '#F4F4F2', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{prettyName(c.name)}</p>
                                            <div className="flex items-center gap-1.5" style={{ marginTop: 2 }}>
                                                {flagEl}
                                                <span style={{ fontSize: 11.5, color: '#878E88', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.railLine} · {m.maskLine}</span>
                                            </div>
                                        </button>
                                    </div>
                                </div>
                                <div className="flex flex-col items-end gap-1.5 shrink-0">
                                    {statusPill}
                                    {kumploPill(c)}
                                    {actions}
                                </div>
                            </div>
                            {/* Las barras van debajo, a todo el ancho: al lado de
                                la columna de estado no caben las cifras y se
                                montaban sobre "VERIFICADO". 50 = avatar + espacio. */}
                            <div style={{ paddingLeft: 50 }}>{barrasMovido(c, true)}</div>
                        </div>
                    </div>
                    );
                })}
            </div>

            {/* Cómo funciona (pie) */}
            <div className="grid grid-cols-1 md:grid-cols-3" style={{ gap: 14 }}>
                {[
                    { n: '1', t: 'Inscribes la cuenta', d: 'Eliges el país y das el dato del riel local: llave Bre-B, cuenta bancaria o wallet USDT.' },
                    { n: '2', t: 'La validamos', d: 'Confirmamos que los datos estén completos y el destino quede listo para operar.' },
                    { n: '3', t: 'Envías sin volver a digitar', d: 'El beneficiario queda listo para el riel de su país desde cualquier envío.' },
                ].map(card => (
                    <div key={card.n} style={{ background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: '18px 20px' }}>
                        <div style={{ width: 24, height: 24, borderRadius: '50%', background: 'rgba(74,222,128,0.12)', color: '#4ADE80', fontWeight: 800, fontSize: 12, display: 'grid', placeItems: 'center', marginBottom: 10 }}>{card.n}</div>
                        <p style={{ fontSize: 13.5, fontWeight: 700, color: '#F4F4F2' }}>{card.t}</p>
                        <p style={{ fontSize: 12, color: '#878E88', marginTop: 4, lineHeight: 1.5 }}>{card.d}</p>
                    </div>
                ))}
            </div>
            </>)}

            {/* ── VISTA CONTABILIDAD ──
                Un dashboard, no doce tarjetas. Vive en su propio archivo; acá
                solo se le pasan los datos y las funciones que ya existen —la
                MISMA movimientosDe que alimenta las barras y el extracto— para
                que tres pantallas no puedan contar distinto la misma plata. */}
            {vista === 'contabilidad' && (
                <ContabilidadDashboard
                    transactions={transactions as any[]}
                    userId={currentUser?.id}
                    onVerMovimiento={onVerMovimiento}
                />
            )}

            {/* ── VISTA COMPLIANCE ──
                Un dashboard, mismo sistema visual que Contabilidad. Vive en su
                propio archivo; acá se le pasan los datos y —esto es lo que
                importa— la MISMA situacionAml que frena el botón Enviar. Esta
                pantalla no puede decir "puede recibir" y el envío rechazarse. */}
            {vista === 'compliance' && (
                <ComplianceDashboard
                    contacts={contacts}
                    amlDe={amlDe}
                    situacionAml={situacionAml}
                    contactStatus={contactStatus}
                    rowMeta={rowMeta}
                    initialsOf={initialsOf}
                    prettyName={prettyName}
                    amlActivo={amlActivo}
                    amlMotivo={amlMotivo}
                    esAdmin={(currentUser as any)?.role === 'admin'}
                    onDetalle={(c) => setPanel({ c, tipo: 'compliance' })}
                    movimientosDe={movimientosDe}
                    onExtracto={(c) => setPanel({ c, tipo: 'contabilidad' })}
                    // SIREL: el reporte de transacciones de la empresa para la UIAF, en su pestaña.
                    sirel={<SirelEmpresa userId={currentUser?.id} nombreEmpresa={(currentUser as any)?.companyName || (currentUser as any)?.name} />}
                />
            )}

            {/* ── Panel: Contabilidad / Compliance de UN beneficiario ──
                Se abren desde los botones bajo las barras. El de contabilidad es
                el extracto de lo movido a esa persona, con descarga en CSV; el
                de compliance es su expediente: quién es según el documento, qué
                dijo la verificación, cuándo, y qué hacer con eso. */}
            {panel && (() => {
                const c = panel.c;
                const movs = movimientosDe(c);
                const mv = movidoPor[c.id];
                const k = amlDe(c);
                const st = contactStatus(c);
                const m = rowMeta(c);
                const fecha = (t: any) => {
                    const d = new Date(t.createdAt ?? t.created_at ?? t.date ?? 0);
                    return isNaN(d.getTime()) ? '—' : d.toLocaleString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                };
                const monto = (t: any) => fmtMovido(Number(t.amount) || 0, String(t.currency ?? 'COP'));
                const historico = movs.filter(t => t.status === 'Completado' || t.status === 'Procesando')
                    .reduce((s, t) => s + (Number(t.amount) || 0), 0);
                const estadoColor = (s: string) => s === 'Completado' ? '#4ADE80' : s === 'Rechazado' ? '#F87171' : '#FBBF24';
                const Fila: React.FC<{ l: string; v: React.ReactNode }> = ({ l, v }) => (
                    <div className="flex items-start justify-between gap-4" style={{ padding: '10px 0', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                        <span style={{ fontSize: 12.5, color: '#878E88', flexShrink: 0 }}>{l}</span>
                        <span style={{ fontSize: 13, fontWeight: 600, color: '#F4F4F2', textAlign: 'right', wordBreak: 'break-word' }}>{v}</span>
                    </div>
                );
                const Rotulo: React.FC<{ t: string }> = ({ t }) => (
                    <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: '#878E88', marginTop: 18, marginBottom: 4 }}>{t}</p>
                );
                return (
                    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: 'rgba(4,5,5,0.78)' }} onClick={() => setPanel(null)}>
                        <div onClick={e => e.stopPropagation()}
                            style={{ width: '100%', maxWidth: 620, maxHeight: '92vh', display: 'flex', flexDirection: 'column', background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 16, overflow: 'hidden' }}>
                            {/* Cabecera */}
                            <div className="flex items-start justify-between gap-3" style={{ padding: '18px 24px 14px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                                <div className="min-w-0">
                                    <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: '#878E88' }}>
                                        {panel.tipo === 'contabilidad' ? 'CONTABILIDAD' : 'COMPLIANCE'}
                                    </p>
                                    <h3 style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.3px', color: '#F4F4F2', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{prettyName(c.name)}</h3>
                                    <p style={{ fontSize: 11.5, color: '#878E88', marginTop: 2 }}>{m.bankName} · {m.maskLine}</p>
                                </div>
                                <button onClick={() => setPanel(null)} style={{ color: '#878E88', flexShrink: 0 }} className="hover:text-[#F4F4F2] transition-colors"><X size={18} /></button>
                            </div>

                            <div style={{ overflowY: 'auto', padding: '4px 24px 22px' }}>
                                {panel.tipo === 'contabilidad' ? (
                                    <>
                                        {/* Totales: los mismos de las barras, más el histórico. */}
                                        <div className="grid grid-cols-3" style={{ gap: 8, marginTop: 14 }}>
                                            {[
                                                ['ESTE MES', mv ? fmtMovido(mv.mes, mv.moneda) : '—'],
                                                ['ESTE AÑO', mv ? fmtMovido(mv.anio, mv.moneda) : '—'],
                                                ['HISTÓRICO', fmtMovido(historico, mv?.moneda ?? 'COP')],
                                            ].map(([r, v]) => (
                                                <div key={r} style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 10, padding: '10px 12px', minWidth: 0 }}>
                                                    <p style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '1px', color: '#878E88' }}>{r}</p>
                                                    <p style={{ fontSize: 13.5, fontWeight: 800, color: '#F4F4F2', marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums' }}>{v}</p>
                                                </div>
                                            ))}
                                        </div>
                                        <p style={{ fontSize: 11, color: 'rgba(244,244,242,0.45)', marginTop: 8, lineHeight: 1.5 }}>
                                            Cuenta lo Completado y lo Procesando: la plata ya salió. Lo Rechazado se lista abajo pero no suma.
                                        </p>

                                        <div className="flex items-center justify-between" style={{ marginTop: 16 }}>
                                            <Rotulo t={`MOVIMIENTOS · ${movs.length}`} />
                                            {movs.length > 0 && (
                                                <button onClick={() => descargarCsv(c)}
                                                    style={{ fontSize: 12, fontWeight: 700, color: '#F4F4F2', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, padding: '7px 12px', marginTop: 12 }}
                                                    className="hover:border-[rgba(74,222,128,0.5)] transition-colors">
                                                    Descargar CSV
                                                </button>
                                            )}
                                        </div>
                                        {movs.length === 0 ? (
                                            <p style={{ fontSize: 12.5, color: '#878E88', padding: '14px 0' }}>Todavía no se le ha enviado nada a este beneficiario.</p>
                                        ) : movs.slice(0, 200).map((t: any, i: number) => (
                                            <div key={t.id ?? i} className="flex items-center justify-between gap-3" style={{ padding: '10px 0', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                                                <div className="min-w-0">
                                                    <p style={{ fontSize: 13, fontWeight: 600, color: '#F4F4F2' }}>{fecha(t)}</p>
                                                    <p style={{ fontSize: 11, color: '#878E88', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: 'ui-monospace, monospace' }}>
                                                        {t.type === 'dispersion' ? 'Dispersión' : 'Envío'}
                                                        {(t.providerRef ?? t.reference ?? t.txHash) ? ` · ${String(t.providerRef ?? t.reference ?? t.txHash).slice(0, 18)}` : ''}
                                                    </p>
                                                </div>
                                                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                                    <p style={{ fontSize: 13.5, fontWeight: 700, color: t.status === 'Rechazado' ? '#878E88' : '#F4F4F2', textDecoration: t.status === 'Rechazado' ? 'line-through' : 'none', fontVariantNumeric: 'tabular-nums' }}>{monto(t)}</p>
                                                    <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.5px', color: estadoColor(String(t.status)) }}>{String(t.status ?? '').toUpperCase()}</p>
                                                </div>
                                            </div>
                                        ))}
                                        {movs.length > 200 && (
                                            <p style={{ fontSize: 11, color: 'rgba(244,244,242,0.45)', marginTop: 8 }}>Se muestran los 200 más recientes. El CSV trae todos.</p>
                                        )}
                                    </>
                                ) : (
                                    <>
                                        {/* Quién es, según el documento. */}
                                        <Rotulo t="IDENTIDAD" />
                                        <Fila l="Nombre inscrito" v={prettyName(c.name)} />
                                        {c.docNumber && c.docNumber !== '—' && <Fila l="Documento" v={`${String(c.docType ?? '').toUpperCase()} ${c.docNumber}`.trim()} />}
                                        {k?.nombreReal && k.nombreCoincide === false && (
                                            <Fila l="Según la Registraduría" v={<span style={{ color: '#F87171' }}>{k.nombreReal}</span>} />
                                        )}
                                        {k?.nombreReal && k.nombreCoincide !== false && k.nombreIncompleto && (
                                            <Fila l="Nombre completo" v={k.nombreReal} />
                                        )}
                                        {k?.estadoDocumento && <Fila l="Estado del documento" v={k.documentoVigente === false ? <span style={{ color: '#F87171' }}>{k.estadoDocumento}</span> : k.estadoDocumento} />}
                                        <Fila l="Tipo" v={c.kind === 'empresa' ? 'Empresa' : 'Persona'} />

                                        {/* La verificación de antecedentes. */}
                                        <Rotulo t="VERIFICACIÓN DE ANTECEDENTES" />
                                        {!amlActivo ? (
                                            <p style={{ fontSize: 12.5, color: '#878E88', padding: '10px 0', lineHeight: 1.55 }}>
                                                La verificación de antecedentes no está activa para esta cuenta.
                                                {amlMotivo && (currentUser as any)?.role === 'admin' ? ` ${amlMotivo}` : ''}
                                            </p>
                                        ) : !k ? (
                                            <p style={{ fontSize: 12.5, color: '#878E88', padding: '10px 0', lineHeight: 1.55 }}>
                                                Sin documento inscrito no hay a quién consultar.
                                            </p>
                                        ) : (
                                            <>
                                                <div style={{ padding: '10px 0' }}>{kumploPill(c)}</div>
                                                <Fila l="Estado de la consulta" v={String(k.estado ?? '—')} />
                                                {k.categoria && <Fila l="Categoría" v={String(k.categoria)} />}
                                                {((k.altos ?? 0) + (k.medios ?? 0)) > 0 && (
                                                    <Fila l="Hallazgos" v={`${k.altos ?? 0} de riesgo alto · ${k.medios ?? 0} de riesgo medio`} />
                                                )}
                                                {k.operable != null && <Fila l="Operable" v={k.operable ? 'Sí' : <span style={{ color: '#F87171' }}>No</span>} />}
                                                {k.at && <Fila l="Última consulta" v={new Date(k.at).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })} />}
                                                <div className="flex items-center flex-wrap" style={{ gap: 8, marginTop: 12 }}>
                                                    {(currentUser as any)?.role === 'admin' && k.reportId && (
                                                        <button onClick={() => verPdf(String(k.reportId))} disabled={pdfCargando}
                                                            style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.14)', color: '#F4F4F2', borderRadius: 999, padding: '7px 14px', fontSize: 12, fontWeight: 700, opacity: pdfCargando ? 0.55 : 1 }}>
                                                            {pdfCargando ? 'Abriendo…' : 'Ver el reporte'}
                                                        </button>
                                                    )}
                                                    {(String(k.estado ?? '') !== 'finalizado' || !k.reportId) && (
                                                        <button onClick={() => revisarCumplimiento(c)} disabled={revisando === c.id}
                                                            style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.14)', color: '#F4F4F2', borderRadius: 999, padding: '7px 14px', fontSize: 12, fontWeight: 700, opacity: revisando === c.id ? 0.55 : 1 }}>
                                                            {revisando === c.id ? 'Consultando…' : 'Volver a consultar'}
                                                        </button>
                                                    )}
                                                </div>
                                                {falloConsulta[c.id] && (
                                                    <p style={{ fontSize: 11.5, color: '#F87171', marginTop: 8, lineHeight: 1.45 }}>{falloConsulta[c.id]}</p>
                                                )}
                                                {String(k.estado ?? '') === 'finalizado' && k.reportId && (
                                                    <p style={{ fontSize: 11, color: 'rgba(244,244,242,0.45)', marginTop: 9, lineHeight: 1.5 }}>
                                                        {/* Sin el nombre del aliado (revisión del 6 nov): el cliente nunca lo ve. */}
                                                        Si algo cambia en las listas, nuestra verificación avisa y la consulta se repite sola.
                                                    </p>
                                                )}
                                            </>
                                        )}

                                        {/* Qué implica, en una frase. */}
                                        <Rotulo t="QUÉ IMPLICA" />
                                        <p style={{ fontSize: 12.5, color: '#F4F4F2', padding: '10px 0', lineHeight: 1.6 }}>
                                            {amlFrena(c)
                                                ? (amlEsperando(c)
                                                    ? 'Los envíos esperan el resultado de la consulta. Suele tardar cerca de un minuto.'
                                                    : 'No se puede transferir a esta persona. El envío se rechaza en el servidor, no solo en pantalla.')
                                                : enviableSinValidar(c, st)
                                                    ? (st === 'rechazada'
                                                        ? `La validación de ACH · Cuenta 2 rechazó la cuenta destino. Puedes enviarle por ${txtCuentasSinValidar}, que no usan esa validación; si los datos no corresponden, el envío se rechaza y el saldo vuelve.`
                                                        : `La cuenta destino sigue en validación para ACH · Cuenta 2. Ya puedes enviarle por ${txtCuentasSinValidar}, que no esperan esa validación.`)
                                                    : st !== 'aprobada'
                                                        ? 'La cuenta destino todavía no está validada por el banco. Hasta entonces no se puede enviar.'
                                                        : 'Se puede operar con esta persona. El veredicto se repite solo si cambian las listas.'}
                                        </p>
                                        {amlEsEvidencia(c) && (
                                            <p style={{ fontSize: 11.5, color: '#878E88', lineHeight: 1.5 }}>
                                                Si lo eliminas, el resultado de antecedentes queda archivado para cumplimiento. Si el tipo de documento estaba mal, inscríbelo otra vez con el correcto.
                                            </p>
                                        )}

                                        {/* La cuenta destino. */}
                                        <Rotulo t="CUENTA DESTINO" />
                                        <Fila l="Riel" v={m.railLine} />
                                        <Fila l="Estado" v={st === 'aprobada' ? 'Verificada por el banco' : st === 'rechazada' ? <span style={{ color: '#F87171' }}>Rechazada</span> : <span style={{ color: '#FBBF24' }}>En validación</span>} />
                                        {c.providerStatus && <Fila l="Según el proveedor" v={<span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{String(c.providerStatus)}</span>} />}
                                        {st === 'rechazada' && motivoRechazoVisible(c.lastError) && <Fila l="Motivo" v={String(motivoRechazoVisible(c.lastError)).slice(0, 200)} />}
                                        {c.accountKind === 'wallet' && (
                                            <p style={{ fontSize: 11.5, color: '#878E88', marginTop: 8, lineHeight: 1.5 }}>
                                                Para el riesgo de la dirección en cadena (sanciones, mixers, rutas contaminadas), consultala en Servicios → KYT.
                                            </p>
                                        )}
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Modal "Detalle del beneficiario" (handoff detalle_beneficiario) */}
            {detail && (() => {
                const st = contactStatus(detail);
                const m = rowMeta(detail);
                const isWallet = detail.accountKind === 'wallet';
                const isBreb = detail.destKind === 'breb';
                const keyValue = isWallet ? detail.accountNumber : (isBreb ? (detail.brebKey ?? detail.accountNumber) : detail.accountNumber);
                const copyKey = () => { navigator.clipboard?.writeText(String(keyValue ?? '')); setNotice({ ok: true, text: isBreb ? 'Llave copiada.' : isWallet ? 'Dirección copiada.' : 'Cuenta copiada.' }); };
                // ACTIVIDAD: envíos a este destino (dispersiones / envíos del usuario)
                // Mismo emparejamiento que las barras: por cuenta o llave, no
                // por nombre (revisión del 6 nov).
                const myTx = (transactions as any[]).filter(t =>
                    t.userId === currentUser?.id &&
                    (t.type === 'dispersion' || t.type === 'send') &&
                    esDelBenef(t, String(keyValue ?? '')) &&
                    (t.status === 'Completado' || t.status === 'Procesando'));
                const txTimeOf = (t: any) => new Date(t.createdAt ?? t.date ?? 0).getTime() || 0;
                const lastTx = [...myTx].sort((a, b) => txTimeOf(b) - txTimeOf(a))[0];
                const totalSent = myTx.reduce((s, t) => s + (Number(t.amount) || 0), 0);
                const fmtDate = (d?: string) => d ? new Date(d).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
                const statusPill = st === 'aprobada'
                    ? <span className="inline-flex items-center gap-1" style={{ border: '1px solid rgba(74,222,128,0.3)', color: '#4ADE80', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.7px', padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap' }}><CheckCircle size={10} /> VERIFICADO</span>
                    // Igual que en la lista: en validación pero pagable por otra cuenta → ACTIVO.
                    : st === 'en_proceso' && enviableSinValidar(detail, st)
                        ? <span title={`Se le puede enviar por ${txtCuentasSinValidar}. La validación de ACH · ${nombreCuenta(2)} sigue pendiente.`} className="inline-flex items-center gap-1" style={{ border: '1px solid rgba(74,222,128,0.3)', color: '#4ADE80', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.7px', padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap' }}>ACTIVO</span>
                        : <span style={{ border: `1px solid ${st === 'rechazada' ? 'rgba(255,255,255,0.14)' : 'rgba(251,191,36,0.32)'}`, color: st === 'rechazada' ? '#878E88' : '#FBBF24', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.7px', padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap' }}>{st === 'rechazada' ? 'RECHAZADO' : 'EN VALIDACIÓN'}</span>;
                const rows: { l: string; v: React.ReactNode; mono?: boolean; copy?: boolean }[] = isWallet ? [
                    { l: 'Riel', v: `${detail.walletCoin ?? 'USDT'} · ${detail.walletNetwork === 'BEP-20' ? 'BNB Chain (BEP-20)' : 'TRON (TRC-20)'}` },
                    { l: 'Dirección', v: detail.accountNumber, mono: true, copy: true },
                    { l: 'Uso', v: 'Solo envíos USDT' },
                ] : isBreb ? [
                    { l: 'Riel', v: `Bre-B · ${brebKeyLabel(detail.brebKeyType)}` },
                    { l: 'Llave', v: keyValue, mono: true, copy: true },
                    ...(detail.docNumber && detail.docNumber !== '—' ? [{ l: 'Documento del titular', v: `${detail.docType ?? ''} ${detail.docNumber}`.trim() }] : []),
                ] : [
                    { l: 'Riel', v: (detail.country ?? 'Colombia') === 'Colombia' ? 'ACH · Cuenta bancaria' : `${detail.country} · Transferencia local` },
                    { l: 'Cuenta', v: detail.accountNumber, mono: true, copy: true },
                    { l: 'Banco', v: `${detail.bank} · ${detail.accountType === 'checking' ? 'Corriente' : 'Ahorros'} · ${(detail.country ?? 'Colombia') === 'Colombia' ? 'COP' : 'Local'}` },
                    { l: 'Documento del titular', v: `${detail.docType ?? ''} ${detail.docNumber ?? ''}`.trim() || '—' },
                ];
                // Ciudad y dirección (Colombia): van al tercero en Siigo. Si
                // faltan, se completan acá mismo.
                // En pantalla se dice "el tercero del documento soporte", sin
                // nombrar el programa de facturación (revisión del 6 nov: el
                // cliente nunca ve el nombre de un aliado).
                const esColombia = !isWallet && (detail.country ?? 'Colombia') === 'Colombia';
                const tieneDir = !!detail.cityCode;
                const lugarExp = String(amlDe(detail)?.lugarExpedicion ?? '');
                const lugarFuente = String(amlDe(detail)?.lugarFuente ?? 'registraduria');
                const textoCiudadCedula = lugarFuente === 'registraduria'
                    ? `La Registraduría dice que la cédula se expidió en ${lugarExp || 'esta ciudad'}. Se usa como ciudad del tercero en el documento soporte; si vive en otra, cámbiala.`
                    : `Según el ${lugarFuente} (de la consulta de antecedentes), la persona está en ${lugarExp || 'esta ciudad'}. Se usa como ciudad del tercero en el documento soporte; si vive en otra, cámbiala.`;
                if (esColombia && tieneDir && !dirEdit) {
                    rows.push({ l: 'Ciudad', v: detail.cityName ?? municipioPorCodigo(detail.cityCode)?.nombre ?? detail.cityCode ?? '' });
                    rows.push({ l: 'Dirección', v: <span>{detail.address || 'Sin dirección informada'} <button onClick={() => setDirEdit({ cityCode: detail.cityCode ?? '', address: detail.address ?? '', guardando: false, error: null })} style={{ marginLeft: 6, color: '#878E88', fontSize: 11.5, fontWeight: 700, background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}>Editar</button></span> });
                }
                const dirForm = esColombia && (!tieneDir || dirEdit) ? (
                    <div style={{ marginTop: 10, border: '1px solid rgba(255,255,255,0.1)', borderLeft: `2px solid ${dirEdit?.cityCode && !tieneDir ? '#4ADE80' : '#F59E0B'}`, background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '12px 14px' }}>
                        <p style={{ fontSize: 12, color: '#F4F4F2', fontWeight: 700 }}>{tieneDir ? 'Editar ciudad y dirección' : dirEdit?.cityCode ? 'Ciudad tomada de la cédula' : 'Falta la ciudad'}</p>
                        <p style={{ fontSize: 11.5, color: '#878E88', lineHeight: 1.5, marginTop: 3 }}>
                            {!tieneDir && dirEdit?.cityCode
                                ? `${textoCiudadCedula} La dirección es opcional: si no la sabes, va «Sin dirección informada».`
                                : lugarExp
                                    ? `La cédula se expidió en ${lugarExp}, y de ahí no sale un municipio colombiano (consulado o nombre repetido). Si no eliges ciudad, el tercero del documento soporte va con la ciudad configurada en Contabilidad → Configuración (o la de tu empresa) y el lugar de expedición queda escrito en la dirección. La dirección es opcional.`
                                    : 'Va al tercero del documento soporte. Sin ciudad, la DIAN rechaza el documento soporte («Falta o es inválido el país del tercero»). La dirección es opcional.'}
                        </p>
                        <div className="grid grid-cols-2 gap-3" style={{ marginTop: 10 }}>
                            <div>
                                <label style={LBL}>Ciudad</label>
                                <CiudadSelect value={dirEdit?.cityCode ?? ''} onChange={c => setDirEdit(e => ({ cityCode: c, address: e?.address ?? '', guardando: false, error: null }))} style={INP} />
                            </div>
                            <div>
                                <label style={LBL}>Dirección</label>
                                <input value={dirEdit?.address ?? ''} onChange={ev => setDirEdit(e => ({ cityCode: e?.cityCode ?? '', address: ev.target.value, guardando: false, error: null }))} placeholder="Calle 10 # 20-30" style={INP} />
                            </div>
                        </div>
                        {dirEdit?.error && <p style={{ fontSize: 11.5, color: '#F87171', marginTop: 8 }}>{dirEdit.error}</p>}
                        <div className="flex" style={{ gap: 8, marginTop: 10 }}>
                            <button onClick={() => guardarDireccion(detail)} disabled={!dirEdit || dirEdit.guardando} className="lincoin-btn-white transition-colors" style={{ flex: 1, padding: '9px 0', borderRadius: 9, fontSize: 12.5, fontWeight: 700, border: 'none', opacity: !dirEdit || dirEdit.guardando ? 0.5 : 1 }}>{dirEdit?.guardando ? 'Guardando…' : 'Guardar'}</button>
                            {tieneDir && <button onClick={() => setDirEdit(null)} style={{ flex: 1, padding: '9px 0', borderRadius: 9, fontSize: 12.5, fontWeight: 600, color: '#F4F4F2', background: 'rgba(255,255,255,0.055)', border: '1px solid rgba(255,255,255,0.11)' }}>Cancelar</button>}
                        </div>
                    </div>
                ) : null;
                return (
                // El overlay NO desplaza: el que desplaza es el cuerpo de la
                // ficha. Con overflow acá y el diálogo centrado, en cuanto la
                // ficha superaba el alto de la pantalla se le comía la parte
                // de ARRIBA —el nombre quedaba cortado contra la barra del
                // navegador y no había forma de subir a verlo.
                <div className="fixed inset-0 z-50 p-3 sm:p-4" style={{ background: 'rgba(4,5,4,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }} onClick={() => { setDetail(null); setDetailMenu(false); }}>
                    {/* Más ancha que un diálogo normal porque acá se lee texto
                        largo —los hallazgos de antecedentes— y a 480 px cada
                        uno se partía en tres renglones. Y con alto máximo: en
                        una pantalla baja, una ficha con muchos hallazgos se
                        salía por arriba y por abajo, y los botones quedaban
                        fuera de alcance. */}
                    <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" className="w-full animate-in zoom-in-95 duration-300"
                        style={{
                            // dvh, no vh: en el móvil la barra del navegador
                            // entra y sale, y con vh la ficha quedaba más alta
                            // que la pantalla visible.
                            maxWidth: 640, maxHeight: 'calc(100dvh - 24px)', display: 'flex', flexDirection: 'column',
                            background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 18,
                            overflow: 'hidden', fontFamily: "'Archivo', system-ui, sans-serif",
                        }}>
                        {/* Cabecera: quién es */}
                        {/* El nombre y la X en su propia fila: antes las
                            insignias le robaban el ancho y un nombre normal se
                            cortaba en "Yadian lopez gar…". Las insignias van
                            debajo, donde caben enteras y pueden envolver. */}
                        <div style={{ padding: '18px 20px 15px', borderBottom: '1px solid rgba(255,255,255,0.08)', flexShrink: 0 }}>
                            <div className="flex items-center gap-3">
                                <div style={{ width: 42, height: 42, borderRadius: '50%', background: 'linear-gradient(140deg, #2E3330, #1A1D1B)', border: '1px solid rgba(255,255,255,0.12)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                                    <span style={{ color: '#878E88', fontWeight: 800, fontSize: 14 }}>{initialsOf(detail.name)}</span>
                                </div>
                                <div className="min-w-0 flex-1">
                                    <p style={{ fontSize: 16.5, fontWeight: 700, letterSpacing: '-0.3px', color: '#F4F4F2', lineHeight: 1.25, overflowWrap: 'anywhere' }}>{prettyName(detail.name)}</p>
                                    <div className="flex items-center gap-1.5" style={{ marginTop: 3 }}>
                                        {isWallet
                                            ? <span style={{ width: 14, height: 14, borderRadius: '50%', background: '#26A17B', color: '#fff', fontWeight: 800, fontSize: 8, display: 'grid', placeItems: 'center', flexShrink: 0 }}>₮</span>
                                            : <span style={{ width: 14, height: 14, borderRadius: '50%', display: 'block', flexShrink: 0, background: FLAG_BG[m.country ?? ''] ?? '#2E3330' }} />}
                                        <span style={{ fontSize: 12, color: '#878E88', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {isWallet ? `USDT · ${detail.walletNetwork ?? 'TRC-20'} · Wallet` : `${m.country} · ${isBreb ? 'Bre-B' : 'ACH'} · ${detail.kind === 'empresa' ? 'Empresa' : 'Persona'}`}
                                        </span>
                                    </div>
                                </div>
                                <button onClick={() => { setDetail(null); setDetailMenu(false); }} aria-label="Cerrar" style={{ width: 34, height: 34, borderRadius: 9, border: '1px solid rgba(255,255,255,0.1)', background: 'transparent', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                                    <X size={14} style={{ color: '#878E88' }} strokeWidth={1.7} />
                                </button>
                            </div>
                            {/* El AML primero: es el que decide si el envío
                                sale. "VERIFICADO" habla de la CUENTA en el
                                banco, y al ir primero parecía desmentir el
                                bloqueo que venía justo debajo. */}
                            <div className="flex flex-wrap items-center" style={{ gap: 6, marginTop: 11 }}>
                                {kumploPill(detail)}
                                {statusPill}
                            </div>
                        </div>

                        {/* Solo el CUERPO desplaza. La cabecera —quién es— y la
                            botonera —qué se puede hacer— se quedan a la vista:
                            si desplazaran con el resto, en una ficha larga uno
                            se pierde de con quién está y tiene que bajar hasta
                            el final para encontrar los botones. */}
                        <div style={{ padding: '16px 24px 6px', overflowY: 'auto', flex: 1, minHeight: 0 }}>
                            {/* CUENTA DE DESTINO */}
                            <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: '#878E88' }}>CUENTA DE DESTINO</p>
                            <div>
                                {rows.map((r, i) => (
                                    <div key={r.l} className="flex items-center justify-between gap-3" style={{ padding: '11px 0', borderTop: i === 0 ? 'none' : '1px solid rgba(255,255,255,0.06)' }}>
                                        <span style={{ fontSize: 12.5, color: '#878E88', flexShrink: 0 }}>{r.l}</span>
                                        <span className="flex items-center gap-1.5 min-w-0">
                                            <span className="truncate" style={{ fontSize: 13, fontWeight: 600, color: '#F4F4F2', ...(r.mono ? { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 } : {}) }}>{r.v}</span>
                                            {r.copy && (
                                                <button onClick={copyKey} title="Copiar" style={{ color: '#878E88', flexShrink: 0 }} className="hover:text-[#F4F4F2] transition-colors"><Copy size={13} /></button>
                                            )}
                                        </span>
                                    </div>
                                ))}
                            </div>
                            {dirForm}

                            {/* Cupo mensual de este beneficiario y la solicitud
                                de aumento (normativa de cumplimiento). */}
                            {!isWallet && currentUser?.id && detail?.id && (
                                <CupoBeneficiario key={String(detail.id)} userId={String(currentUser.id)} contactoId={String(detail.id)} nombre={prettyName(detail.name)} abrirSolicitud={cupoPedir === String(detail.id)} />
                            )}

                            {/* Cumplimiento: acá sí cabe explicar qué significa
                                la insignia y desde cuándo. En la fila solo hay
                                espacio para el estado. */}
                            {(() => {
                                const k = amlDe(detail);
                                if (!k) return null;
                                const est = String(k.estado ?? '');
                                const cat = String(k.categoria ?? '');
                                const texto =
                                    k.aprobadoManual === true ? 'Revisado y aprobado por el equipo de cumplimiento de Lincoin. Se puede transferir a esta persona.'
                                    : est === 'procesando' || !est ? 'Estamos consultando los antecedentes de esta persona contra las fuentes oficiales. Suele tardar alrededor de un minuto.'
                                    : est === 'sin_autorizacion' ? 'El titular del documento no autoriza la consulta de su información, un derecho que le ampara la ley de protección de datos. Esto no impide transferirle.'
                                    : est !== 'finalizado' ? 'La consulta no pudo completarse. Se vuelve a intentar; mientras tanto no impide transferirle.'
                                    : k.aprobadoManual === true ? 'Revisado y aprobado por el equipo de cumplimiento de Lincoin. Se puede transferir a esta persona.'
                                    : k.nombreCoincide === false ? `El nombre inscrito no corresponde a ese documento. Según la Registraduría la cédula pertenece a ${k.nombreReal ?? 'otra persona'}. No se le puede transferir hasta corregirlo.${pistaTipoDoc(detail.docType ?? k.tipoDocumento)}`
                                    : k.documentoVigente === false ? `El documento no está vigente${k.estadoDocumento ? `: ${k.estadoDocumento}` : ''}. No se le puede transferir.`
                                    : cat === 'alto' ? 'La consulta encontró hallazgos de riesgo alto. No se puede transferir a esta persona.'
                                    : cat === 'medio' && k.retiene === false ? 'La consulta encontró hallazgos de riesgo medio que no impiden transferirle. Quedan a la vista de cumplimiento.'
                                    : cat === 'medio' ? 'La consulta encontró hallazgos de riesgo medio. Queda en revisión de cumplimiento y por ahora no se le puede transferir.'
                                    : cat === 'sin_validar' && k.nombreReal ? 'La Registraduría devolvió el nombre de este documento, pero no confirmó su estado. No se encontraron antecedentes. No impide transferirle.'
                                    : cat === 'sin_validar' && k.documentoNoEncontrado === true ? `La Registraduría no encontró el documento ${String(detail.docNumber ?? '')}: casi siempre es un número mal escrito. Confírmalo con el beneficiario y, si está mal, borra el beneficiario e inscríbelo con el número correcto. No impide transferirle.`
                                    : cat === 'sin_validar' ? 'No se pudo validar el documento contra la Registraduría, así que no se sabe de quién son los antecedentes. Revisa que el número esté correcto. No impide transferirle.'
                                    : cat === 'bajo' ? 'La consulta encontró hallazgos menores. Se puede operar con esta persona.'
                                    : cat === 'ninguno' || cat === 'informativo' ? 'No se encontraron antecedentes. Se puede operar con esta persona.'
                                    : 'La consulta terminó sin una categoría. No impide transferirle.';
                                const conteo = (k.altos ?? 0) + (k.medios ?? 0) + (k.bajos ?? 0);
                                return (
                                    <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                                        {/* La insignia ya está en la cabecera, a
                                            la vista aunque se baje. Repetirla acá
                                            era decir dos veces lo mismo. */}
                                        <span style={{ display: 'block', fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: '#878E88', marginBottom: 7 }}>ANTECEDENTES</span>
                                        <p style={{ fontSize: 12, color: '#878E88', lineHeight: 1.55 }}>{texto}</p>
                                        {/* Lo inscrito y lo que dice el documento,
                                            uno al lado del otro. Es el contraste
                                            que hace evidente el problema. */}
                                        {k.nombreCoincide === false ? (
                                            <div style={{ marginTop: 10, background: '#121413', border: '1px solid rgba(248,113,113,0.24)', borderRadius: 10, padding: '11px 13px', display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                                                <div>
                                                    <p style={{ fontSize: 10, color: '#878E88', margin: 0, letterSpacing: '1px' }}>SE INSCRIBIÓ COMO</p>
                                                    <p style={{ fontSize: 13, color: '#F4F4F2', fontWeight: 700, margin: '3px 0 0' }}>{String(k.nombreInscrito ?? detail.name)}</p>
                                                </div>
                                                <div>
                                                    <p style={{ fontSize: 10, color: '#878E88', margin: 0, letterSpacing: '1px' }}>DICE EL DOCUMENTO</p>
                                                    <p style={{ fontSize: 13, color: '#F87171', fontWeight: 700, margin: '3px 0 0' }}>{String(k.nombreReal ?? '—')}</p>
                                                </div>
                                            </div>
                                        ) : k.nombreIncompleto && (k.nombreReal || k.nombre) ? (
                                            // El mismo nombre, escrito corto. Se muestra el
                                            // completo al lado, sin rojo: no es otra persona
                                            // y no frena nada.
                                            <div style={{ marginTop: 10, background: '#121413', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 10, padding: '11px 13px', display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                                                <div>
                                                    <p style={{ fontSize: 10, color: '#878E88', margin: 0, letterSpacing: '1px' }}>SE INSCRIBIÓ COMO</p>
                                                    <p style={{ fontSize: 13, color: '#F4F4F2', fontWeight: 700, margin: '3px 0 0' }}>{String(k.nombreInscrito ?? detail.name)}</p>
                                                </div>
                                                <div>
                                                    <p style={{ fontSize: 10, color: '#878E88', margin: 0, letterSpacing: '1px' }}>NOMBRE COMPLETO</p>
                                                    <p style={{ fontSize: 13, color: '#F4F4F2', fontWeight: 700, margin: '3px 0 0' }}>{String(k.nombreReal ?? k.nombre)}</p>
                                                </div>
                                                <p style={{ fontSize: 11, color: '#878E88', margin: 0, width: '100%', lineHeight: 1.4 }}>Es el mismo nombre, incompleto. No impide transferir.</p>
                                            </div>
                                        ) : k.nombre ? (
                                            <p style={{ fontSize: 11.5, color: '#878E88', marginTop: 6, lineHeight: 1.5 }}>
                                                Nombre en el documento: <b style={{ color: '#F4F4F2' }}>{String(k.nombre)}</b>
                                            </p>
                                        ) : null}
                                        {/* Cómo estuvo inscrito antes de corregirse. Se
                                            deja a la vista: la corrección no borra que
                                            hubo otro nombre. */}
                                        {Array.isArray(k.nombresAnteriores) && k.nombresAnteriores.length > 0 && (
                                            <p style={{ fontSize: 11, color: '#878E88', marginTop: 8, lineHeight: 1.5 }}>
                                                Antes inscrito como <b style={{ color: '#F4F4F2' }}>{String(k.nombresAnteriores[k.nombresAnteriores.length - 1]?.nombre ?? '')}</b>
                                                {k.nombresAnteriores[k.nombresAnteriores.length - 1]?.hasta ? ` · corregido el ${new Date(k.nombresAnteriores[k.nombresAnteriores.length - 1].hasta).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}
                                                {k.nombresAnteriores.length > 1 ? ` · ${k.nombresAnteriores.length} correcciones` : ''}
                                            </p>
                                        )}
                                        {est === 'finalizado' && conteo > 0 && (
                                            <p style={{ fontSize: 11.5, color: '#878E88', marginTop: 8, lineHeight: 1.5 }}>
                                                Hallazgos: {k.altos ?? 0} alto{(k.altos ?? 0) === 1 ? '' : 's'} · {k.medios ?? 0} medio{(k.medios ?? 0) === 1 ? '' : 's'} · {k.bajos ?? 0} bajo{(k.bajos ?? 0) === 1 ? '' : 's'}
                                            </p>
                                        )}
                                        {/* EL PORQUÉ. Una etiqueta de riesgo sin
                                            el motivo no deja decidir nada: quien
                                            revisa el caso necesita leer qué
                                            encontraron y en qué fuente. */}
                                        {Array.isArray(k.hallazgos) && k.hallazgos.length > 0 && (() => {
                                            // Los hallazgos vienen con MUCHA repetición:
                                            // "proceso civil", "proceso civil 002",
                                            // "proceso civil 003"… son el mismo tipo de
                                            // hallazgo numerado. Listarlos uno por uno
                                            // llena la pantalla sin decir nada nuevo, así
                                            // que se agrupan y se cuenta cuántos hay.
                                            const grupos = agruparHallazgos(k.hallazgos);
                                            const altos = grupos.filter(g => g.nivel === 'alto');
                                            const total = (k.altos ?? 0) + (k.medios ?? 0);
                                            // Plegado se muestran solo los ALTOS: son la
                                            // razón del bloqueo y es lo que hay que leer.
                                            // Los medios quedan detrás del botón.
                                            // Sin ningún alto, plegar dejaba la caja vacía
                                            // (12 nov: un BDME solo, "Ver detalle · 1"):
                                            // entonces los medios salen de una vez.
                                            const abierto = verHallazgos || altos.length === 0;
                                            const visibles = abierto ? grupos : altos;
                                            const ocultos = altos.length === 0 ? 0 : grupos.length - altos.length;
                                            return (
                                                <div style={{ marginTop: 9, background: '#121413', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 10, padding: '11px 12px' }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                                                        <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: '1px', color: '#878E88', margin: 0 }}>QUÉ SE ENCONTRÓ</p>
                                                        {ocultos > 0 && (
                                                            <button onClick={() => setVerHallazgos(v => !v)}
                                                                style={{ background: 'transparent', border: 'none', color: '#878E88', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: "'Archivo', system-ui, sans-serif", padding: 0 }}>
                                                                {verHallazgos ? 'Ocultar' : `Ver detalle · ${grupos.length}`}
                                                            </button>
                                                        )}
                                                    </div>
                                                    <div style={{ maxHeight: abierto ? 240 : undefined, overflowY: abierto ? 'auto' : undefined }}>
                                                        {visibles.map((h: any, i: number) => (
                                                            <div key={`${h.codigo}-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8 }}>
                                                                <span style={{
                                                                    flexShrink: 0, marginTop: 1, fontSize: 8.5, fontWeight: 700, letterSpacing: '0.5px',
                                                                    border: `1px solid ${h.nivel === 'alto' ? 'rgba(248,113,113,0.32)' : 'rgba(251,191,36,0.32)'}`,
                                                                    color: h.nivel === 'alto' ? '#F87171' : '#FBBF24',
                                                                    borderRadius: 999, padding: '2px 7px',
                                                                }}>{h.nivel === 'alto' ? 'ALTO' : 'MEDIO'}</span>
                                                                <div style={{ minWidth: 0, flex: 1 }}>
                                                                    <p style={{ fontSize: 12, color: '#F4F4F2', margin: 0, lineHeight: 1.45 }}>
                                                                        {h.texto}
                                                                        {h.n > 1 && <span style={{ color: '#878E88', fontWeight: 700 }}> ×{h.n}</span>}
                                                                    </p>
                                                                    {h.fuente && <p style={{ fontSize: 10.5, color: 'rgba(244,244,242,0.45)', margin: '1px 0 0' }}>{h.fuente}</p>}
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                    {!verHallazgos && ocultos > 0 && (
                                                        <p style={{ fontSize: 11.5, color: 'rgba(244,244,242,0.45)', margin: '9px 0 0', lineHeight: 1.5 }}>
                                                            {altos.length > 0 ? 'Y ' : ''}{ocultos} tipo{ocultos === 1 ? '' : 's'} de hallazgo de riesgo medio.
                                                        </p>
                                                    )}
                                                    {abierto && total > k.hallazgos.length && (
                                                        <p style={{ fontSize: 11, color: 'rgba(244,244,242,0.45)', margin: '9px 0 0' }}>
                                                            El reporte completo trae {total} en total.
                                                        </p>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                        {/* Sin detalle guardado pero con hallazgos
                                            contados: la consulta es anterior a que
                                            se empezara a guardar el porqué. Se dice,
                                            en vez de dejar el hueco sin explicar. */}
                                        {est === 'finalizado' && ((k.altos ?? 0) + (k.medios ?? 0) > 0 || cat === 'alto' || cat === 'medio') && !(Array.isArray(k.hallazgos) && k.hallazgos.length) && (
                                            sinDetalle[String(detail.docNumber ?? '').replace(/\D/g, '')]
                                                ? <p style={{ fontSize: 11.5, color: '#FBBF24', marginTop: 7, lineHeight: 1.5 }}>
                                                    La consulta marcó riesgo {cat || 'alto'} pero no guardó qué se encontró. Toca «Volver a consultar» para traer el detalle.
                                                </p>
                                                : <p style={{ fontSize: 11.5, color: 'rgba(244,244,242,0.45)', marginTop: 7, lineHeight: 1.5 }}>
                                                    Trayendo el detalle del reporte…
                                                </p>
                                        )}
                                        {k.at && (
                                            <p style={{ fontSize: 11, color: 'rgba(244,244,242,0.45)', marginTop: 6 }}>
                                                Última consulta: {new Date(k.at).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })}
                                            </p>
                                        )}
                                        {/* El reporte completo es para el admin.
                                            Al cliente no le sirve un listado de
                                            fuentes; a quien revisa un caso, sí. */}
                                        {(currentUser as any)?.role === 'admin' && k.reportId && (
                                            <button onClick={() => verPdf(String(k.reportId))} disabled={pdfCargando}
                                                style={{
                                                    marginTop: 10, marginRight: 8, background: 'transparent', border: '1px solid rgba(255,255,255,0.14)',
                                                    color: '#F4F4F2', borderRadius: 999, padding: '7px 14px', fontSize: 12, fontWeight: 700,
                                                    cursor: pdfCargando ? 'default' : 'pointer', opacity: pdfCargando ? 0.55 : 1,
                                                }}>
                                                {pdfCargando ? 'Abriendo…' : 'Ver el reporte'}
                                            </button>
                                        )}
                                        {/* Volver a consultar solo cuando la consulta
                                            NO salió bien. Si ya hay resultado, otra
                                            consulta gasta un crédito para devolver lo
                                            mismo: lo que cambia el veredicto es el
                                            monitoreo de TusDatos, que avisa solo. */}
                                        {(est !== 'finalizado' || !k.reportId || sinDetalle[String(detail.docNumber ?? '').replace(/\D/g, '')]) && (
                                            <button onClick={() => revisarCumplimiento(detail)} disabled={revisando === detail.id}
                                                style={{
                                                    marginTop: 10, background: 'transparent', border: '1px solid rgba(255,255,255,0.14)',
                                                    color: '#F4F4F2', borderRadius: 999, padding: '7px 14px', fontSize: 12, fontWeight: 700,
                                                    cursor: revisando === detail.id ? 'default' : 'pointer', opacity: revisando === detail.id ? 0.55 : 1,
                                                }}>
                                                {revisando === detail.id ? 'Consultando…' : 'Volver a consultar'}
                                            </button>
                                        )}
                                        {falloConsulta[detail.id] && (
                                            <p style={{ fontSize: 11.5, color: '#F87171', marginTop: 8, lineHeight: 1.45 }}>{falloConsulta[detail.id]}</p>
                                        )}
                                        {est === 'finalizado' && k.reportId && (
                                            <p style={{ fontSize: 11, color: 'rgba(244,244,242,0.45)', marginTop: 9, lineHeight: 1.5 }}>
                                                {/* Sin el nombre del aliado (revisión del 6 nov): el cliente nunca lo ve. */}
                                                Nuestra verificación avisa si algo cambia en las listas, y la consulta se repite sola.
                                            </p>
                                        )}
                                    </div>
                                );
                            })()}
                            {/* KYC: la ficha completa de TusDatos en su propia
                                ventana. Solo con una consulta que ya volvió:
                                mientras está en curso no hay qué mostrar. */}
                            {(() => {
                                const k = amlDe(detail);
                                if (!k || String(k.estado ?? 'procesando') === 'procesando') return null;
                                return (
                                    <button onClick={() => setKycAbierto(true)}
                                        className="inline-flex items-center gap-1.5 hover:bg-white/[0.06] transition-colors"
                                        style={{
                                            marginTop: 16, background: 'transparent', border: '1px solid rgba(255,255,255,0.14)',
                                            color: '#F4F4F2', borderRadius: 999, padding: '7px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                        }}>
                                        <ShieldCheck size={13} /> KYC
                                    </button>
                                );
                            })()}
                            {/* ACTIVIDAD */}
                            <p style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.4px', color: '#878E88', marginTop: 14 }}>ACTIVIDAD</p>
                            <div>
                                {[
                                    { l: 'Inscrito', v: fmtDate(detail.createdAt) },
                                    { l: 'Último envío', v: lastTx ? `${fmtDate(lastTx.createdAt ?? lastTx.date)} · ${Math.round(Number(lastTx.amount) || 0).toLocaleString('es-CO')} COP` : 'Sin envíos aún' },
                                    ...(myTx.length > 0 ? [{ l: 'Total enviado', v: `${myTx.length} envío${myTx.length === 1 ? '' : 's'} · ${Math.round(totalSent).toLocaleString('es-CO')} COP` }] : []),
                                ].map((r, i) => (
                                    <div key={r.l} className="flex items-center justify-between gap-3" style={{ padding: '11px 0', borderTop: i === 0 ? 'none' : '1px solid rgba(255,255,255,0.06)' }}>
                                        <span style={{ fontSize: 12.5, color: '#878E88' }}>{r.l}</span>
                                        <span style={{ fontSize: 13, fontWeight: 600, color: '#F4F4F2' }}>{r.v}</span>
                                    </div>
                                ))}
                            </div>
                            {/* El motivo técnico solo se muestra si el banco
                                rechazó la cuenta: ahí hay algo que corregir.
                                Mientras está en validación no se le cuenta al
                                cliente cómo va el registro por dentro — para él
                                el estado es el del banco, y es en validación. */}
                            {st === 'rechazada' && motivoRechazoVisible(detail.lastError) && (
                                <p style={{ fontSize: 11.5, color: '#878E88', marginTop: 8, wordBreak: 'break-word' }}>Motivo: {String(motivoRechazoVisible(detail.lastError)).slice(0, 240)}</p>
                            )}
                        </div>

                        {/* Botonera */}
                        <div className="flex items-center" style={{ gap: 9, padding: '16px 24px 22px', borderTop: '1px solid rgba(255,255,255,0.08)', position: 'relative', flexShrink: 0, background: '#0C0E0D' }}>
                            <button onClick={() => setDetailMenu(v => !v)} style={{ width: 44, height: 44, borderRadius: 10, background: 'rgba(255,255,255,0.055)', border: '1px solid rgba(255,255,255,0.11)', color: '#878E88', fontWeight: 700, fontSize: 16, flexShrink: 0 }} className="hover:bg-white/[0.09] transition-colors">···</button>
                            {detailMenu && (
                                <div style={{ position: 'absolute', left: 24, bottom: 72, zIndex: 20, background: '#121413', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, overflow: 'hidden', minWidth: 200, maxWidth: 260, boxShadow: '0 12px 30px rgba(0,0,0,0.5)' }}>
                                    <>
                                            <button onClick={() => { setDetailMenu(false); pedirEliminar(detail); }}
                                                className="w-full text-left hover:bg-white/[0.06] transition-colors" style={{ padding: '11px 14px', fontSize: 12.5, color: '#F4F4F2' }}>Eliminar beneficiario</button>
                                            {amlDe(detail)?.nombreCoincide === false && (
                                                <div style={{ padding: '0 14px 11px', fontSize: 11, color: '#878E88', lineHeight: 1.4 }}>
                                                    Elimínalo e inscríbelo otra vez con el nombre que aparece en el documento.
                                                </div>
                                            )}
                                    </>
                                </div>
                            )}
                            <button onClick={copyKey} className="flex items-center justify-center gap-2 hover:bg-white/[0.09] transition-colors"
                                style={{ flex: 1, height: 44, borderRadius: 10, background: 'rgba(255,255,255,0.055)', border: '1px solid rgba(255,255,255,0.11)', color: '#F4F4F2', fontSize: 13.5, fontWeight: 600 }}>
                                <Copy size={14} /> {isBreb ? 'Copiar llave' : isWallet ? 'Copiar dirección' : 'Copiar cuenta'}
                            </button>
                            <button
                                onClick={() => { if (onSendTo && (st === 'aprobada' || enviableSinValidar(detail, st)) && !amlFrena(detail)) { const c = detail; setDetail(null); setDetailMenu(false); onSendTo(c); } }}
                                disabled={!onSendTo || (st !== 'aprobada' && !enviableSinValidar(detail, st)) || amlFrena(detail)}
                                className={amlFrena(detail) ? 'flex items-center justify-center gap-2' : 'lincoin-btn-white flex items-center justify-center gap-2 transition-colors'}
                                style={amlFrena(detail)
                                    // Un botón blanco a media opacidad se sigue
                                    // leyendo como "dale, toca acá". Si está
                                    // frenado, que lo diga — y esperar un
                                    // resultado no es lo mismo que estar
                                    // bloqueado: uno se resuelve solo.
                                    ? (amlEsperando(detail)
                                        ? { flex: 1.4, height: 44, borderRadius: 10, fontSize: 13, fontWeight: 700, cursor: 'not-allowed', background: 'rgba(255,255,255,0.055)', border: '1px solid rgba(255,255,255,0.14)', color: '#878E88' }
                                        : { flex: 1.4, height: 44, borderRadius: 10, fontSize: 13, fontWeight: 700, cursor: 'not-allowed', background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.28)', color: '#F87171' })
                                    : { flex: 1.4, height: 44, borderRadius: 10, fontSize: 13.5, fontWeight: 700, border: 'none', opacity: (!onSendTo || (st !== 'aprobada' && !enviableSinValidar(detail, st))) ? 0.45 : 1, cursor: (!onSendTo || (st !== 'aprobada' && !enviableSinValidar(detail, st))) ? 'not-allowed' : 'pointer' }}>
                                {amlFrena(detail)
                                    ? <>{amlEsperando(detail) ? 'Esperando antecedentes…' : 'Bloqueado'}</>
                                    : <><Send size={14} /> Enviar dinero</>}
                            </button>
                        </div>
                    </div>
                </div>
                );
            })()}

            {/* Ficha KYC del beneficiario, encima del detalle. */}
            {detail && kycAbierto && amlDe(detail) && (() => {
                const m = rowMeta(detail);
                const isBreb = detail.destKind === 'breb';
                return (
                    <KycBeneficiarioModal
                        ficha={amlDe(detail)}
                        nombre={prettyName(detail.name)}
                        iniciales={initialsOf(detail.name)}
                        subtitulo={`${m.country} · ${isBreb ? 'Bre-B' : 'ACH'} · ${detail.kind === 'empresa' ? 'Empresa' : 'Persona'}`}
                        docType={detail.docType}
                        docNumber={detail.docNumber && detail.docNumber !== '—' ? String(detail.docNumber) : undefined}
                        insignia={kumploPill(detail)}
                        onCerrar={() => setKycAbierto(false)}
                    />
                );
            })()}

            {/* El menú de la fila, dibujado al nivel de la página y anclado a
                la posición del botón. Acá no lo recorta nadie. */}
            {menuFor && (() => {
                const c = filteredContacts.find(x => x.id === menuFor.id);
                if (!c) return null;
                return (
                    <>
                        {/* Capa invisible para cerrarlo al tocar fuera, sin
                            oscurecer la pantalla: es un menú, no un diálogo. */}
                        <div onClick={() => setMenuFor(null)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
                        <div style={{
                            position: 'fixed', left: menuFor.x, top: menuFor.y, zIndex: 41,
                            transform: `translate(-100%, ${menuFor.arriba ? '-100%' : '0'}) translateY(${menuFor.arriba ? '-6px' : '6px'})`,
                            background: '#121413', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10,
                            overflow: 'hidden', minWidth: 160, boxShadow: '0 12px 30px rgba(0,0,0,0.5)',
                            fontFamily: "'Archivo', system-ui, sans-serif",
                        }}>
                            <button onClick={() => { setMenuFor(null); setDetail(c); }} className="w-full text-left hover:bg-white/[0.06] transition-colors" style={{ padding: '10px 14px', fontSize: 12.5, color: '#F4F4F2' }}>Ver detalle</button>
                            {c.accountKind !== 'wallet' && (
                                <button onClick={() => { setMenuFor(null); setCupoPedir(String(c.id)); setDetail(c); }} className="w-full text-left hover:bg-white/[0.06] transition-colors" style={{ padding: '10px 14px', fontSize: 12.5, color: '#F4F4F2', borderTop: '1px solid rgba(255,255,255,0.07)' }}>
                                    {cupos.porContacto[String(c.id)]?.solicitud?.estado === 'en_proceso' ? 'Ver solicitud de cupo' : 'Solicitar aumento de cupo'}
                                </button>
                            )}
                            <button onClick={() => { setMenuFor(null); pedirEliminar(c); }} className="w-full text-left hover:bg-white/[0.06] transition-colors" style={{ padding: '10px 14px', fontSize: 12.5, color: '#F87171', borderTop: '1px solid rgba(255,255,255,0.07)' }}>Eliminar</button>
                        </div>
                    </>
                );
            })()}

            {/* Confirmación de una acción que no se deshace. Va por encima del
                detalle (z-60) porque se abre desde ahí. Cerrar por fuera o con
                Escape equivale a cancelar: para borrar hay que decir que sí. */}
            {confirmar && (
                <div className="fixed inset-0 z-[60] p-4" style={{ background: 'rgba(4,5,4,0.78)', display: 'grid', placeItems: 'center' }}
                    onClick={() => setConfirmar(null)}>
                    <div onClick={e => e.stopPropagation()} role="alertdialog" aria-modal="true"
                        className="w-full animate-in zoom-in-95 duration-200"
                        style={{ maxWidth: 400, background: '#0C0E0D', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 18, overflow: 'hidden', fontFamily: "'Archivo', system-ui, sans-serif" }}>
                        <div style={{ padding: '24px 24px 20px' }}>
                            {confirmar.tono !== 'normal' && (
                            <div style={{ width: 42, height: 42, borderRadius: 12, background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.24)', display: 'grid', placeItems: 'center', marginBottom: 14 }}>
                                <Trash2 size={18} color="#F87171" />
                            </div>
                            )}
                            <p style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-0.4px', color: '#F4F4F2', lineHeight: 1.3 }}>{confirmar.titulo}</p>
                            {confirmar.tono === 'normal' ? (() => {
                                // Confirmación de la cuenta: el número va grande y
                                // en monoespaciada para leerlo dígito por dígito.
                                const [banco, numero, titular, , ...resto] = confirmar.cuerpo.split('\n');
                                return (<>
                                    <p style={{ fontSize: 12.5, color: '#878E88', marginTop: 12 }}>{banco}</p>
                                    <p style={{ fontSize: 22, fontWeight: 800, color: '#F4F4F2', marginTop: 4, letterSpacing: '1px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', overflowWrap: 'anywhere' }}>{numero}</p>
                                    <p style={{ fontSize: 12.5, color: '#F4F4F2', marginTop: 6 }}>{titular}</p>
                                    <p style={{ fontSize: 12.5, color: '#878E88', marginTop: 12, lineHeight: 1.6 }}>{resto.join(' ')}</p>
                                </>);
                            })() : (
                            <p style={{ fontSize: 13, color: '#878E88', marginTop: 8, lineHeight: 1.6 }}>{confirmar.cuerpo}</p>
                            )}
                        </div>
                        <div className="flex items-center" style={{ gap: 9, padding: '0 24px 22px' }}>
                            <button onClick={() => setConfirmar(null)}
                                className="hover:bg-white/[0.09] transition-colors"
                                style={{ flex: 1, height: 44, borderRadius: 10, background: 'rgba(255,255,255,0.055)', border: '1px solid rgba(255,255,255,0.11)', color: '#F4F4F2', fontSize: 13.5, fontWeight: 600 }}>
                                {confirmar.tono === 'normal' ? 'Corregir' : 'Cancelar'}
                            </button>
                            <button onClick={() => { const fn = confirmar.onOk; setConfirmar(null); fn(); }}
                                className={confirmar.tono === 'normal' ? 'lincoin-btn-white transition-colors' : 'transition-colors'}
                                style={confirmar.tono === 'normal'
                                    ? { flex: 1, height: 44, borderRadius: 10, border: 'none', fontSize: 13.5, fontWeight: 700 }
                                    : { flex: 1, height: 44, borderRadius: 10, background: 'rgba(248,113,113,0.12)', border: '1px solid rgba(248,113,113,0.34)', color: '#F87171', fontSize: 13.5, fontWeight: 700 }}>
                                {confirmar.okLabel ?? 'Eliminar'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
