import React, { createContext, useState, useContext, ReactNode, useEffect, useCallback, useRef } from 'react';
import { useSystemConfig } from './SystemConfigContext';
import { supabase, isSupabaseConfigured, enlaceClave, olvidarEnlaceClave } from '../lib/supabaseClient';
import { generateTOTPSecret, getTOTPQRCode, verifyTOTP } from '../lib/totp';
import { firmarConPasskey, explicarErrorPasskey } from '../lib/webauthn';
import { llamarFuncion } from '../lib/edge';
import { conCodigo2fa, conCodigoCorreo } from '../lib/codigo2fa';
import { rutaDelPanel, esPanelEmpresas } from '../lib/rutaPanel';
import { entrarConProveedor, sesionSinGoogleNiApple, MSG_SOLO_GOOGLE_APPLE, type ProveedorIngreso } from '../lib/ingreso';
import { VERSION_LEGAL } from '../lib/datosLegales';

// --- TYPES ---

export interface UserDocuments {
  repId?: string;
  constitution?: string;
  rut?: string;
  affidavit?: string;
  frontId?: string;
  backId?: string;
  selfie?: string;
  proofAddress?: string;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'Soporte L1' | 'Tesorero' | 'Auditor' | 'Super Admin';
  status: 'Activo' | 'Inactivo';
  lastAccess?: string;
}

export interface BankDetail {
  id: string;
  name: string;
  type: 'bank' | 'qr' | 'crypto';
  accountNumber: string;
  accountType: string;
  beneficiary: string;
  taxId: string;
  taxIdType: string;
  logoColor?: string;
  logoText?: string;
  qrImageUrl?: string;
}

export interface TreasuryAccount {
  id: string;
  country: string;
  flag: string;
  currency: string;
  amount: number;
  bank: string;
}

export interface Transaction {
  id: number; userId: string; userName: string; userRole?: string; type: string; initials: string; title: string; date: string; amount: number; currency: string; status: 'Completado' | 'Pendiente' | 'Procesando' | 'Rechazado'; [key: string]: any;
}

export interface User {
  id: string;
  email: string;
  password?: string;
  role: 'admin' | 'business' | 'personal';
  name: string;
  balances: Record<string, number>;
  kycStatus?: string;
  documents?: UserDocuments;
  [key: string]: any;
}

// Conteos de TODA la base para el panel: la lista `users` del admin ya no es
// la base entera (con 100.000 clientes no puede serlo), así que lo que se
// cuenta se pide al servidor.
export interface ResumenUsuarios {
  clientes: number | null; empresas: number | null; pendientes: number | null;
  verificados: number | null; bloqueados: number | null;
  /** Cuántos clientes vinieron en la lista del panel. */
  cargados: number;
  /** true = hay más clientes que los de la lista: lo demás se busca. */
  parcial: boolean;
}
export interface BusquedaUsuarios { q?: string; tipo?: 'todos' | 'empresas' | 'personas' | 'contadores' | 'pendientes'; pagina?: number; porPagina?: number }
export interface ResultadoBusquedaUsuarios {
  ok: boolean; usuarios: User[]; total: number;
  conteos: { todos: number; empresas: number; personas: number; contadores: number; pendientes: number; verificadas: number } | null;
  error?: string; sinFuncionBase?: boolean;
}

interface DatabaseContextType {
  currentUser: User | null;
  isAuthLoading: boolean;
  users: User[];
  // Cuándo falló la última actualización del panel. null = los datos en
  // pantalla vienen del servidor; con valor, vienen del caché del navegador.
  syncError: { at: number; motivo: string } | null;
  transactions: Transaction[];
  registerUser: (data: any) => Promise<{ error?: string }>;
  updateUserProfile: (id: string, data: any) => Promise<void>;
  updateUserRawData: (id: string, patch: Record<string, any>) => Promise<boolean>;
  /** Cambia UNA lista de raw_data (p. ej. mouvContacts) sobre la versión
   *  FRESCA de la base: `cambio` recibe la lista recién leída y devuelve la
   *  nueva. Así un proceso con una copia vieja (la sincronización cada 15 s)
   *  no borra lo que otro agregó entretanto. Sin lectura fresca usa
   *  `respaldo` si se da; si no, no escribe. */
  actualizarListaRaw: (id: string, clave: string, cambio: (lista: any[]) => any[], respaldo?: any[] | null) => Promise<boolean>;
  loginUser: (email: string, pass?: string, captchaToken?: string, portal?: 'personal' | 'business') => Promise<User | null | 'MFA_REQUIRED'>;
  loginWithGoogle: (role?: 'personal' | 'business' | 'contador') => Promise<void>;
  /** Entrar con Google o Apple (desde el 22 dic, la única forma de entrar).
   *  Devuelve el motivo si no se pudo abrir; si sale bien, el navegador se va
   *  al proveedor y vuelve con la sesión. */
  loginConProveedor: (proveedor: ProveedorIngreso, role?: 'personal' | 'business' | 'contador') => Promise<string | null>;
  logoutUser: (motivo?: string) => Promise<void>;
  getBalance: (curr: string) => number;
  bumpLocalBalance: (currency: string, delta: number) => void;
  addLocalTx: (tx: Record<string, any>) => void;
  getPersonalMovements: () => Transaction[];
  getUserNotifications: () => any[];
  markNotificationsRead: () => void;
  mergeNotifications: (news: Array<{ id: string; type?: string; title: string; message: string }>) => number;
  deleteNotification: (id: string | number) => void;
  clearNotifications: () => void;
  requestDeposit: (amount: number, curr: string, method: string, proof?: string) => Promise<void>;
  requestWithdrawal: (amount: number, curr: string, bank: string, acc: string, ben: string, reason: string, docType?: string, docNumber?: string, debitKey?: string, extra?: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  performConversion: (src: string, tgt: string, amtS: number, amtT: number, fee: number, coup?: string) => Promise<{ error?: string }>;
  approveDeposit: (id: any) => Promise<{ ok: boolean; error?: string }>;
  rejectDeposit: (id: any) => Promise<{ ok: boolean; error?: string }>;
  completeWithdrawal: (id: any) => Promise<{ ok: boolean; error?: string }>;
  rejectWithdrawal: (id: any, reason: string) => Promise<{ ok: boolean; error?: string }>;
  verifyUser: (id: string, status: string) => Promise<string | null>;
  toggleUserBlock: (id: string, blocked: boolean, reason?: string) => Promise<void>;
  isOnline: boolean;
  dataReady: boolean;
  refreshData: () => Promise<void>;
  bankingOptions: Record<string, BankDetail[]>;
  treasuryAccounts: TreasuryAccount[];
  getAllUsers: () => User[];
  /** Admin: conteos de toda la base (null hasta la primera lectura). */
  resumenUsuarios: ResumenUsuarios | null;
  /** Admin: lo que Lincoin les debe a los clientes por moneda, sumado en el servidor sobre toda la base. */
  obligaciones: { valor: Record<string, number>; parcial: boolean } | null;
  /** Admin: busca clientes en el servidor, por páginas; los encontrados quedan también en `users`. */
  buscarUsuarios: (p: BusquedaUsuarios) => Promise<ResultadoBusquedaUsuarios>;
  /** Admin: trae del servidor los usuarios de esos ids que no estén en `users`. */
  asegurarUsuarios: (ids: string[]) => Promise<void>;
  getAllTransactions: () => Transaction[];
  updateTxStatus: (id: number, updates: Partial<Transaction>) => Promise<void>;
  getAllPendingDeposits: () => Transaction[];
  getAllPendingWithdrawals: () => Transaction[];
  getTransactionHistory: () => Transaction[];
  getAdminTeam: () => AdminUser[];
  addAdminUser: (u: Partial<AdminUser>) => void;
  updateAdminUser: (id: string, d: Partial<AdminUser>) => void;
  deleteAdminUser: (id: string) => void;
  deleteUser: (id: string) => Promise<{ error?: string }>;
  registerInternalMovement: (amt: number, curr: string, type: 'credit' | 'debit', reason: string, accId: string, refId?: string, proof?: string) => Promise<{ ok: boolean; error?: string }>;
  updateBankList: (country: string, banks: BankDetail[]) => void;
  restoreDatabase: (json: any) => boolean;
  sendPasswordReset: (email: string, captchaToken?: string) => Promise<void>;
  isPasswordRecovery: boolean;
  setNewPassword: (newPassword: string) => Promise<string | null>;
  sendCuypayPayment: (recipientCode: string, amount: number, currency: string) => Promise<{ error?: string; desconocido?: boolean }>;
  mfaPending: boolean;
  mfaErrorDetail: string | null;
  loginErrorDetail: string | null;
  getLoginError: () => string | null;
  getMfaError: () => string | null;
  completeMFALogin: (code: string) => Promise<User | null>;
  emailStepPending: boolean;
  accountLocked: boolean;
  /** Correo (enmascarado) de la cuenta a la que se le está pidiendo el código. */
  mfaCuenta: string | null;
  /** El servidor ya cambió el correo de acceso: se refleja en la sesión y en pantalla. */
  correoCambiado: (email: string) => Promise<void>;
  passkeyPending: boolean;
  /** 2 pasos, o 3 si la cuenta tiene una llave registrada. */
  mfaPasos: number;
  loginConPasskey: () => Promise<User | null>;
  completeEmailLogin: (code: string) => Promise<User | null>;
  resendEmailCode: () => Promise<{ ok: boolean; mensaje: string }>;
  startEmailStep: (userId: string) => Promise<boolean>;
  cancelMFALogin: () => void;
  /** Motivo del último cierre de sesión (últimos 15 s), para explicarlo en el Login. */
  ultimoCierre: () => string | null;
  enrollMFA: () => Promise<{ qrCode: string; secret: string; factorId: string } | null>;
  verifyMFAEnrollment: (factorId: string, code: string, secret?: string) => Promise<{ ok: boolean; error?: string; backupCodes?: string[] }>;
  unenrollMFA: (factorId: string) => Promise<boolean>;
  getMFAStatus: () => Promise<{ enrolled: boolean; factorId?: string; totpSecret?: string }>;
  verifyMfaCode: (code: string) => Promise<boolean>;
  /** Como verifyMfaCode, pero con el motivo del rechazo para mostrarlo. */
  verificarCodigo2fa: (code: string) => Promise<{ ok: boolean; motivo?: string }>;
}

// --- LOCALSTORAGE HELPERS (fallback sin Supabase) ---

const LS_USERS = 'cuypay_users';
const LS_TRANSACTIONS = 'cuypay_transactions';
const LS_TX_SEQ = 'cuypay_tx_seq';

const SEED_ADMIN_EMAIL = (import.meta.env.VITE_ADMIN_EMAIL as string) || 'admin@cuypay.com';
// SEGURIDAD: el "admin bypass" fue ELIMINADO. Ya NO se lee VITE_ADMIN_PASSWORD
// (viajaba en el bundle público y cualquiera podía extraerla para tomar control
// total). Queda en '' → todas las rutas de bypass (guardas `SEED_ADMIN_PASSWORD
// && …`) quedan inertes. El admin entra con su cuenta REAL de Supabase (JWT +
// role='admin'), que el servidor exige.
const SEED_ADMIN_PASSWORD = '';
const SUPABASE_URL_FOR_FN = (import.meta.env.VITE_SUPABASE_URL as string) || '';
const SUPABASE_ANON_FOR_FN = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';

// ── ¿Esta pestaña es el PANEL o la app de clientes? ─────────────────────
// Los dos viven en el MISMO dominio (lincoin.me y lincoin.me/admin-empresas)
// y por eso comparten la sesión guardada del navegador. Incidente (3 nov): en
// un computador con la sesión del admin guardada, la app de clientes abrió el
// paso del código PARA LA CUENTA DEL ADMIN; un cliente escribió ahí sus
// códigos, cada uno contó como fallo del admin y a los dos se bloqueó el
// panel (la cuenta del cliente, intacta). La app de clientes nunca pide el
// código de una cuenta del panel: esa vive en /admin-empresas.
// En admin.lincoin.me (11 dic) toda la página es panel.
const EN_PANEL = typeof window !== 'undefined' && esPanelEmpresas();
// 22 dic, el dueño: "quitar la opción de ingresar con correo y contraseña,
// solo sea por Google o Apple en todos lados". Apaga el ingreso, el registro
// y la recuperación con contraseña de este contexto (loginUser, registerUser,
// sendPasswordReset) y cierra al llegar las sesiones abiertas de otra forma.
// Ver lib/ingreso.ts.
const SOLO_GOOGLE_APPLE = true;

// A quién pertenece un token de sesión (el `sub` del JWT). Solo para no
// mandar el código de una cuenta con la sesión de OTRA; el servidor igual lo
// verifica con la firma.
// La clave con que supabase-js guarda la sesión de un proyecto:
// sb-<ref>-auth-token, con <ref> el primer pedazo del dominio del proyecto.
const claveSesionProyecto = (url: string): string | null => {
  try { const ref = new URL(url).hostname.split('.')[0]; return ref ? `sb-${ref}-auth-token` : null; } catch { return null; }
};

const subDelToken = (token: string | null): string | null => {
  try {
    const p = String(token ?? '').split('.')[1];
    if (!p) return null;
    const json = JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p.length / 4) * 4, '=')));
    return json?.sub ? String(json.sub) : null;
  } catch { return null; }
};

// "b•••z@lincoin.me": para que quien está en el paso del código vea DE QUÉ
// cuenta es el código, sin mostrar el correo completo.
const enmascararCorreo = (email: unknown): string | null => {
  const e = String(email ?? '').trim();
  const at = e.indexOf('@');
  if (at < 1) return null;
  const loc = e.slice(0, at);
  return `${loc[0]}•••${loc.length > 2 ? loc[loc.length - 1] : ''}${e.slice(at)}`;
};

function lsGetUsers(): User[] {
  try { return JSON.parse(localStorage.getItem(LS_USERS) || '[]'); } catch { return []; }
}
function lsSaveUsers(users: User[]) {
  localStorage.setItem(LS_USERS, JSON.stringify(users));
}
function lsGetTransactions(): Transaction[] {
  try { return JSON.parse(localStorage.getItem(LS_TRANSACTIONS) || '[]'); } catch { return []; }
}
function lsSaveTransactions(txs: Transaction[]) {
  localStorage.setItem(LS_TRANSACTIONS, JSON.stringify(txs));
}
function lsNextTxId(): number {
  const next = parseInt(localStorage.getItem(LS_TX_SEQ) || '0') + 1;
  localStorage.setItem(LS_TX_SEQ, String(next));
  return next;
}
function lsUpsertUser(user: User) {
  const users = lsGetUsers();
  const idx = users.findIndex(u => u.id === user.id);
  if (idx >= 0) users[idx] = user;
  else users.push(user);
  lsSaveUsers(users);
}
function lsInsertTx(tx: Omit<Transaction, 'id'>): Transaction {
  const newTx = { ...tx, id: lsNextTxId() } as Transaction;
  const txs = lsGetTransactions();
  txs.push(newTx);
  lsSaveTransactions(txs);
  return newTx;
}
function lsUpdateTx(id: number, updates: Partial<Transaction>) {
  const txs = lsGetTransactions();
  const idx = txs.findIndex(t => t.id === id);
  if (idx >= 0) { txs[idx] = { ...txs[idx], ...updates }; lsSaveTransactions(txs); }
}
function lsSeedAdmin() {
  const users = lsGetUsers();
  if (users.find(u => u.role === 'admin')) return;
  lsSaveUsers([...users, {
    id: 'usr_admin', email: SEED_ADMIN_EMAIL, password: SEED_ADMIN_PASSWORD,
    role: 'admin', name: 'Administrador', balances: {}, kycStatus: 'approved', notifications: [],
  }]);
}

// --- SUPABASE HELPER ---

const mapSupabaseUser = (data: any): User => {
  const fromCols: Record<string, any> = {};
  if (data.first_name != null)        fromCols.firstName      = data.first_name;
  if (data.last_name != null)         fromCols.lastName       = data.last_name;
  if (data.birth_date != null)        fromCols.birthDate      = data.birth_date;
  if (data.nationality != null)       fromCols.nationality    = data.nationality;
  if (data.profession != null)        fromCols.profession     = data.profession;
  if (data.doc_type != null)          fromCols.docType        = data.doc_type;
  if (data.doc_number != null)        fromCols.docNumber      = data.doc_number;
  if (data.doc_country != null)       fromCols.countryOfIssue = data.doc_country;
  if (data.residence_country != null) fromCols.country        = data.residence_country;
  if (data.city != null)              fromCols.city           = data.city;
  if (data.address != null)           fromCols.address        = data.address;
  if (data.zip_code != null)          fromCols.zipCode        = data.zip_code;
  if (data.company_name != null)      fromCols.companyName    = data.company_name;
  if (data.company_country != null)   fromCols.companyCountry = data.company_country;
  if (data.company_city != null)      fromCols.companyCity    = data.company_city;
  if (data.company_address != null)   fromCols.companyAddress = data.company_address;
  if (data.tax_id != null)            fromCols.taxId          = data.tax_id;
  if (data.tax_id_type != null)       fromCols.taxIdType      = data.tax_id_type;
  if (data.rep_legal_name != null)    fromCols.repLegalName   = data.rep_legal_name;
  if (data.rep_first_name != null)    fromCols.repFirstName   = data.rep_first_name;
  if (data.rep_last_name != null)     fromCols.repLastName    = data.rep_last_name;
  if (data.rep_dob != null)           fromCols.repDob         = data.rep_dob;
  if (data.rep_nationality != null)   fromCols.repNationality = data.rep_nationality;
  if (data.rep_doc_type != null)      fromCols.repDocType     = data.rep_doc_type;
  if (data.rep_doc_number != null)    fromCols.repDocNumber   = data.rep_doc_number;
  if (data.rep_doc_country != null)   fromCols.repDocCountry  = data.rep_doc_country;
  if (data.is_pep != null)            fromCols.isPep          = data.is_pep;
  if (data.documents != null)         fromCols.documents      = data.documents;

  // Merge fiat (balances col) + crypto (crypto_balances col) into one unified object in memory
  const mergedBalances = { ...(data.balances || {}), ...(data.crypto_balances || {}) };

  return {
    ...(data.raw_data || {}),
    ...fromCols,
    id: data.id,
    email: data.email,
    role: data.role,
    name: data.full_name,
    balances: mergedBalances,
    kycStatus: data.kyc_status,
    // Fecha de registro. El servidor la manda (columna created_at) pero no se
    // copiaba, y la ficha del cliente en el panel decía "Cliente desde —".
    ...((data.created_at ?? data.raw_data?.createdAt) ? { createdAt: data.created_at ?? data.raw_data?.createdAt } : {}),
  };
};

// Currencies stored in crypto_balances column (separate from fiat balances)
const CRYPTO_CURRENCIES = new Set(['USDT', 'USDC', 'ETH', 'BNB', 'TRX', 'USDT_BSC', 'USDT_TRON', 'USDC_BSC', 'USDC_BASE', 'USDC_MATIC']);

// --- CONTEXT ---

const DatabaseContext = createContext<DatabaseContextType | undefined>(undefined);

// El tipo de cuenta de una cuenta recién creada con Google lo decide el portal
// por el que se entró (la pista que deja loginWithGoogle, válida 15 min). Solo
// para cuentas de menos de 30 minutos; el servidor (rol_inicial) lo vuelve a
// comprobar. No borra la pista: App la usa después para revisar el portal.
const pedirRolInicial = async (role: 'personal' | 'business', token: string): Promise<boolean> => {
  if (!SUPABASE_URL_FOR_FN) return false;
  const r = await fetch(`${SUPABASE_URL_FOR_FN}/functions/v1/admin-data`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_FOR_FN, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'rol_inicial', role }),
  }).then(x => x.json()).catch(() => null);
  return !!r?.ok;
};
const ajustarRolInicial = async (profile: any): Promise<any> => {
  try {
    if (!profile) return profile;
    const pista = JSON.parse(localStorage.getItem('cuypay_oauth_role') || 'null');
    if (!pista || Date.now() - Number(pista.at || 0) > 15 * 60_000) return profile;
    const deseado = pista.role === 'business' ? 'business' : (pista.role === 'personal' || pista.role === 'contador') ? 'personal' : null;
    if (!deseado || profile.role === deseado || !['personal', 'business'].includes(String(profile.role ?? ''))) return profile;
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token || session?.user?.id !== profile.id) return profile;
    // La edad de la cuenta de ACCESO: users.created_at queda vacío en las
    // filas que crea el trigger de la base.
    const creado = Date.parse(String(session?.user?.created_at ?? profile.created_at ?? ''));
    if (!creado || Date.now() - creado > 30 * 60_000) return profile;
    return (await pedirRolInicial(deseado, token)) ? { ...profile, role: deseado } : profile;
  } catch { return profile; }
};

// Lo que la empresa (o el operador) llenó en el registro ANTES de irse a
// Google o Apple: nombre legal, país de constitución, tipo de operador,
// referido. Con correo y contraseña esto lo guardaba registerUser; desde el
// 22 dic solo se entra con Google o Apple y la cuenta la crea el primer
// ingreso, así que el formulario lo deja en `lincoin_registro` (válido 15
// min) y se aplica aquí, solo a una cuenta de acceso de menos de 30 minutos.
// Del país sale cómo se le factura (_shared/modelo-factura.ts): sin él una
// empresa de Perú quedaba facturada como colombiana (revisión del 6 nov).
// También queda la constancia de lo que se aceptó (términos, datos y
// SARLAFT, con su versión): las dos pantallas lo dicen antes de continuar.
// Una vez puesta la constancia no se vuelve a escribir nada.
export const CLAVE_REGISTRO = 'lincoin_registro';
const aplicarDatosRegistro = async (profile: any): Promise<any> => {
  try {
    if (!profile?.id) return profile;
    const raw = (profile.raw_data && typeof profile.raw_data === 'object') ? profile.raw_data : {};
    if (raw.aceptacionLegal) { localStorage.removeItem(CLAVE_REGISTRO); return profile; }
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.id !== profile.id) return profile;
    const creado = Date.parse(String(session?.user?.created_at ?? profile.created_at ?? ''));
    if (!creado || Date.now() - creado > 30 * 60_000) return profile;
    let pista: any = null;
    try { pista = JSON.parse(localStorage.getItem(CLAVE_REGISTRO) || 'null'); } catch { pista = null; }
    const vigente = !!pista && Date.now() - Number(pista.at || 0) < 15 * 60_000;
    const texto = (v: unknown, max: number) => (vigente && typeof v === 'string' ? v.trim().slice(0, max) : '');
    const pais = texto(pista?.country, 40);
    const nombre = texto(pista?.nombre, 120);
    const tipoOperador = vigente && (pista?.tipoOperador === 'persona' || pista?.tipoOperador === 'empresa') ? pista.tipoOperador : null;
    const referido = texto(pista?.referralCode, 40);
    const nuevoRaw = {
      ...raw,
      aceptacionLegal: { version: VERSION_LEGAL, documentos: ['terminos', 'privacidad', 'sarlaft'], at: new Date().toISOString(), via: 'google_o_apple' },
      ...(pais ? { companyCountry: pais } : {}),
      ...(tipoOperador ? { tipoOperador } : {}),
      ...(referido ? { referralCode: referido } : {}),
    };
    const cols: Record<string, any> = { raw_data: nuevoRaw };
    if (nombre) cols.full_name = nombre;
    if (pais && !profile.company_country) cols.company_country = pais;
    const { error } = await supabase.from('users').update(cols).eq('id', profile.id);
    // Si una columna falló (el guardia de la base, por ejemplo), al menos la
    // constancia y los datos de raw_data quedan.
    if (error) await supabase.from('users').update({ raw_data: nuevoRaw }).eq('id', profile.id);
    localStorage.removeItem(CLAVE_REGISTRO);
    return { ...profile, ...(error ? { raw_data: nuevoRaw } : cols) };
  } catch { return profile; }
};

export const DatabaseProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { config, updateConfig } = useSystemConfig();
  const [users, setUsers] = useState<User[]>([]);
  // Cuándo falló la última actualización del panel admin, y por qué.
  //
  // Existe porque el panel hidrata desde un caché del navegador para no
  // quedarse en cero mientras la edge function arranca en frío. Eso está bien
  // como PUENTE -- pero si el refresco falla, el puente se vuelve permanente y
  // la pantalla muestra datos viejos sin decirlo. Pasó: el admin mostraba un
  // envío en "Procesando" que el cliente ya veía "Completado".
  const [syncError, setSyncError] = useState<{ at: number; motivo: string } | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [resumenUsuarios, setResumenUsuarios] = useState<ResumenUsuarios | null>(null);
  const [obligaciones, setObligaciones] = useState<{ valor: Record<string, number>; parcial: boolean } | null>(null);
  // Admin: los clientes que el panel trajo por búsqueda o por id y no vienen
  // en la lectura general. Se conservan entre lecturas (si no, el cliente
  // abierto desaparecería cada 30 s) y se piden frescos en cada lectura
  // (?incluir=), para que su saldo no quede viejo. Los más recientes al final.
  const extrasRef = useRef<Map<string, User>>(new Map());
  // ⚠️ SEGURIDAD: NO se restaura ninguna sesión desde sessionStorage.
  // Antes se leía 'cuypay_admin_session' y se confiaba en ese JSON tal cual,
  // rol incluido. Cualquiera que pudiera escribir en sessionStorage (un XSS,
  // una extensión, o la propia consola del navegador) se volvía admin en la
  // interfaz sin contraseña, sin 2FA y sin CAPTCHA. El bypass que lo escribía
  // ya estaba desactivado, así que esto era superficie de ataque muerta.
  // La identidad SIEMPRE sale del JWT de Supabase.
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  // Recuperación de contraseña: cuando el usuario abre el enlace del correo
  // de "olvidé mi contraseña", Supabase dispara PASSWORD_RECOVERY. La app
  // muestra una pantalla para fijar la nueva clave.
  // Se detecta desde la URL, no solo desde el evento: el orden en que
  // Supabase dispara PASSWORD_RECOVERY y SIGNED_IN no está garantizado, y si
  // llega primero el segundo la sesión de recuperación entraba al panel. La
  // URL se lee al crear el cliente (lib/supabaseClient enlaceClave): cuando
  // este componente monta, el hash ya puede estar borrado.
  const abrioEnlaceClave = () => {
    try { return enlaceClave.abierto || /type=recovery/.test(window.location.hash || window.location.search); } catch { return false; }
  };
  // Desde el 22 dic no hay contraseñas: un enlace de recuperación viejo ya no
  // abre la pantalla de "contraseña nueva" (ver el manejador de sesión).
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(SOLO_GOOGLE_APPLE ? false : abrioEnlaceClave);
  // Ref para poder consultarlo dentro del listener sin depender del render.
  const recoveryRef = useRef<boolean>(abrioEnlaceClave());
  useEffect(() => { recoveryRef.current = isPasswordRecovery; }, [isPasswordRecovery]);
  // Start online immediately if Supabase is configured — avoids a flash of "Modo Offline"
  // while the first fetchData() is still in flight.
  const [isOnline, setIsOnline] = useState(isSupabaseConfigured);
  // A diferencia de isOnline (optimista, para no parpadear "Modo Offline"),
  // dataReady solo se pone en true cuando el primer fetchData() ya terminó
  // (con éxito o error) — así el panel puede mostrar "cargando" en vez de
  // "0" mientras la función de Supabase todavía está respondiendo.
  const [dataReady, setDataReady] = useState(!isSupabaseConfigured);

  // Only show loading spinner if there's actually a stored session to restore.
  // La sesión de admin (bypass) NO cuenta aquí: se restaura de forma síncrona
  // en el initializer de currentUser, así que no necesita el loader — si se
  // incluyera, se mostraría "Verificando sesión" pese a tener ya al admin
  // cargado (AdminEmpresasInner revisa isAuthLoading ANTES que currentUser).
  const hasStoredSession = isSupabaseConfigured && (() => {
    try {
      const hasSupabase = Object.keys(localStorage).some(k => k.startsWith('sb-') && k.endsWith('-auth-token'));
      // Detect OAuth redirect — code= (PKCE) or access_token= (implicit) in URL
      const href = window.location.href;
      const hasOAuthRedirect = (href.includes('code=') && href.includes('state=')) || href.includes('access_token=');
      return hasSupabase || hasOAuthRedirect;
    } catch { return false; }
  })();
  const [isAuthLoading, setIsAuthLoading] = useState(hasStoredSession);
  const [mfaPending, setMfaPending] = useState(false);
  // Paso 2 del ingreso: código enviado al correo del titular.
  const [emailStepPending, setEmailStepPending] = useState(false);
  // Cuenta bloqueada: la pantalla deja de pedir códigos. Seguir mostrando la
  // casilla invita a insistir sobre algo que ya no puede funcionar.
  const [accountLocked, setAccountLocked] = useState(false);
  // Paso de la llave física. Solo aparece si la cuenta tiene alguna registrada;
  // si no, el ingreso sigue con el código de la app, como siempre.
  const [passkeyPending, setPasskeyPending] = useState(false);
  // Cuántos pasos tiene este ingreso. Lo dice el servidor al mandar el código
  // del correo: decir "2 de 2" cuando todavía falta la llave es mentirle al
  // titular sobre dónde está parado.
  const [mfaPasos, setMfaPasos] = useState(2);
  const [pendingMFAProfile, setPendingMFAProfile] = useState<User | null>(null);
  // 'custom' = TOTP nuestro (raw_data.mfaEnabled, verifica vía mfa_verify);
  // 'native' = MFA de Supabase Auth (challenge/verify). Decide cómo verificar
  // el código en completeMFALogin.
  const [pendingMFAMode, setPendingMFAMode] = useState<'custom' | 'native'>('native');
  // Motivo real del fallo de verificación 2FA (para no mostrar siempre
  // "código incorrecto" cuando en realidad falló otra cosa).
  const [mfaErrorDetail, setMfaErrorDetail] = useState<string | null>(null);
  // Motivo REAL del fallo de ingreso. "Credenciales incorrectas" se mostraba
  // para todo — CAPTCHA rechazado, cuenta sin confirmar, red caída — y no
  // había forma de saber qué arreglar.
  const [loginErrorDetail, setLoginErrorDetail] = useState<string | null>(null);
  // El ref se lee AL INSTANTE. Con solo estado, quien llama leía el valor del
  // render anterior y el motivo salía un intento tarde — o no salía.
  const loginErrorRef = useRef<string | null>(null);
  const mfaErrorRef = useRef<string | null>(null);
  const setLoginError = (v: string | null) => { loginErrorRef.current = v; setLoginErrorDetail(v); };
  const setLoginError2 = (wrap: (t: string) => string, v: string) => setLoginError(wrap(v));
  const setMfaError2 = (v: string | null) => { mfaErrorRef.current = v; setMfaErrorDetail(v); };
  // Tracks when a local write is in progress so fetchData doesn't overwrite optimistic state
  const pendingWriteUntilRef = useRef<number>(0);
  // Ids de usuario que comparten el correo del usuario actual (por si hay
  // filas duplicadas con id distinto). Se llena desde el respaldo
  // gasfree/my_transactions y hace que los movimientos se muestren aunque
  // currentUser.id sea el id "equivocado" del duplicado.
  const emailUserIdsRef = useRef<string[]>([]);
  // Incremented on each explicit logout so any in-flight SIGNED_IN handler can abort
  const logoutCounterRef = useRef<number>(0);
  // Mirror of currentUser kept in a ref so fetchData can read the latest value
  // without being listed as a dependency (which would recreate the realtime channel)
  const currentUserRef = useRef<User | null>(null);
  currentUserRef.current = currentUser;
  // Unique per-session channel name avoids StrictMode double-invoke conflicts where
  // React tears down and re-creates the effect before Supabase finishes closing the channel.
  const channelNameRef = useRef(`db_sync_${Math.random().toString(36).slice(2, 8)}`);
  const lecturaEnCursoRef = useRef<Promise<void> | null>(null);
  const lecturaEnColaRef = useRef<Promise<void> | null>(null);
  const ultimaLecturaRef = useRef(0);
  const ultimaEdgeRef = useRef(0);

  // Seed admin on first run (offline mode)
  useEffect(() => {
    if (!isSupabaseConfigured) lsSeedAdmin();
  }, []);

  // Handle Supabase Auth state changes (Google OAuth redirect + session restore)
  useEffect(() => {
    if (!isSupabaseConfigured) return;

    // Se retiró la restauración de 'cuypay_admin_session' (ver arriba): la
    // sesión de admin sale del JWT, nunca de un JSON del navegador. Por si
    // quedó escrita de una versión anterior, se borra.
    try { sessionStorage.removeItem('cuypay_admin_session'); } catch { /* */ }

    // Safety net: never stay stuck on loading screen more than 5 seconds
    const timeout = setTimeout(() => setIsAuthLoading(false), 5000);

    // Debounce SIGNED_OUT to avoid false logouts during token refresh
    let signOutTimer: ReturnType<typeof setTimeout> | null = null;

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      try {
        // Solo Google o Apple (22 dic). Una sesión abierta de otra forma
        // —contraseña, enlace de recuperación, código o enlace al correo— se
        // cierra aquí mismo, en este navegador, y se dice por qué. Son las de
        // antes del cambio o las pedidas directo a Supabase con la llave
        // pública. El servidor tampoco las atiende (_shared/ingreso.ts). El
        // signOut va fuera del manejador: llamar a Auth desde adentro de
        // onAuthStateChange puede trabar el candado de supabase-js.
        if (SOLO_GOOGLE_APPLE && session?.user && (event === 'PASSWORD_RECOVERY' || sesionSinGoogleNiApple(session.access_token))) {
          recoveryRef.current = false; setIsPasswordRecovery(false);
          try { olvidarEnlaceClave(); } catch { /* */ }
          setLoginError(MSG_SOLO_GOOGLE_APPLE);
          setCurrentUser(null);
          setTimeout(() => { supabase.auth.signOut({ scope: 'local' }).catch(() => {}); }, 0);
          return;
        }
        // Enlace de recuperación de contraseña abierto → mostrar la pantalla
        // para fijar la nueva clave (no entrar directo al dashboard).
        if (event === 'PASSWORD_RECOVERY') { recoveryRef.current = true; setIsPasswordRecovery(true); return; }
        // ⚠️ SEGURIDAD: el enlace de "recuperar contraseña" crea una sesión
        // válida. Sin este corte, esa sesión entraba DIRECTO al panel — sin
        // contraseña, sin 2FA y sin código de correo. Quien tuviera acceso al
        // buzón entraba como admin. Una sesión de recuperación solo sirve para
        // fijar la clave nueva; después hay que iniciar sesión de verdad.
        if (recoveryRef.current && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) {
          if (session?.user) { setIsPasswordRecovery(true); return; }
          // Marca vieja de la pestaña sin sesión del enlace: se olvida.
          olvidarEnlaceClave(); recoveryRef.current = false; setIsPasswordRecovery(false);
        }
        if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') && session?.user) {
          // Cancel any pending sign-out
          if (signOutTimer) { clearTimeout(signOutTimer); signOutTimer = null; }

          // TOKEN_REFRESHED se dispara periódicamente (y al recuperar foco la
          // pestaña). NO cambia el perfil: si ya tenemos cargado a este mismo
          // usuario, no re-consultamos ni re-seteamos currentUser — eso evita
          // que la sección se "recargue/parpadee cada rato" (crear un nuevo
          // objeto currentUser re-renderiza todo el panel y re-dispara fetches).
          if (event === 'TOKEN_REFRESHED' && currentUserRef.current?.id === session.user.id) return;

          // Capture logout counter before any await — if it changes while we're async, a
          // logoutUser() was called intentionally and we must not re-set the user.
          const snapshotLogoutCount = logoutCounterRef.current;

          const { data: profileData } = await Promise.race([
            supabase.from('users').select('*').eq('id', session.user.id).single(),
            new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 5000)),
          ]) as any;

          // Abort if a logout happened while we were awaiting
          if (logoutCounterRef.current !== snapshotLogoutCount) return;

          let profile = profileData;

          if (profile) {
            // ⚠️ SECURITY: el auto-promote a role='admin' + kyc_status='approved'
            // se removió porque combinado con RLS abierta permitía que cualquier
            // usuario se autopromueva (security audit, finding #10). El admin
            // ahora se siembra UNA VEZ vía SQL/seed_admin_user.sql + el trigger
            // BEFORE UPDATE en 2026_security_hardening_rls.sql bloquea cambios
            // a role/kyc_status desde el cliente. Si el seed admin perdió su
            // rol, se restaura desde Supabase Dashboard, no desde el frontend.
            //
            // El rol es el de la fila en `users`, y solo ese. Antes, si
            // user_metadata.role (lo que se pidió al registrarse, quizá hace
            // años por otro flujo) no coincidía, el cliente intentaba cambiar
            // la fila —el guardia de la base lo revierte en silencio— y aun
            // así se quedaba con el rol de los metadatos EN LA SESIÓN. Una
            // empresa verificada con metadatos 'personal' entraba al portal
            // de Personas (veía "identificación pendiente" y podía activar
            // cosas ahí) y la guarda de portal la echaba de Empresas. Los
            // metadatos de Auth no deciden nada: se ignoran.
            // GATE 2FA: si la cuenta tiene 2FA custom activo y aún no se verificó
            // el código EN ESTA sesión, NO se entra — se deja pendiente el código.
            // (Antes este listener seteaba currentUser directo y saltaba el 2FA.)
            // La marca 'mfa_ok' vive en sessionStorage: sobrevive un refresco de la
            // pestaña pero NO una pestaña/navegador nuevo → ahí sí re-pide 2FA.
            // Cuenta RECIÉN creada con Google: el trigger de la base la crea
            // sin saber por qué portal se entró (quedaba como Operador aunque
            // se registrara por Empresas). El portal de la pista de Google
            // decide; el servidor solo lo acepta para una cuenta recién nacida.
            profile = await ajustarRolInicial(profile);
            profile = await aplicarDatosRegistro(profile);
            const mfaOn2 = !!(profile as any)?.raw_data?.mfaEnabled;
            let mfaOk = false; try { mfaOk = sessionStorage.getItem('mfa_ok') === '1'; } catch { /* */ }
            // La marca local no basta: la confirma el servidor contra la
            // sesión del JWT. Si dice que no, se vuelve a pedir el código.
            const habiaMarca2 = mfaOn2 && mfaOk;
            if (mfaOn2 && mfaOk) mfaOk = await serverSaysMfaVerified((profile as any).id);
            if (mfaOn2 && !mfaOk && event !== 'TOKEN_REFRESHED') {
              if (beginMfaFlow(mapSupabaseUser(profile), 'custom') && habiaMarca2) avisarReapertura();
              return;
            }
            setCurrentUser(mapSupabaseUser(profile));
          } else {
            // Check if a profile already exists with this email (e.g. email/password account)
            // ⚠️ CRÍTICO: distinguir "no existe" de "no pude confirmar (timeout)".
            // Antes, un timeout se trataba como "usuario nuevo" y creaba un
            // perfil con un id DISTINTO (el del auth) al de la fila real
            // (matcheada por correo) → los movimientos, que están bajo el id
            // real, quedaban filtrados fuera y "desaparecían" (típico en 4G).
            let existingByEmail: any = null;
            let lookupCompleted = false;
            try {
              const res: any = await Promise.race([
                supabase.from('users').select('*').eq('email', session.user.email!).single(),
                new Promise((resolve) => setTimeout(() => resolve('__timeout__'), 8000)),
              ]);
              if (res !== '__timeout__') { lookupCompleted = true; existingByEmail = res?.data ?? null; }
            } catch { lookupCompleted = false; }

            if (logoutCounterRef.current !== snapshotLogoutCount) return;

            if (existingByEmail) {
              // ⚠️ SECURITY: el auto-promote a role='admin' / kyc_status='approved'
              // se removió (security audit finding #10). Admin seed se hace UNA VEZ
              // por SQL; el trigger guard_users_sensitive_cols bloquea el cambio.
              const mfaOnE = !!(existingByEmail as any)?.raw_data?.mfaEnabled;
              let mfaOkE = false; try { mfaOkE = sessionStorage.getItem('mfa_ok') === '1'; } catch { /* */ }
              const habiaMarcaE = mfaOnE && mfaOkE;
              if (mfaOnE && mfaOkE) mfaOkE = await serverSaysMfaVerified((existingByEmail as any).id);
              if (mfaOnE && !mfaOkE && event !== 'TOKEN_REFRESHED') {
                if (beginMfaFlow(mapSupabaseUser(existingByEmail), 'custom') && habiaMarcaE) avisarReapertura();
                return;
              }
              setCurrentUser(mapSupabaseUser(existingByEmail));
            } else if (!lookupCompleted) {
              // No se confirmó si existe (timeout/red). NO crear perfil nuevo
              // (id distinto = movimientos "desaparecidos"). Se resuelve en el
              // próximo ciclo de auth o en el poll de fetchData.
              console.warn('[auth] lookup de perfil por correo no confirmó — no se crea perfil (evita duplicado con id distinto)');
              return;
            } else {
              // Truly new user — create profile
              const id = session.user.id;
              // Esta web es EXCLUSIVAMENTE el producto EMPRESAS (el personal
              // vive en la app móvil, en otra base). Toda cuenta nueva que se
              // cree aquí es business. Nunca admin: ese rol no lo decide el
              // cliente por un correo, lo pone el servidor o la base.
              //
              // Antes se deducía el rol de user_metadata y de "pistas" en
              // localStorage (cuypay_oauth_role / cuypay_register_role). Con
              // Google (OAuth) Google NO manda nuestro rol, así que se caía a
              // esas pistas, y una pista VIEJA de 'personal' (de haber tocado
              // antes el flujo de la app personal) creaba la cuenta como
              // 'personal' aunque el registro fuera por Empresas — luego no
              // salía en el admin y mostraba KYC. Se ignoran esas pistas y se
              // fuerza business para que no vuelva a pasar.
              //
              // Desde que Personas entra por la web, la pista de Google SÍ
              // se lee, pero solo si se puso para ESTE intento (menos de 15
              // minutos) y solo para 'personal'. Una pista vieja no cuenta.
              let pendingRole: 'business' | 'personal' = 'business';
              try {
                const pista = JSON.parse(localStorage.getItem('cuypay_oauth_role') || 'null');
                // Contabilidad crea la cuenta del contador como Persona, igual que
                // su registro por correo: no es una empresa ni tiene saldo propio.
                if ((pista?.role === 'personal' || pista?.role === 'contador') && Date.now() - Number(pista.at || 0) < 15 * 60_000) pendingRole = 'personal';
                // Registro por correo desde Personas: la marca la pone
                // registerUser justo antes del signUp y la quita al insertar
                // la fila. Si este listener llega primero, respeta el portal.
                if (localStorage.getItem('cuypay_register_role') === 'personal') pendingRole = 'personal';
              } catch { /* pista ilegible: business */ }
              localStorage.removeItem('cuypay_oauth_role');
              localStorage.removeItem('cuypay_register_role');
              const newProfile = {
                id,
                email: session.user.email!,
                full_name: session.user.user_metadata?.full_name
                  || session.user.email!.split('@')[0],
                role: pendingRole,
                balances: { USD: 0, COP: 0, CLP: 0, MXN: 0, PEN: 0 },
                kyc_status: 'pending',
                raw_data: { notifications: [], ownReferralCode: id.slice(-6).toUpperCase() },
              };
              await supabase.from('users').insert(newProfile);
              if (logoutCounterRef.current !== snapshotLogoutCount) return;
              setCurrentUser(mapSupabaseUser(await aplicarDatosRegistro(newProfile)));
            }
          }
        } else if (event === 'SIGNED_OUT') {
          // Debounce: wait before logging out — token refresh fires SIGNED_OUT then SIGNED_IN
          signOutTimer = setTimeout(() => {
            sessionStorage.removeItem('cuypay_admin_session');
            if (currentUserRef.current) anotarCierre('Supabase avisó SIGNED_OUT (la sesión de acceso se cerró o venció)');
            setCurrentUser(null);
          }, 500);
        }
      } catch (e) {
        console.error('Auth state change error:', e);
      } finally {
        clearTimeout(timeout);
        setIsAuthLoading(false);
      }
    });

    return () => {
      clearTimeout(timeout);
      if (signOutTimer) clearTimeout(signOutTimer);
      subscription.unsubscribe();
    };
  }, []);

  const fetchDataReal = useCallback(async () => {
    if (!isSupabaseConfigured) {
      const localUsers = lsGetUsers();
      const localTxs = lsGetTransactions();
      setUsers(localUsers);
      setTransactions(localTxs.sort(((a:any,b:any)=> (new Date(b.createdAt??b.created_at??b.date??0).getTime()||0) - (new Date(a.createdAt??a.created_at??a.date??0).getTime()||0)) as any));
      const cu = currentUserRef.current;
      if (cu) {
        const fresh = localUsers.find(x => x.id === cu.id);
        if (fresh && JSON.stringify(fresh) !== JSON.stringify(cu)) setCurrentUser(fresh);
      }
      return;
    }

    setIsOnline(true);
    try {
      const cu = currentUserRef.current;
      // Sin sesión no hay nada propio que leer. Antes se consultaba igual
      // —users y transactions con un id VACÍO— en cada vuelta del refresco:
      // la página de inicio de un visitante hacía peticiones inútiles.
      if (!cu?.id) return;

      // Admin path: call the 'admin-data' edge function which uses the service-role key
      // server-side — this bypasses RLS without any SQL migration required.
      // Admin-bypass sessions (no real Supabase JWT) use a shared secret header instead.
      if (cu?.role === 'admin') {
        try {
          const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
          const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
          const authHeader = `Bearer ${getStoredToken() ?? SKEY}`;
          const abortCtl = new AbortController();
          const abortTimer = setTimeout(() => abortCtl.abort(), 20000);
          const incluir = Array.from(extrasRef.current.keys()).slice(-150).join(',');
          const fnResult = await fetch(`${SURL}/functions/v1/admin-data${incluir ? `?incluir=${encodeURIComponent(incluir)}` : ''}`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json', 'apikey': SKEY, 'Authorization': authHeader },
            signal: abortCtl.signal,
          }).then(async r => {
            const text = await r.text().catch(() => '');
            try { const data = JSON.parse(text); return r.ok ? { data, error: null } : { data: null, error: data }; }
            catch { return { data: null, error: text }; }
          }).finally(() => clearTimeout(abortTimer)) as any;
          const { data: fnData, error: fnErr } = fnResult;
          if (!fnErr && Array.isArray(fnData?.users)) {
            const delServidor = (fnData.users as any[]).map(mapSupabaseUser);
            // Los que el panel tiene abiertos vinieron frescos (?incluir=):
            // se actualizan; los que no vinieron se conservan como estaban.
            const vinieron = new Set(delServidor.map((u: any) => u.id));
            for (const u of delServidor) if (extrasRef.current.has(u.id)) extrasRef.current.set(u.id, u);
            const mappedUsers = [...delServidor, ...(Array.from(extrasRef.current.values()) as User[]).filter(u => !vinieron.has(u.id))];
            if (fnData.resumenUsuarios && typeof fnData.resumenUsuarios === 'object') setResumenUsuarios(fnData.resumenUsuarios as ResumenUsuarios);
            if (fnData.obligaciones && typeof fnData.obligaciones === 'object') setObligaciones({ valor: fnData.obligaciones, parcial: fnData.obligacionesParciales === true });
            // Si hay un guardado optimista reciente (ej. admin activando OTC de OTRO
            // cliente vía updateUserProfile), este poll puede llegar ANTES de que ese
            // guardado se refleje en la DB y pisarlo con el valor viejo — el toggle
            // "se revierte solo" aunque sí se guardó bien. Mientras el guard esté
            // activo, conservamos la versión optimista ya en memoria para cualquier
            // usuario que la tenga, en vez de reemplazar todo el arreglo a ciegas.
            if (Date.now() > pendingWriteUntilRef.current) {
              setUsers(mappedUsers);
            } else {
              setUsers(prevUsers => mappedUsers.map((mu: any) => {
                const optimistic = prevUsers.find(p => p.id === mu.id);
                return optimistic ?? mu;
              }));
            }
            if (Date.now() > pendingWriteUntilRef.current) {
              const fresh = mappedUsers.find((x: any) => x.id === cu.id);
              if (fresh && JSON.stringify(fresh) !== JSON.stringify(cu)) setCurrentUser(fresh);
            }
            let mappedTxForCache: any[] | null = null;
            if (Array.isArray(fnData.transactions) && fnData.transactions.length) {
              const mappedTx = (fnData.transactions as any[]).map((t: any) => ({
                id: t.id, userId: t.user_id, type: t.type,
                amount: Number(t.amount), currency: t.currency, status: t.status,
                ...t.raw_data,
                // La fecha de la base. No se copiaba: solo tenían fecha los
                // movimientos que la traían en raw_data, y los envíos ACH
                // salían en Fallos con "—", ordenados como si fueran los más
                // viejos (19 nov). Va después de raw_data para que mande la
                // columna.
                createdAt: t.created_at ?? t.raw_data?.createdAt ?? t.raw_data?.date,
              }));
              const sortedTx = mappedTx.sort(((a:any,b:any)=> (new Date(b.createdAt??b.created_at??b.date??0).getTime()||0) - (new Date(a.createdAt??a.created_at??a.date??0).getTime()||0)));
              setTransactions(sortedTx);
              mappedTxForCache = sortedTx;
            }
            // Caché del admin: guardar los últimos datos para HIDRATAR AL
            // INSTANTE en la próxima carga. Tras cada deploy la edge function
            // arranca en frío y tarda varios segundos; sin caché el panel se
            // quedaba en 0 ("no carga nada") hasta que respondía. Con esto se
            // muestran los últimos datos conocidos y se refresca en segundo
            // plano. Escrituras protegidas por si se pasa la cuota.
            // Los USUARIOS ya no se guardan en el navegador: es la lista
            // completa de clientes con sus datos personales, y quedaba en el
            // equipo del admin aunque cerrara sesión mal o se lo robaran. Se
            // borra la copia vieja si existe. Los movimientos sí (puente).
            try { localStorage.removeItem('cuypay_admin_users'); } catch { /* sin almacenamiento */ }
            try { if (mappedTxForCache) localStorage.setItem('cuypay_admin_tx', JSON.stringify(mappedTxForCache.slice(0, 200))); } catch { /* quota */ }
            setSyncError(null);
            return; // Edge function succeeded — no need for fallback
          }
          if (fnErr) console.warn('[fetchData] admin-data edge fn error:', fnErr);
        } catch (fnEx: any) {
          if (fnEx?.message !== 'fn_timeout') console.warn('[fetchData] admin-data edge fn threw:', fnEx?.message);
          // Fall through to RPC / direct SELECT fallback below
        }
      }

      // SEGURIDAD: el cliente NO admin ya NO descarga toda la base (eso fugaba
      // totpSecret/PII de todos y alimentaba varios ataques). Lee SOLO su
      // propia fila y sus propias transacciones. Los admins sí traen todo, pero
      // por la vía del edge admin-data (service-role) de más arriba; si esa
      // falla, este respaldo directo depende de la RLS (is_any_admin les da
      // acceso total; a un cliente, solo lo suyo).
      const isAdminCaller = (cu as any)?.role === 'admin';
      let directUsers: any, directTx: any;
      if (isAdminCaller) {
        // NO se consulta directo. Este respaldo existía para que el panel no
        // quedara vacío cuando la edge function arranca en frío, pero traía
        // TODO sin filtrar: un miembro con acceso a un solo país podía hacer
        // fallar la función (la pestaña de red del navegador alcanza) y
        // quedarse con la base entera. Un filtro que se esquiva apagando algo
        // no es un filtro.
        //
        // Sin respaldo, lo que pasa es que el panel muestra lo último en caché
        // y avisa. Es peor de usar y es lo correcto: entre mostrar de menos y
        // mostrar lo que no corresponde, se muestra de menos.
        console.warn('[fetchData] admin-data no respondió; no se consulta directo para no saltear el filtro por país');
        // Se DICE que los datos estan viejos. Mostrarlos en silencio es lo que
        // hizo que el panel y el cliente afirmaran cosas distintas del mismo
        // movimiento durante horas.
        setSyncError({ at: Date.now(), motivo: 'El servicio de datos del panel no respondió.' });
        return;
      } else {
        directUsers = await supabase.from('users').select('*').eq('id', cu?.id ?? '');
        // Los 1.000 más NUEVOS, en orden. Sin orden ni tope, PostgREST corta en
        // 1.000 filas cualesquiera: a una empresa con más movimientos se le
        // podían quedar afuera justo los de hoy.
        directTx = await supabase.from('transactions').select('*').eq('user_id', cu?.id ?? '').order('created_at', { ascending: false }).limit(1000);
      }
      if (directUsers.error) console.warn('[fetchData] direct users SELECT error:', directUsers.error.code, directUsers.error.message);
      if (directTx.error) console.warn('[fetchData] direct tx SELECT error:', directTx.error.code, directTx.error.message);
      const usersData = directUsers.data;
      const txData = directTx.data;

      if (usersData) {
        const mapped = (usersData as any[]).map(mapSupabaseUser);
        setUsers(mapped);
        if (cu && Date.now() > pendingWriteUntilRef.current) {
          const fresh = mapped.find(x => x.id === cu.id);
          if (fresh && JSON.stringify(fresh) !== JSON.stringify(cu)) setCurrentUser(fresh);
        }
      }
      // Orden por fecha, no por id: los ids de transactions son uuid — la
      // resta b.id - a.id da NaN y el sort no ordenaba nada.
      const txTime = (t: any) => new Date(t.createdAt ?? t.created_at ?? t.date ?? 0).getTime() || 0;
      // Normaliza estados a los canónicos de la app. El panel Personas escribe
      // 'approved'/'rejected' (y variantes en inglés) que ninguna vista del
      // cliente entiende → se mapean a Completado/Rechazado; los demás se
      // dejan tal cual (Completado, Procesando, Pendiente, Rechazado, Fallido).
      const normStatus = (s: any): string => {
        const v = String(s ?? '').toLowerCase();
        if (['approved', 'completed', 'success', 'confirmed', 'paid', 'settled', 'aprobada', 'aprobado'].includes(v)) return 'Completado';
        if (['rejected', 'cancelled', 'canceled', 'failed', 'denied', 'rechazada'].includes(v)) return 'Rechazado';
        if (['processing', 'procesando'].includes(v)) return 'Procesando';
        if (['pending', 'pendiente'].includes(v)) return 'Pendiente';
        return String(s ?? '');
      };
      const mapTx = (arr: any[]) => (arr as any[]).map(t => ({
        id: t.id, userId: t.user_id, type: t.type,
        amount: Number(t.amount), currency: t.currency, status: normStatus(t.status),
        createdAt: t.created_at ?? t.raw_data?.createdAt,
        // raw_data se aplana para acceso plano, PERO se conserva bajo su clave
        // para las vistas que lo leen anidado (motivo de fallo, explorer…).
        raw_data: t.raw_data ?? {},
        ...t.raw_data,
      })).sort((a: any, b: any) => txTime(b) - txTime(a));

      // ── Lectura de movimientos del propio usuario vía la edge 'gasfree'
      //    (service role) — no depende del RPC, del caché de PostgREST, ni
      //    de la RLS/sesión. Se guarda aparte y solo se USA si trae datos:
      //    NUNCA pisa con vacío lo que sí trajo el RPC/SELECT.
      //    Se REINTENTA hasta 3 veces con timeout: en 4G la petición a veces
      //    no conecta y sin reintento los movimientos quedaban vacíos aunque
      //    existan. ────────────────────────────────────────────────────────
      // ── SE PINTA LO QUE YA HAY, Y LA EDGE SE SUMA DESPUÉS ────────────────
      // Antes esto era secuencial y bloqueante: el SELECT directo ya tenía los
      // movimientos, pero no se mostraba NADA hasta que terminara también la
      // lectura por la edge — hasta 3 intentos de 12 s con esperas en medio,
      // casi 38 segundos en el peor caso. En una red mala la cuenta se veía
      // vacía todo ese rato con los datos ya en memoria. Eso era la demora.
      const rpcTxs = txData?.length ? mapTx(txData) : [];
      const pintar = (lista: any[]) => {
        if (!lista.length) return;
        const orden = lista.slice().sort((a: any, b: any) => txTime(b) - txTime(a));
        setTransactions(orden);
        // Caché local por usuario: la próxima vez los movimientos se ven al
        // instante aunque la red falle (se refrescan en segundo plano).
        if (cu?.id) { try { localStorage.setItem(`cuypay_tx_${cu.id}`, JSON.stringify(orden.slice(0, 200))); } catch { /* quota */ } }
      };
      pintar(rpcTxs);

      let edgeTxs: any[] = [];
      let edgeDebug: any = null;
      // La lectura por la edge (ids hermanos, estado más fresco) es una
      // función del servidor: en cada vuelta era una invocación por cliente
      // conectado, y con miles conectados eso se cobra. Se pide al entrar y
      // después cada 5 minutos, salvo que el SELECT directo no haya traído
      // nada (lo nuevo ya lo avisa el tiempo real).
      const tocaEdge = !rpcTxs.length || Date.now() - ultimaEdgeRef.current > 300_000;
      if (cu?.id && tocaEdge) {
        ultimaEdgeRef.current = Date.now();
        const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
        const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
        const tok = getStoredToken();
        // Si ya hay movimientos en pantalla, se intenta UNA vez y con menos
        // espera: la edge aporta los ids hermanos y el estado más fresco, no lo
        // básico. Los reintentos largos solo valen cuando no hay nada que
        // mostrar — ahí sí conviene insistir antes que dejar la cuenta vacía.
        const intentos = rpcTxs.length ? 1 : 3;
        const msLimite = rpcTxs.length ? 6000 : 12000;
        for (let attempt = 0; attempt < intentos && edgeTxs.length === 0; attempt++) {
          try {
            const ctl = new AbortController();
            const t = setTimeout(() => ctl.abort(), msLimite);
            const r = await fetch(`${SURL}/functions/v1/gasfree`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: `Bearer ${tok ?? SKEY}` },
              body: JSON.stringify({ action: 'my_transactions', userId: cu.id }),
              signal: ctl.signal,
            }).then(res => res.json()).catch((e) => ({ fetchError: String(e?.message ?? e) }));
            clearTimeout(t);
            edgeDebug = { count: Array.isArray(r?.transactions) ? r.transactions.length : null, ids: r?.ids ?? null, error: r?.error ?? r?.queryError ?? r?.fetchError ?? null };
            if (Array.isArray(r?.ids) && r.ids.length) emailUserIdsRef.current = r.ids;
            if (Array.isArray(r?.transactions) && r.transactions.length) { edgeTxs = mapTx(r.transactions); break; }
          } catch { /* reintenta */ }
          if (edgeTxs.length === 0 && attempt < intentos - 1) await new Promise(res => setTimeout(res, 800));
        }
      }

      // Se usa la fuente que SÍ trajo datos (edge preferida, si no el RPC/SELECT).
      // Solo se escribe si hay algo — así una lectura vacía nunca borra la lista.
      // Orden por FECHA (desc), no por id: los ids son uuid aleatorios, así que
      // sin esto "Movimientos recientes" mostraba cualquier orden y un depósito
      // nuevo podía no salir arriba (o parecer que "no está").
      // ⚠️ Las dos fuentes se UNEN, no se eligen. Antes era `edgeTxs.length ?
      // edgeTxs : rpcTxs`: la que trajera algo TAPABA por completo a la otra,
      // y las dos ven cosas distintas —
      //   · el SELECT directo trae solo user_id = el id del perfil;
      //   · la edge resuelve además los ids HERMANOS (una misma persona puede
      //     tener el perfil bajo un id y la sesión bajo otro), pero corta en
      //     500 y depende de una petición que en 4G a veces no conecta.
      // Con el o-uno-o-el-otro, un movimiento que solo veía una de las dos
      // simplemente no existía para el cliente. Eso es lo que hacía que a unos
      // usuarios "no se les actualizaran los movimientos" y a otros sí.
      const porId = new Map<string, any>();
      for (const t of rpcTxs) porId.set(String(t.id), t);
      for (const t of edgeTxs) porId.set(String(t.id), t);   // la edge pisa: trae el estado más fresco
      const finalTxs = Array.from(porId.values())
        .sort((a: any, b: any) => txTime(b) - txTime(a));
      if (finalTxs.length) {
        // Segundo pintado: ahora con lo que aportó la edge unido a lo del
        // SELECT. Si la edge no trajo nada, esto repinta lo mismo y no se nota.
        pintar(finalTxs);
      } else if (cu?.id) {
        // Diagnóstico visible: si TODAS las fuentes vinieron vacías, guardar
        // el porqué para mostrarlo en la pantalla de Movimientos (en móvil no
        // hay consola). count=0 sin error ⇒ la base de verdad no tiene filas
        // para este usuario (los inserts fallaron o fueron a otro id).
        try {
          localStorage.setItem('lincoin_tx_debug', JSON.stringify({
            at: new Date().toISOString(), userId: cu.id,
            edge: edgeDebug,
            // 'txRpc' ya no existe (esa vía se reemplazó por el SELECT directo);
            // referenciarlo lanzaba un ReferenceError que el catch de abajo se
            // tragaba, así que el diagnóstico NUNCA se guardaba.
            directErr: directTx.error?.message ?? null, directCount: Array.isArray(directTx.data) ? directTx.data.length : null,
          }));
        } catch { /* quota */ }
      }
    } catch (e) { console.error('DB Fetch Error', e); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // UNA lectura a la vez. En una red lenta cada vuelta tardaba más de 10 s y
  // se encimaban: tres, cuatro lecturas completas en paralelo peleándose por
  // la misma conexión — eso es lo que se sentía como "todo lento". Si llega
  // un pedido mientras otra corre, se encola UNO solo y corre al terminar;
  // así lo que se pide después de una operación siempre trae lo nuevo.
  const fetchData = useCallback((): Promise<void> => {
    if (!lecturaEnCursoRef.current) {
      const p: Promise<void> = fetchDataReal().finally(() => {
        if (lecturaEnCursoRef.current === p) lecturaEnCursoRef.current = null;
        ultimaLecturaRef.current = Date.now();
      });
      lecturaEnCursoRef.current = p;
      return p;
    }
    if (!lecturaEnColaRef.current) {
      lecturaEnColaRef.current = lecturaEnCursoRef.current.catch(() => {}).then(() => {
        lecturaEnColaRef.current = null;
        return fetchData();
      });
    }
    return lecturaEnColaRef.current;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchDataReal]);

  // Apenas se identifica el usuario (o cambia): (1) hidratar movimientos del
  // caché local para que se vean AL INSTANTE aunque la red falle, y (2)
  // refrescar de inmediato desde el servidor (sin esperar el poll de 10s).
  useEffect(() => {
    if (!currentUser?.id) return;
    try {
      if (currentUser.role === 'admin') {
        // Admin: hidratar usuarios + movimientos desde el caché para que el
        // panel NO se quede en 0 mientras la edge function (fría tras deploy)
        // responde. Solo se usa como puente: el fetchData de abajo lo refresca.
        try { localStorage.removeItem('cuypay_admin_users'); } catch { /* sin almacenamiento */ }
        const ct = localStorage.getItem('cuypay_admin_tx');
        if (ct) { const arr = JSON.parse(ct); if (Array.isArray(arr) && arr.length) setTransactions(prev => prev.length ? prev : arr); }
      } else {
        const cached = localStorage.getItem(`cuypay_tx_${currentUser.id}`);
        if (cached) {
          const arr = JSON.parse(cached);
          if (Array.isArray(arr) && arr.length) {
            setTransactions(prev => prev.length ? prev : arr);
          }
        }
      }
    } catch { /* sin caché */ }
    fetchData();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id]);

  useEffect(() => {
    fetchData().finally(() => setDataReady(true));
    // Salvavidas: si fetchData se cuelga (una consulta que nunca resuelve por
    // red intermitente), el panel se quedaba en "Conectando…" para siempre.
    // A los 9 s se libera la UI igual (mostrará lo que haya cargado y seguirá
    // reintentando con el poll/realtime).
    const readyGuard = setTimeout(() => setDataReady(true), 9000);
    return () => clearTimeout(readyGuard);
  }, [fetchData]);

  // Refresco y tiempo real: SOLO con alguien adentro y con la pestaña a la
  // vista. Antes corría también para el visitante de la página de inicio y
  // con la pestaña en segundo plano. Al volver a la pestaña se refresca ya.
  const hayUsuario = !!currentUser?.id;
  const esAdminUsuario = currentUser?.role === 'admin';
  useEffect(() => {
    if (!isSupabaseConfigured || !hayUsuario) return;
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    // Admin: cada 30 s, y el tiempo real avisa lo urgente. Un cliente lee
    // solo lo suyo y el tiempo real (filtrado a SUS filas, abajo) le avisa
    // al instante de lo que le llega: la vuelta periódica es solo la red de
    // seguridad, cada 30 s. Cada 10 s eran, con miles de clientes
    // conectados, cientos de lecturas por segundo contra la base.
    const cada = 30000;
    const interval = setInterval(() => {
      if (!visible() || lecturaEnCursoRef.current) return;
      if (Date.now() - ultimaLecturaRef.current < cada - 1000) return;
      fetchData();
    }, 5000);
    const alVolver = () => { if (visible() && Date.now() - ultimaLecturaRef.current > 3000) fetchData(); };
    document.addEventListener('visibilitychange', alVolver);
    // Debounce realtime: coalesce rapid-fire events into a single fetchData call (500ms)
    // This prevents web+mobile sessions from conflicting when both receive the same event burst
    //
    // El admin recibe los cambios de TODA la plataforma: con muchos clientes
    // eso es un evento cada pocos segundos, y releer el panel con cada uno lo
    // dejaba leyendo sin parar. Se relee como mucho cada 10 s.
    let realtimeTimer: ReturnType<typeof setTimeout> | null = null;
    const debouncedFetch = () => {
      if (realtimeTimer) clearTimeout(realtimeTimer);
      const espera = esAdminUsuario ? Math.max(500, 10000 - (Date.now() - ultimaLecturaRef.current)) : 500;
      realtimeTimer = setTimeout(() => { realtimeTimer = null; fetchData(); }, espera);
    };
    // Un cliente se suscribe SOLO a sus filas. Sin filtro, el servidor de
    // tiempo real evalúa cada cambio de la plataforma contra cada cliente
    // conectado (su RLS, uno por uno): con miles conectados, cada movimiento
    // de cualquiera costaba miles de chequeos.
    const miId = currentUserRef.current?.id ?? '';
    const filtroUsuarios = esAdminUsuario ? {} : { filter: `id=eq.${miId}` };
    const filtroMovs = esAdminUsuario ? {} : { filter: `user_id=eq.${miId}` };
    const channel = supabase.channel(channelNameRef.current)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'users', ...filtroUsuarios }, debouncedFetch)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions', ...filtroMovs }, debouncedFetch)
      .subscribe();

    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', alVolver); if (realtimeTimer) clearTimeout(realtimeTimer); supabase.removeChannel(channel); };
  }, [fetchData, hayUsuario, esAdminUsuario, currentUser?.id]);

  // Facturas al día: con la cuenta de una EMPRESA abierta (cualquier
  // pantalla), se le pide a facturación que emita lo que quedó atrasado —
  // operaciones sin comprobante o comprobantes sin factura. Al entrar y cada
  // 10 min con la pestaña a la vista. Si la empresa no tiene la facturación
  // activa, el servidor responde al instante y no hace nada.
  const esEmpresaUsuario = currentUser?.role === 'business';
  useEffect(() => {
    if (!isSupabaseConfigured || !hayUsuario || !esEmpresaUsuario) return;
    const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
    const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
    const pedir = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const tok = getStoredToken();
      if (!tok) return;
      fetch(`${SURL}/functions/v1/facturacion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ action: 'al_dia' }),
        signal: AbortSignal.timeout(20000),
      }).catch(() => { /* lo retoma la próxima vuelta */ });
    };
    const primera = setTimeout(pedir, 8000);   // después de la carga, no compitiendo con ella
    const cada = setInterval(pedir, 10 * 60_000);
    return () => { clearTimeout(primera); clearInterval(cada); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hayUsuario, esEmpresaUsuario]);

  // --- STORAGE HELPERS ---

  // Returns stored Supabase JWT from localStorage, or null if no session.
  // Never returns the anon key — the apikey header handles anon auth separately.
  const getStoredToken = (): string | null => {
    try {
      // Primero la sesión de ESTE proyecto. Con la primera clave 'sb-…' que
      // apareciera, un navegador con la sesión guardada de otro proyecto
      // (uno anterior, uno de pruebas) mandaba ese token y el servidor
      // respondía "no autorizado" sin que la pantalla dijera nada.
      const propia = claveSesionProyecto(SUPABASE_URL_FOR_FN);
      const k = (propia && localStorage.getItem(propia) != null)
        ? propia
        : Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
      if (k) { const d = JSON.parse(localStorage.getItem(k) || '{}'); if (d.access_token) return d.access_token; }
    } catch {}
    return null;
  };

  // Registra un INGRESO de admin (durable, con IP server-side) tras un login
  // exitoso. Best-effort: nunca bloquea ni rompe el login si falla.
  const logAdminLogin = (u: any) => {
    try {
      if (!u || u.role !== 'admin' || !SUPABASE_URL_FOR_FN) return;
      const token = getStoredToken();
      fetch(`${SUPABASE_URL_FOR_FN}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_FOR_FN, Authorization: token ? `Bearer ${token}` : `Bearer ${SUPABASE_ANON_FOR_FN}` },
        body: JSON.stringify({ action: 'log_login' }),
      }).catch(() => {});
    } catch { /* nunca rompe el login */ }
  };

  // ── Aviso de ingreso, para TODAS las cuentas ───────────────────────────
  // Apenas la sesión queda abierta de verdad —cliente o admin—, se le avisa
  // al titular por correo desde dónde se abrió. No impide nada por sí solo;
  // lo que hace es que un ingreso ajeno se note el mismo día, en vez de
  // descubrirse semanas después revisando movimientos.
  //
  // Va en un efecto sobre currentUser y no repartido por cada camino de
  // ingreso (contraseña, Google, 2FA, admin) porque esos son cinco sitios y
  // ya me pasó olvidarme de dos. El servidor manda UNO POR SESIÓN, así que
  // restaurar la sesión al recargar no vuelve a avisar: el id de sesión es
  // el mismo. Entrar desde otro dispositivo sí genera aviso.
  const avisoIngresoRef = useRef<string | null>(null);
  useEffect(() => {
    const uid = currentUser?.id;
    if (!uid || !SUPABASE_URL_FOR_FN) return;
    if (avisoIngresoRef.current === uid) return;
    const token = getStoredToken();
    if (!token) return;            // sin JWT el servidor no puede identificar la sesión
    avisoIngresoRef.current = uid;
    fetch(`${SUPABASE_URL_FOR_FN}/functions/v1/admin-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_FOR_FN, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'notify_login', userId: uid }),
    }).catch(() => { /* el aviso nunca puede estorbar el ingreso */ });

    // (Aquí se daba de alta a la cuenta en Kumplo en cada ingreso. Kumplo se
    // retiró de Lincoin el 2026-10-30: el AML lo hace Sarblock.)
  }, [currentUser?.id]);

  // ¿El SERVIDOR reconoce esta sesión como verificada con 2FA? La marca
  // 'mfa_ok' de sessionStorage se puede escribir a mano desde la consola del
  // navegador, así que sirve para evitar un parpadeo, no para decidir. Ante
  // la duda (red caída, respuesta rara) se responde NO: se vuelve a pedir el
  // código, que es el lado seguro del error.
  // Por qué el servidor dijo que esta sesión NO pasó el 2FA (si lo dijo). Lo
  // usa el gate del listener para explicarlo en pantalla al volver a pedir el
  // código, en vez de reabrirla en silencio.
  const motivoMfaRef = useRef<string | null>(null);
  const serverSaysMfaVerified = async (userId: string): Promise<boolean> => {
    motivoMfaRef.current = null;
    try {
      if (!SUPABASE_URL_FOR_FN) { motivoMfaRef.current = 'sin servidor'; return false; }
      const token = getStoredToken();
      if (!token) { motivoMfaRef.current = 'la sesión no tiene token'; return false; }
      const r = await Promise.race([
        fetch(`${SUPABASE_URL_FOR_FN}/functions/v1/admin-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_FOR_FN, Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: 'mfa_session_ok', userId }),
        }).then(x => x.json()),
        new Promise<any>(resolve => setTimeout(() => resolve(null), 5000)),
      ]);
      const ok = r?.ok === true && r?.verified === true;
      if (!ok) motivoMfaRef.current = r == null ? 'el servidor no respondió a tiempo' : String(r?.motivo ?? r?.error ?? 'sin motivo');
      return ok;
    } catch { motivoMfaRef.current = 'no se pudo consultar'; return false; }
  };
  // La pestaña ya había pasado el 2FA (marca 'mfa_ok') y aun así el servidor
  // dice que ESTA sesión no: se vuelve a pedir el código, pero diciéndolo.
  // Antes se reabría en silencio con el código anterior todavía escrito, que
  // se reenviaba solo y volvía "código ya utilizado": la persona veía "código
  // incorrecto" justo después de haberlo puesto bien.
  // El motivo técnico va a la consola (y el servidor lo deja en su
  // auditoría); al cliente se le dice qué hacer, no el error interno.
  const avisarReapertura = () => {
    try { console.warn('[lincoin] 2FA reabierto:', motivoMfaRef.current ?? 'la sesión cambió'); } catch { /* */ }
    setMfaError2('Por seguridad, confirma otra vez: espera un código NUEVO en tu app e ingrésalo.');
  };

  // Deja constancia de un intento de ingreso FALLIDO. El servidor le pone la
  // IP y la ubicación aproximada, cuenta los fallos de esa IP y la bloquea al
  // tercero en una hora. Nunca rompe ni demora el login: es fire-and-forget.
  const logFailedLogin = (email: string, reason: string) => {
    try {
      if (!SUPABASE_URL_FOR_FN) return;
      fetch(`${SUPABASE_URL_FOR_FN}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_FOR_FN, Authorization: `Bearer ${SUPABASE_ANON_FOR_FN}` },
        body: JSON.stringify({ action: 'log_failed_login', email, reason }),
      }).catch(() => {});
    } catch { /* nunca rompe el login */ }
  };

  // PBKDF2 password hash using Web Crypto — fallback when Supabase Auth is misconfigured
  const hashPassword = async (password: string, salt: string): Promise<string> => {
    try {
      const enc = new TextEncoder();
      const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' },
        keyMaterial, 256
      );
      return Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch { return ''; }
  };

  // `conRol`: solo cuando quien guarda pidió EXPLÍCITAMENTE cambiar el rol
  // (la edición de cliente del admin). En cualquier otro guardado el rol NO
  // viaja: la sesión puede tenerlo mal en memoria (una empresa que entró con
  // el rol equivocado) y mandarlo la convertía en Persona en la base.
  // `conSaldos`: el saldo SOLO viaja cuando este guardado es para cambiarlo a
  // propósito. Antes viajaba SIEMPRE: aprobar el KYC de un cliente, bloquearlo
  // o cambiarle el nombre desde el admin reescribía su saldo con la copia que
  // el panel tenía en memoria — si al cliente le habían debitado un envío
  // después del último refresco, el envío volvía a su saldo.
  const saveUser = async (u: User, conRol = false, conSaldos = false) => {
    if (!isSupabaseConfigured) { lsUpsertUser(u); fetchData(); return; }
    const {
      id, email, role: rolMemoria, name, balances, kycStatus, password: _pw,
      firstName, lastName, birthDate, nationality, profession,
      docType, docNumber, countryOfIssue,
      country, city, address, zipCode,
      companyName, companyCountry, companyCity, companyAddress,
      taxId, taxIdType,
      repLegalName, repFirstName, repLastName, repDob, repNationality,
      repDocType, repDocNumber, repDocCountry, isPep,
      documents,
      ...rest
    } = u;
    const rolCampo = conRol ? { role: rolMemoria } : {};

    // Keepalive PATCH — fires immediately and survives page reload / tab close on mobile
    // Uses token from localStorage (synchronous) so it never hangs
    const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
    const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
    const token = getStoredToken();
    if (conSaldos) {
      fetch(`${SURL}/rest/v1/users?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          'apikey': SKEY,
          // Only send Authorization if we have a real JWT; anon key is NOT a valid Bearer token
          ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify({ balances }),
      }).catch(() => {});
    }

    // Split balances into fiat (balances col) and crypto (crypto_balances col)
    const fiatBalances: Record<string, number> = {};
    const cryptoBalances: Record<string, number> = {};
    for (const [k, v] of Object.entries(balances ?? {})) {
      if (CRYPTO_CURRENCIES.has(k)) cryptoBalances[k] = v as number;
      else fiatBalances[k] = v as number;
    }
    const saldosCampo = conSaldos ? { balances: fiatBalances, crypto_balances: cryptoBalances } : {};

    const timeout = new Promise<{ data: null; error: Error }>((_, reject) =>
      setTimeout(() => reject(new Error('Supabase timeout after 8s')), 8000)
    );
    try {
      // Fetch current raw_data from DB first so we never lose gasfree wallet fields
      // (e.g. gasfreeAddresses, gasfreeHdIndex) that may not be in stale in-memory state
      //
      // ⚠️ Normalización crítica: mapSupabaseUser APLANA raw_data al nivel
      // superior del usuario, pero updateUserProfile puede traer un raw_data
      // ANIDADO con los datos más frescos (ej. mouvContacts recién
      // agregado). Sin esto, el guardado creaba raw_data.raw_data y el valor
      // viejo aplanado pisaba al nuevo — los contactos "desaparecían" al
      // recargar.
      const { raw_data: nestedRaw, ...restFlat } = rest as any;
      let safeRest: Record<string, any> = { ...restFlat, ...((nestedRaw && typeof nestedRaw === 'object') ? nestedRaw : {}) };
      // admin-data reemplaza blobs pesados (comprobantes/base64) por el
      // marcador '__stored__' para no pesar megas. Esos marcadores NUNCA
      // deben escribirse de vuelta: se quitan y el merge con la fila real
      // de la base conserva el valor original.
      for (const k of Object.keys(safeRest)) {
        if (safeRest[k] === '__stored__') delete safeRest[k];
      }
      // Campos que administra EXCLUSIVAMENTE el servidor: la wallet GasFree
      // (índice/dirección/contador), el 2FA (TOTP) y el OTP. saveUser NUNCA
      // debe escribirlos desde memoria — la memoria puede estar vieja y los
      // BORRABA/CAMBIABA (la wallet "cambiaba sola", el 2FA "se deshabilitaba").
      // Siempre se dejan como están en la BASE; y si no pudimos leer la base,
      // se OMITE raw_data por completo para no pisar nada.
      const SERVER_OWNED = ['gasfreeIndex', 'gasfreeHdIndex', 'gasfreeAddress', 'gasfreeEoa', 'gasfreeAddresses', 'gasfreeCredited', 'gasfreeCreditedTxs', 'gasfreeCreditedCount', 'mfaEnabled', 'totpSecret', 'totpSecretEnc', 'mfaBackupHashes', 'mfaSessions', 'mfaLastCounter', 'otp', 'subWallets',
        // 'kumplo' guarda el resultado AML. Si el cliente pudiera escribirlo,
        // se pondría riesgo "bajo" a sí mismo y el control de lavado dejaría
        // de existir: es un veredicto, no una preferencia.
        'kumplo',
        // 'tusdatos' es la consulta de antecedentes que hacemos nosotros y el
        // veredicto de cada beneficiario. Es lo que decide si una
        // transferencia sale: por eso lo escribe solo el servidor.
        'tusdatos'];
      // COLECCIONES del cliente que tienen su PROPIO escritor seguro
      // (updateUserRawData, merge dirigido): contactos, wallets inscritas,
      // notificaciones. saveUser NUNCA debe reescribirlas desde memoria — una
      // copia vieja (p. ej. de otro dispositivo, o de un poll que pisó el
      // estado) BORRABA los contactos/wallets recién inscritos. La BASE MANDA
      // para estas claves; solo cambian por su escritor dirigido.
      const CLIENT_COLLECTIONS = ['mouvContacts', 'walletContacts', 'notifications', 'notifiedEvents'];
      const PREFER_DB = [...SERVER_OWNED, ...CLIENT_COLLECTIONS];
      let haveDbRaw = false;
      try {
        // Con timeout: si esta consulta se cuelga (red móvil), el guardado
        // sigue igual — es solo un merge preventivo, no puede bloquear.
        const dbRes = await Promise.race([
          supabase.from('users').select('raw_data').eq('id', id).single(),
          new Promise<{ data: null }>(resolve => setTimeout(() => resolve({ data: null }), 4000)),
        ]) as any;
        if (dbRes?.data?.raw_data) {
          haveDbRaw = true;
          const dbRaw = dbRes.data.raw_data as Record<string, any>;
          safeRest = { ...dbRaw, ...safeRest };
          // Los campos del servidor y las colecciones del cliente SIEMPRE
          // reflejan la base, nunca la memoria (que puede estar vieja).
          for (const k of PREFER_DB) {
            if (k in dbRaw) safeRest[k] = dbRaw[k];
            else delete safeRest[k];
          }
        }
      } catch { /* non-blocking */ }
      // Solo se escribe raw_data si pudimos hacer el merge seguro contra la
      // base. Si no, se omite (el upsert deja la columna intacta en un UPDATE).
      const rawDataField = haveDbRaw ? { raw_data: safeRest } : {};
      const result = await Promise.race([
        supabase.from('users').upsert({
          id, email, ...rolCampo,
          full_name: name,
          ...saldosCampo,
          kyc_status: kycStatus,
          // Personal KYC
          first_name: firstName,
          last_name: lastName,
          birth_date: birthDate,
          nationality,
          profession,
          doc_type: docType,
          doc_number: docNumber,
          doc_country: countryOfIssue,
          residence_country: country,
          city,
          address,
          zip_code: zipCode,
          // Business
          company_name: companyName,
          company_country: companyCountry,
          company_city: companyCity,
          company_address: companyAddress,
          tax_id: taxId,
          tax_id_type: taxIdType,
          // Legal representative
          rep_legal_name: repLegalName,
          rep_first_name: repFirstName,
          rep_last_name: repLastName,
          rep_dob: repDob,
          rep_nationality: repNationality,
          rep_doc_type: repDocType,
          rep_doc_number: repDocNumber,
          rep_doc_country: repDocCountry,
          is_pep: isPep,
          documents,
          ...rawDataField,
        }),
        timeout,
      ]);
      const { error } = result as { data: any; error: any };
      if (error) {
        console.error('[saveUser] UPSERT failed:', error.message, error.hint, error.code, { id, balances });
        // Fallback GENERAL (no solo admin): la RLS endurecida de public.users
        // solo deja escribir a 'authenticated' con auth.uid()=id o
        // is_any_admin() — una sesión SIN JWT real (AdminBypass, o un login
        // de cliente que cayó al respaldo user-login) no tiene ninguna, así
        // que el upsert de arriba SIEMPRE falla para ella. Sin este
        // fallback, CUALQUIER usuario (no solo admins) "guardaba" (optimista
        // en su propia pantalla) y el cambio nunca llegaba a la fila real —
        // el saldo se veía descontado un momento y volvía a subir solo. No
        // agrega ningún permiso nuevo: admin-data valida adentro que quien
        // llama sea admin O el dueño real de esa fila (mismo id).
        try {
          const SURL2 = (import.meta.env.VITE_SUPABASE_URL as string) || '';
          const SKEY2 = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
          const authHeader = `Bearer ${token ?? SKEY2}`;
          const r = await fetch(`${SURL2}/functions/v1/admin-data`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: SKEY2, Authorization: authHeader },
            body: JSON.stringify({
              action: 'save_user',
              user: {
                id, email, ...rolCampo, full_name: name,
                ...saldosCampo,
                kyc_status: kycStatus,
                first_name: firstName, last_name: lastName, birth_date: birthDate,
                nationality, profession, doc_type: docType, doc_number: docNumber,
                doc_country: countryOfIssue, residence_country: country, city, address, zip_code: zipCode,
                company_name: companyName, company_country: companyCountry, company_city: companyCity, company_address: companyAddress,
                tax_id: taxId, tax_id_type: taxIdType,
                rep_legal_name: repLegalName, rep_first_name: repFirstName, rep_last_name: repLastName,
                rep_dob: repDob, rep_nationality: repNationality, rep_doc_type: repDocType,
                rep_doc_number: repDocNumber, rep_doc_country: repDocCountry, is_pep: isPep,
                documents, ...rawDataField,
              },
            }),
          }).then(r2 => r2.json()).catch((e2: any) => ({ error: String(e2?.message ?? e2) }));
          if (r?.error) console.error('[saveUser] fallback admin-data también falló:', r.error);
          else pendingWriteUntilRef.current = 0;
        } catch (e2) {
          console.error('[saveUser] fallback admin-data threw:', e2);
        }
      } else {
        // Write confirmed — allow fetchData to sync currentUser again
        pendingWriteUntilRef.current = 0;
      }
    } catch (e) {
      console.error('[saveUser] threw:', e);
      pendingWriteUntilRef.current = 0;
    }
  };

  // Guardado DIRIGIDO de raw_data (contactos, preferencias...): escribe SOLO
  // la columna raw_data — nunca balances/role/kyc. updateUserProfile escribe
  // el perfil completo y el candado users_sensitive_cols_guard rechaza TODO
  // el update si una columna sensible difiere de la base (p. ej. saldos en
  // memoria desactualizados tras un cargue del admin) — así se "perdían" los
  // contactos al recargar. Devuelve true solo si la base CONFIRMÓ el write.
  const updateUserRawData = async (id: string, patch: Record<string, any>): Promise<boolean> => {
    if (!isSupabaseConfigured) {
      const u = users.find(x => x.id === id);
      if (!u) return false;
      lsUpsertUser({ ...u, ...patch });
      setUsers(prev => prev.map(x => x.id === id ? { ...x, ...patch } : x));
      if (currentUser?.id === id) setCurrentUser(prev => prev ? { ...prev, ...patch } : prev);
      return true;
    }
    try {
      // Primero, ATÓMICO en la base (migración 2026_raw_data_atomico.sql):
      // solo las claves del parche, bajo bloqueo de fila. Leer el blob,
      // mezclar y guardarlo entero pisaba lo que el servidor escribía en el
      // medio (antecedentes, avisos) y viceversa: así se perdían beneficiarios.
      // Solo para la PROPIA fila: la función escribe en la cuenta de quien
      // llama. Un admin que edita a otro cliente sigue por el camino de abajo.
      if (currentUser?.id === id) try {
        const { data: okRpc, error: errRpc } = await Promise.race([
          supabase.rpc('raw_data_merge_self', { p_patch: patch }),
          new Promise<{ data: null; error: any }>(resolve => setTimeout(() => resolve({ data: null, error: { message: 'timeout' } }), 8000)),
        ]) as any;
        if (!errRpc && okRpc === true) {
          pendingWriteUntilRef.current = Date.now() + 10000;
          setUsers(prev => prev.map(x => x.id === id ? { ...x, ...patch } as any : x));
          if (currentUser?.id === id) setCurrentUser(prev => prev ? { ...prev, ...patch } as any : prev);
          return true;
        }
      } catch { /* sin la función todavía: sigue el camino de siempre */ }
      // Merge contra la fila REAL para no pisar campos de otros flujos.
      const { data: cur } = await Promise.race([
        supabase.from('users').select('raw_data').eq('id', id).single(),
        new Promise<{ data: null }>(resolve => setTimeout(() => resolve({ data: null }), 5000)),
      ]) as any;
      // ⚠️ SEGURIDAD (2FA): si la pre-lectura FALLA (timeout en red móvil, error
      // transitorio) NO se hace el update directo con un merge PARCIAL — eso
      // escribía `{...patch}` a secas y BORRABA el 2FA/wallet del raw_data. Solo
      // se hace el update directo cuando la lectura vino OK; si no, se va al
      // fallback service-role que re-lee FRESCO y hace merge sobre la fila real.
      const readOk = !!(cur && cur.raw_data != null && typeof cur.raw_data === 'object');
      const merged = readOk ? { ...cur.raw_data, ...patch } : { ...patch };
      // RLS bloquea updates EN SILENCIO (0 filas afectadas, sin error) — el
      // .select('id') obliga a devolver la fila tocada: sin fila = no escribió.
      let ok = false;
      if (readOk) {
        const { data: updRows, error } = await supabase.from('users').update({ raw_data: merged }).eq('id', id).select('id');
        if (!error && Array.isArray(updRows) && updRows.length > 0) ok = true;
      }
      if (!ok) {
        // Fallback: save_user del edge (service-role). Se manda SOLO el patch —
        // admin-data lo mezcla sobre el raw_data FRESCO de la base y fuerza los
        // campos del servidor (2FA/wallet), así jamás se pierden aunque la
        // pre-lectura del cliente hubiera fallado.
        const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
        const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
        const token = getStoredToken();
        const r = await fetch(`${SURL}/functions/v1/admin-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
          body: JSON.stringify({ action: 'save_user', user: { id, raw_data: patch } }),
        }).then(x => x.json()).catch(() => null);
        ok = !!r?.success;
      }
      if (ok) {
        pendingWriteUntilRef.current = Date.now() + 10000;
        setUsers(prev => prev.map(x => x.id === id ? { ...x, ...patch } as any : x));
        if (currentUser?.id === id) setCurrentUser(prev => prev ? { ...prev, ...patch } as any : prev);
      }
      return ok;
    } catch (e) {
      console.error('[updateUserRawData] threw:', e);
      return false;
    }
  };

  const actualizarListaRaw = async (id: string, clave: string, cambio: (lista: any[]) => any[], respaldo: any[] | null = null): Promise<boolean> => {
    let fresca: any[] | null = null;
    if (isSupabaseConfigured) {
      try {
        const { data } = await Promise.race([
          supabase.from('users').select('raw_data').eq('id', id).single(),
          new Promise<{ data: null }>(resolve => setTimeout(() => resolve({ data: null }), 6000)),
        ]) as any;
        if (data && data.raw_data && typeof data.raw_data === 'object') fresca = Array.isArray(data.raw_data[clave]) ? data.raw_data[clave] : [];
      } catch { /* sin lectura fresca */ }
    } else {
      const u: any = users.find(x => x.id === id);
      fresca = Array.isArray(u?.raw_data?.[clave]) ? u.raw_data[clave] : Array.isArray(u?.[clave]) ? u[clave] : [];
    }
    const base = fresca ?? respaldo;
    if (!base) return false;
    return updateUserRawData(id, { [clave]: cambio(base) });
  };

  // ID Lincoin: toda cuenta tiene uno (los 6 últimos caracteres de su id).
  // Algunas filas viejas no lo traen en raw_data y la pantalla decía
  // "GENERANDO…" para siempre, y nadie podía encontrarlas por ID. Apenas
  // entra una cuenta sin código, se lo guarda.
  useEffect(() => {
    const cu: any = currentUser;
    if (!cu?.id || cu.ownReferralCode || cu.role === 'admin' || !isSupabaseConfigured) return;
    updateUserRawData(cu.id, { ownReferralCode: String(cu.id).slice(-6).toUpperCase() }).catch(() => { /* se reintenta en la próxima entrada */ });
  }, [currentUser?.id, (currentUser as any)?.ownReferralCode]);

  const saveTx = async (tx: any) => {
    const { userId, type, amount, currency, status, ...rest } = tx;

    // Optimistic local update — movement appears immediately
    const tempId = Date.now();
    const localTx: Transaction = { id: tempId, userId, type, amount, currency, status, ...rest };
    setTransactions(prev => [localTx, ...prev]);

    if (!isSupabaseConfigured) { lsInsertTx(tx); return; }

    const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
    const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
    const txToken = getStoredToken();

    // ⚠️ Antes había, ADEMÁS de este insert, un "keepalive insert" separado
    // (fetch directo a /rest/v1/transactions) que se disparaba SIEMPRE, sin
    // esperar a ver si este insert fallaba. Los dos se ejecutaban en
    // paralelo y AMBOS insertaban la fila si la RLS lo permitía — cada envío
    // quedaba duplicado en la DB por diseño, no por una condición de
    // carrera. Se quitó: este insert (con su fallback a admin-data abajo)
    // es suficiente y es el único que corre.
    //
    // Insertar vía supabase client para que la fila quede en DB de forma
    // confiable. Al tener éxito, se cambia el ID temporal (timestamp) por el
    // ID real de la DB para que fetchData no cree un duplicado al sincronizar.
    try {
      const { data: inserted, error } = await supabase
        .from('transactions')
        .insert({ user_id: userId, type, amount, currency, status, raw_data: rest })
        .select('id')
        .single();
      if (inserted?.id) {
        setTransactions(prev => prev.map(t => t.id === tempId ? { ...t, id: inserted.id } : t));
        return true;
      }
      // ⚠️ La RLS de public.transactions solo dejaba insertar a admins — un
      // cliente normal (con JWT real o no) nunca podía crear su propio
      // registro de envío/depósito/conversión: esto fallaba en silencio
      // (ni siquiera lanzaba, `inserted` quedaba null) y la fila optimista
      // se quedaba en memoria del navegador PARA SIEMPRE, sin existir de
      // verdad en la DB — desaparecía sola al recargar. Fallback: insertar
      // vía admin-data con service-role, verificando self-o-admin adentro.
      if (error) {
        console.error('[saveTx] insert falló:', error.message, { userId, type });
        const authHeader = txToken ? `Bearer ${txToken}` : `Bearer ${SKEY}`;
        const r = await fetch(`${SURL}/functions/v1/admin-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: authHeader },
          body: JSON.stringify({ action: 'insert_transaction', tx: { user_id: userId, type, amount, currency, status, raw_data: rest } }),
        }).then(r2 => r2.json()).catch((e2: any) => ({ error: String(e2?.message ?? e2) }));
        if (r?.id != null) {
          setTransactions(prev => prev.map(t => t.id === tempId ? { ...t, id: r.id } : t));
          return true;
        }
        console.error('[saveTx] fallback admin-data también falló:', r?.error);
      }
    } catch (e) {
      console.error('[saveTx] threw:', e);
      /* optimistic row stays visible locally even though nothing landed in DB */
    }
    // La fila no llegó a la base: quien llama tiene que poder decirlo.
    return false;
  };

  const updateTxStatus = async (id: number, updates: Partial<Transaction>) => {
    if (!isSupabaseConfigured) { lsUpdateTx(id, updates); fetchData(); return; }
    const { error } = await supabase.from('transactions').update(updates).eq('id', id);
    if (error) console.error('[updateTxStatus] UPDATE failed:', error.message, error.hint, { id, updates });
    fetchData();
  };

  // --- AUTH ---

  // `portal`: por dónde está entrando (Personas o Empresas). Solo se usa si
  // la cuenta de acceso no tiene fila de perfil y hay que crearla.
  const loginUser = async (email: string, pass?: string, captchaToken?: string, portal: 'personal' | 'business' = 'business'): Promise<User | null | 'MFA_REQUIRED'> => {
    // Sin correo y contraseña desde el 22 dic: ninguna pantalla lo llama, y
    // si algo viejo lo hiciera, no pide sesión a Supabase.
    if (SOLO_GOOGLE_APPLE) { setLoginError(MSG_SOLO_GOOGLE_APPLE); return null; }
    const isSeedAdminEmail = !!SEED_ADMIN_EMAIL && email === SEED_ADMIN_EMAIL;
    // Cada login EXPLÍCITO vuelve a exigir 2FA: se borra la marca 'mfa_ok' (que
    // solo debe durar mientras la sesión ya verificada se refresca). Sin esto,
    // un logout+login en la MISMA pestaña se saltaba el 2FA.
    try { sessionStorage.removeItem('mfa_ok'); } catch { /* */ }
    setLoginError(null);
    setAccountLocked(false);
    // Un ingreso nuevo empieza de cero: ningún paso de código pendiente de un
    // intento anterior (o de una sesión ajena) sigue vivo.
    setMfaPending(false);
    setEmailStepPending(false);
    setPasskeyPending(false);
    setPendingMFAProfile(null);
    // Si en este navegador quedó guardada la sesión de OTRA cuenta (la del
    // admin, la de otra empresa), se cierra aquí, solo en este navegador,
    // antes de entrar. Sin esto, esa sesión vieja podía abrir el paso del
    // código a su nombre y los códigos de quien está entrando contaban como
    // fallos de esa otra cuenta (así se bloqueó el panel el 3 nov).
    if (isSupabaseConfigured) {
      try {
        const { data: { session: previa } } = await supabase.auth.getSession();
        const correoPrevio = String(previa?.user?.email ?? '').trim().toLowerCase();
        if (correoPrevio && correoPrevio !== String(email ?? '').trim().toLowerCase()) {
          await supabase.auth.signOut({ scope: 'local' });
        }
      } catch { /* si no se puede leer, el ingreso sigue y el guardia del código decide */ }
    }
    // Opciones de auth con el token del CAPTCHA (si Turnstile está activo).
    const authOpts = captchaToken ? { captchaToken } : undefined;

    // ── SEGURIDAD (migración del login admin) ──────────────────────────────
    // Para el correo de admin se intenta PRIMERO una cuenta REAL de Supabase
    // (sesión con JWT y role='admin' en la tabla users). Si existe, ese es el
    // camino seguro y se usa. El AdminBypass local de abajo queda solo como
    // RED DE SEGURIDAD por si la cuenta real aún no está creada — así nunca
    // te quedas fuera del panel durante la transición. Cuando confirmes que
    // entras con la cuenta real, se retira el bypass (Fase 2).
    if (isSupabaseConfigured && isSeedAdminEmail && pass) {
      try {
        const { data, error } = await Promise.race([
          supabase.auth.signInWithPassword({ email, password: pass, options: authOpts }),
          new Promise<any>(resolve => setTimeout(() => resolve({ data: null, error: { message: 'timeout' } }), 6000)),
        ]) as any;
        if (!error && data?.user) {
          const { data: profile } = await supabase.from('users').select('*').eq('id', data.user.id).single();
          if ((profile as any)?.role === 'admin') {
            const u = mapSupabaseUser(profile);
            // 2FA en el login del admin: si tiene el 2FA custom activo, NO se
            // entra directo — se pide el código de 6 dígitos antes de dar acceso.
            if ((u as any)?.mfaEnabled || (profile as any)?.raw_data?.mfaEnabled) {
              beginMfaFlow(u, 'custom', 'login');
              return 'MFA_REQUIRED';
            }
            setCurrentUser(u);
            logAdminLogin(u);
            return u;
          }
          // La cuenta existe pero todavía NO es admin en la tabla users → no
          // dejamos una sesión no-admin colgando; cerramos y caemos al bypass.
          try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* noop */ }
        }
      } catch { /* cae al AdminBypass local */ }
    }

    // (Se eliminó el "admin bypass" por contraseña de entorno: fabricaba una
    //  sesión de admin sin JWT, sin 2FA y sin registro. El admin entra con su
    //  cuenta real de Supabase.)

    if (!isSupabaseConfigured) {
      const user = users.find(u => u.email === email && u.password === pass);
      if (user) { setCurrentUser(user); return user; }
      return null;
    }
    const authTimeout = new Promise<{ data: { user: null; session: null }; error: { message: string; status: number } }>(
      resolve => setTimeout(() => resolve({ data: { user: null, session: null }, error: { message: 'auth_timeout', status: 408 } }), 6000)
    );
    const { data, error } = await Promise.race([
      supabase.auth.signInWithPassword({ email, password: pass!, options: authOpts }),
      authTimeout,
    ]);
    if (error) {
      // Traducir el motivo REAL antes de caer a los respaldos. Un CAPTCHA
      // rechazado y una contraseña mala no se arreglan igual, y hasta ahora
      // los dos decían lo mismo.
      {
        const cruda = String((error as any)?.message ?? 'sin mensaje');
        const m = cruda.toLowerCase();
        // Se ADJUNTA el error crudo de Supabase entre corchetes. Traducirlo a
        // un texto amable ayuda a quien lo lee, pero esconder el original hace
        // imposible diagnosticar: llevamos varias rondas sin poder distinguir
        // "clave mala" de "cuenta inexistente" de "CAPTCHA rechazado".
        const conCruda = (txt: string) => `${txt} [${cruda}]`;
        setLoginError2(conCruda,
          m.includes('captcha')
            ? 'La verificación anti-bot (CAPTCHA) rechazó el intento. Recarga la página y vuelve a marcarla — el código del CAPTCHA sirve una sola vez.'
          : m.includes('email not confirmed') || m.includes('not confirmed')
            ? 'La cuenta existe pero el correo no está confirmado. Confírmalo en Authentication → Users.'
          : m.includes('invalid login credentials')
            ? 'Correo o contraseña incorrectos.'
          : m.includes('timeout') || m.includes('fetch')
            ? 'No hubo respuesta del servidor de autenticación. Revisa tu conexión.'
          : m.includes('rate') || m.includes('too many')
            ? 'Demasiados intentos. Espera unos minutos.'
          : 'No se pudo iniciar sesión.'
        );
      }
      // Any Supabase Auth error → fall back to DB lookup (covers 400 invalid creds, 500 server, timeout, site URL issues)
      {
        console.warn('[loginUser] Supabase Auth error, trying DB fallback:', error.message);

        // Try user-login edge function (uses service role key, bypasses RLS for all users)
        if (SUPABASE_URL_FOR_FN && SUPABASE_ANON_FOR_FN) {
          try {
            const fnRes = await Promise.race([
              fetch(`${SUPABASE_URL_FOR_FN}/functions/v1/user-login`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'apikey': SUPABASE_ANON_FOR_FN,
                  'Authorization': `Bearer ${SUPABASE_ANON_FOR_FN}`,
                },
                body: JSON.stringify({ email, password: pass }),
              }),
              new Promise<Response>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
            ]);
            if (fnRes.ok) {
              const { user: fnUser, authSynced } = await fnRes.json();
              if (fnUser) {
                const mapped = mapSupabaseUser(fnUser);
                // ⚠️ SEGURIDAD: este camino de respaldo NO puede saltarse el
                // 2FA. Si la cuenta lo tiene activo se exige el código igual
                // que en el login normal. Primero se ESPERA la sesión real
                // (el fn de servicio ya sincronizó la contraseña) para que la
                // verificación del código tenga un JWT con el cual
                // autorizarse; sin sesión, se deniega — nunca se entra.
                if ((mapped as any)?.mfaEnabled || (fnUser as any)?.raw_data?.mfaEnabled) {
                  if (authSynced) {
                    try { await supabase.auth.signInWithPassword({ email, password: pass! }); } catch { /* */ }
                  }
                  beginMfaFlow(mapped, 'custom', 'login');
                  return 'MFA_REQUIRED';
                }
                setCurrentUser(mapped);
                // user-login (service-role) acaba de sincronizar/crear el
                // usuario de Auth con esta contraseña — reintentar el login
                // REAL en segundo plano para que esta sesión termine con un
                // JWT de verdad. Sin esto, el cliente queda "medio
                // autenticado" para siempre: ve sus datos (las lecturas
                // pasan por RPCs que no exigen JWT) pero CUALQUIER guardado
                // (saldos, envíos, conversiones) falla en silencio porque la
                // RLS de public.users exige auth.uid()=id. No se espera esta
                // llamada — no debe demorar el login que el usuario ya ve.
                if (authSynced) {
                  supabase.auth.signInWithPassword({ email, password: pass! }).catch(() => {});
                }
                return mapped;
              }
            }
          } catch (fnErr) {
            console.warn('[loginUser] user-login fn failed (non-fatal):', fnErr);
          }
        }

        // Acá había un CAMINO DE RESPALDO que autenticaba en el NAVEGADOR:
        // leía la fila del usuario por correo, sacaba raw_data.passwordHash,
        // calculaba el hash de lo tecleado y, si coincidía, hacía
        // setCurrentUser SIN sesión de Auth. Tres problemas, cada uno grave:
        //
        //   · La decisión de "esta contraseña es correcta" vivía en el
        //     cliente. Quien controla el navegador controla esa comparación.
        //   · Para funcionar necesitaba que la base dejara leer la fila de
        //     cualquier correo — es decir, repartía hashes de contraseña.
        //   · Si no había hash guardado, lo ESCRIBÍA. El respaldo se
        //     alimentaba solo.
        //
        // Si el servidor de login no contesta, no se entra. Es lo correcto:
        // un fallo de autenticación no puede tener una puerta de atrás.
        // (Antes había un respaldo que aceptaba un usuario guardado en
        // localStorage, con el rol que trajera —incluido admin—. Se quitó:
        // una lista en el navegador no autentica a nadie.)
      }
      // Ninguna vía reconoció las credenciales → queda registrado con IP.
      if (!loginErrorRef.current) setLoginError('Correo o contraseña incorrectos. [ninguna vía reconoció las credenciales]');
      logFailedLogin(email, 'credenciales incorrectas');
      return null;
    }
    if (!data.user) { setLoginError('El servidor aceptó la petición pero no devolvió la cuenta. Reintenta.'); return null; }

    // "No hubo respuesta" NO es "no existe". Antes un timeout (red lenta) se
    // trataba como perfil inexistente y se inventaba uno con rol 'personal'
    // EN MEMORIA: una empresa entraba al portal de Personas y, al guardar
    // cualquier cosa, ese rol inventado llegaba a la base. Ahora, sin
    // respuesta, no se entra: se pide reintentar.
    const profileTimeout = new Promise<'__timeout__'>(resolve => setTimeout(() => resolve('__timeout__'), 8000));
    const perfilRes = await Promise.race([
      supabase.from('users').select('*').eq('id', data.user.id).single(),
      profileTimeout,
    ]) as any;
    if (perfilRes === '__timeout__') {
      setLoginError('El servidor tardó demasiado en responder. Revisa tu conexión e intenta de nuevo.');
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      return null;
    }
    let profile = perfilRes?.data ?? null;

    // El rol de admin NUNCA se decide por el correo desde el cliente: un
    // perfil que se crea al entrar es de cliente, y punto. Si hace falta un
    // admin, se pone el rol en la base.
    if (!profile) {
      // ⚠️ Antes se creaba un perfil NUEVO de una vez. Si ya existía una fila
      // con ese correo pero con OTRO id (pasa al recrear la cuenta de acceso),
      // quedaban DOS filas para la misma persona: el login leía una y el panel
      // otra, y arreglarlo después chocaba contra la clave primaria. Primero se
      // busca por CORREO y, si aparece, se reusa esa fila en vez de duplicarla.
      try {
        const { data: porCorreo } = await Promise.race([
          supabase.from('users').select('*').eq('email', data.user.email!).maybeSingle(),
          new Promise<{ data: null }>(resolve => setTimeout(() => resolve({ data: null }), 5000)),
        ]) as any;
        if (porCorreo) {
          setLoginError(`Tu cuenta de acceso es nueva y todavía no está unida a tu perfil. Un administrador debe igualar el id del perfil (${String(porCorreo.id).slice(0, 8)}…) al de la cuenta (${String(data.user.id).slice(0, 8)}…).`);
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          return null;
        }
      } catch { /* si la consulta falla, se sigue al alta normal */ }
      // Cuenta de acceso sin fila de perfil: se crea con el rol del portal
      // por el que está entrando (antes era 'personal' a ciegas), y solo
      // cuenta si la inserción realmente quedó en la base.
      const id = data.user.id;
      const newProfile = {
        id,
        email: data.user.email!,
        full_name: data.user.email!.split('@')[0],
        role: portal === 'personal' ? 'personal' : 'business',
        balances: { USD: 0, COP: 0, CLP: 0, MXN: 0, PEN: 0 },
        kyc_status: 'pending',
        raw_data: { notifications: [], ownReferralCode: id.slice(-6).toUpperCase() },
      };
      const { data: insertada, error: errIns } = await supabase.from('users').insert(newProfile).select('*').maybeSingle();
      if (errIns || !insertada) {
        setLoginError('Tu cuenta de acceso existe pero no tiene perfil y no se pudo crear. Escríbenos a soporte.');
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        return null;
      }
      profile = insertada;
    }
    // ⚠️ SECURITY: removido el auto-promote a admin desde el cliente.
    // El trigger guard_users_sensitive_cols en DB ahora bloquea estos
    // UPDATEs igual; los dejábamos pendientes silenciando errores. Admin
    // seed se hace por SQL (seed_admin_user.sql) o desde el Dashboard.

    const user = mapSupabaseUser(profile);

    // 2FA custom (TOTP nuestro): si la cuenta lo tiene activo, se pide el código
    // en el login antes de dar acceso. Cubre admin y clientes por igual.
    if ((user as any)?.mfaEnabled || (profile as any)?.raw_data?.mfaEnabled) {
      beginMfaFlow(user, 'custom', 'login');
      return 'MFA_REQUIRED';
    }

    try {
      const mfaTimeout = new Promise<{ data: null }>(resolve => setTimeout(() => resolve({ data: null }), 3000));
      const { data: aalData } = await Promise.race([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        mfaTimeout,
      ]) as any;
      if (aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2') {
        beginMfaFlow(user, 'native', 'login');
        return 'MFA_REQUIRED';
      }
    } catch { /* MFA not available, continue normally */ }

    setCurrentUser(user);
    return user;
  };

  // Segundo paso del ingreso: el código que llega al correo.
  // Arranca el ingreso mandando el código al correo. Es el PRIMER paso.
  // Un mismo ingreso puede pasar por más de un camino —el resultado del login
  // y el aviso de sesión iniciada llegan por separado— y cada uno arrancaba su
  // propio envío. Llegaban DOS códigos con segundos de diferencia y solo servía
  // el último, así que el titular probaba el primero y le decía "incorrecto".
  // Acá se recuerda a quién se le acaba de pedir: el segundo intento en menos
  // de 25 s no vuelve a pedir nada.
  const ultimoEnvioRef = useRef<{ uid: string; at: number } | null>(null);

  // Pide el código del correo del panel (ingreso o reenvío). Si el servidor
  // dice que la sesión no sirve, se renueva el token UNA vez y se reintenta:
  // con la pestaña en segundo plano el navegador congela la renovación
  // automática y el token guardado puede estar vencido. Si la sesión es de
  // OTRA cuenta (una de cliente abierta en otra pestaña la reemplaza), no se
  // pide nada: el servidor lo rechazaría igual.
  const pedirCodigoPanel = async (action: 'mfa_start_login' | 'mfa_resend_email', userId: string): Promise<any> => {
    const SURL = SUPABASE_URL_FOR_FN, SKEY = SUPABASE_ANON_FOR_FN;
    const llamar = () => {
      const token = getStoredToken();
      return fetch(`${SURL}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
        body: JSON.stringify({ action, userId }),
      }).then(async x => ({ http: x.status, ...((await x.json().catch(() => null)) ?? {}) })).catch(() => null);
    };
    const ajena = { ok: false, error: 'sesion_ajena', message: 'La sesión guardada en este navegador es de otra cuenta (por ejemplo, una cuenta de cliente abierta en otra pestaña), así que no se envió el código. Toca «Cancelar» y vuelve a entrar con tu correo y tu contraseña.' };
    if (!sesionEsDe(userId)) return ajena;
    let r: any = await llamar();
    if (r?.http === 401 && r?.error !== 'sesion_ajena' && isSupabaseConfigured) {
      try { await Promise.race([supabase.auth.refreshSession(), new Promise(res => setTimeout(res, 6000))]); } catch { /* sigue con lo que haya */ }
      if (!sesionEsDe(userId)) return ajena;
      r = await llamar();
    }
    return r;
  };

  const startEmailStep = async (userId: string): Promise<boolean> => {
    const ya = ultimoEnvioRef.current;
    if (ya && ya.uid === userId && Date.now() - ya.at < 25_000) return true;
    ultimoEnvioRef.current = { uid: userId, at: Date.now() };
    try {
      const r = await pedirCodigoPanel('mfa_start_login', userId);
      if (!r?.ok) {
        // Sin código no hay nada que esperar: se permite volver a pedirlo ya.
        ultimoEnvioRef.current = null;
        if (r?.error === 'account_locked') setAccountLocked(true);
        // Este mensaje SÍ se ve en el paso del correo (mfaErrorDetail). Antes
        // no se mostraba en ninguna parte: la pantalla seguía en
        // "Verificación 1 de 2" esperando un correo que nunca se pidió.
        setMfaError2(r?.message ?? 'No se pudo enviar el código al correo. Toca «Reenviar código».');
        return false;
      }
      if (r.throttled && r.message) setMfaError2(r.message);
      setMfaPasos(Number(r.pasos) === 3 ? 3 : 2);
      return true;
    } catch { ultimoEnvioRef.current = null; setMfaError2('No se pudo enviar el código al correo. Toca «Reenviar código».'); return false; }
  };

  // Intenta capturar una imagen de la cámara para adjuntarla a la alerta de
  // bloqueo. LIMITACIÓN IMPORTANTE: el navegador SIEMPRE pide permiso y lo
  // muestra en pantalla — no existe la captura silenciosa. Quien no quiera
  // ser fotografiado simplemente dice que no, así que esto sirve para
  // reconocer un error propio, no para identificar a un atacante decidido.
  // Devuelve el JPEG en base64 (sin cabecera) o null.
  //
  // ⚠️ SOLO para la cuenta del panel. La foto existe para la alerta de bloqueo
  // del admin. Pedírsela a un CLIENTE le abría el permiso de cámara en mitad
  // del ingreso y lo dejaba esperando hasta 6 segundos con una ventana que no
  // esperaba — se veía exactamente como "el 2FA no me funciona".
  const tryCapturePhoto = async (esAdmin: boolean): Promise<string | null> => {
    if (!esAdmin) return null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) return null;
      const stream = await Promise.race([
        navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } }),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 6000)),
      ]);
      if (!stream) return null;
      const video = document.createElement('video');
      video.srcObject = stream as MediaStream;
      video.muted = true;
      await video.play().catch(() => {});
      await new Promise(r => setTimeout(r, 700));   // dejar que enfoque
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
      (stream as MediaStream).getTracks().forEach(t => t.stop());
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      return dataUrl.split(',')[1] ?? null;
    } catch { return null; }   // permiso denegado, sin cámara, o navegador que no deja
  };

  // Punto ÚNICO por el que pasa cualquier ingreso que exija segundo factor.
  // Existe porque el arranque estaba repetido en cinco sitios y en dos se
  // olvidó: la pantalla saltaba al código de la app sin haber mandado el del
  // correo, y el servidor —con razón— lo rechazaba.
  // origen 'login': la persona acaba de escribir el correo y la contraseña de
  // ESTA cuenta. 'sesion': la abrió una sesión que ya estaba guardada en el
  // navegador (otra pestaña, una visita anterior) — nadie la pidió aquí.
  const beginMfaFlow = (profile: any, mode: 'custom' | 'native', origen: 'login' | 'sesion' = 'sesion'): boolean => {
    // Una cuenta del PANEL no hace su verificación en la app de clientes. Si
    // la sesión guardada es de un admin, se ignora (la pantalla queda en el
    // ingreso normal y el cliente entra con su cuenta, que reemplaza esa
    // sesión). Si el admin escribió aquí su contraseña, se le manda al panel,
    // que tiene su propio ingreso con el código del correo. Un colaborador va
    // a SU puerta (/colaboradores), no a la del dueño.
    if (!EN_PANEL && profile?.role === 'admin') {
      if (origen === 'login') { try { window.location.replace(rutaDelPanel(profile)); } catch { /* */ } }
      return false;
    }
    setPendingMFAProfile(profile);
    setPendingMFAMode(mode);
    setMfaPending(true);
    setPasskeyPending(false);        // cada ingreso empieza en el primer paso
    passkeyOptionsRef.current = null;
    setMfaError2(null);
    // El paso extra por correo es SOLO del panel de administración. Un cliente
    // con 2FA entra con el código de su app, como siempre: mostrarle un paso
    // que su pantalla no tiene lo dejaba encerrado.
    if (mode === 'custom' && profile?.role === 'admin') {
      setEmailStepPending(true);      // PRIMER paso del admin
      startEmailStep(profile.id);
    }
    return true;
  };

  // ¿La sesión guardada es de la cuenta a la que se le está pidiendo el
  // código? Si otra pestaña cambió de cuenta en medio, el código NO se manda:
  // contaría como fallo (y a los dos, bloqueo) de una cuenta ajena.
  const sesionEsDe = (userId: string | undefined | null): boolean => {
    if (!userId) return false;
    const sub = subDelToken(getStoredToken());
    return !sub || sub === String(userId);
  };
  const sesionCambio = (): null => {
    setMfaError2('La sesión de este navegador cambió de cuenta. Vuelve a iniciar sesión con tu correo y tu contraseña.');
    try { sessionStorage.removeItem('mfa_ok'); } catch { /* */ }
    setMfaPending(false);
    setEmailStepPending(false);
    setPasskeyPending(false);
    setPendingMFAProfile(null);
    return null;
  };

  const completeEmailLogin = async (code: string): Promise<User | null> => {
    if (!pendingMFAProfile) return null;
    if (!sesionEsDe(pendingMFAProfile.id)) return sesionCambio();
    const fotoIntento: string | null = await tryCapturePhoto(pendingMFAProfile?.role === 'admin');
    try {
      const SURL = SUPABASE_URL_FOR_FN, SKEY = SUPABASE_ANON_FOR_FN, token = getStoredToken();
      const r = await fetch(`${SURL}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
        body: JSON.stringify({ action: 'mfa_verify_email', userId: pendingMFAProfile.id, code, foto: fotoIntento }),
      }).then(x => x.json()).catch(() => null);
      if (!r?.ok) {
        if (r?.error === 'account_locked') setAccountLocked(true);
        fallosLocalRef.current += 1;
        setMfaError2(r?.message ?? 'Código incorrecto o vencido.');
        return null;
      }
      // Correo validado. NO se entra todavía: sigue el código de la app, y
      // después la llave si la cuenta tiene una. Ninguno reemplaza al otro.
      // El paso de la llave se apaga explícitamente: si quedó encendido de un
      // intento anterior, la pantalla saltaría a la llave sin haber pedido el
      // código de la app, y el servidor —con razón— la rechazaría.
      setEmailStepPending(false);
      setPasskeyPending(false);
      setMfaError2(null);
      return null;
    } catch { setMfaError2('No se pudo verificar el código.'); return null; }
  };

  // Las opciones que ya pidió el servidor. Se guardan porque el desafío es de
  // un solo uso: volver a pedirlas invalidaría el que se acaba de entregar.
  const passkeyOptionsRef = useRef<any>(null);

  // Entrar con la llave. Tiene que salir de un clic del usuario: los
  // navegadores no dejan abrir el lector de huella sin que alguien lo pida.
  const loginConPasskey = async (): Promise<User | null> => {
    if (!pendingMFAProfile) return null;
    if (!sesionEsDe(pendingMFAProfile.id)) return sesionCambio();
    setMfaError2(null);
    try {
      const SURL2 = SUPABASE_URL_FOR_FN, SKEY2 = SUPABASE_ANON_FOR_FN, token = getStoredToken();
      let options = passkeyOptionsRef.current;
      if (!options) {
        const o = await fetch(`${SURL2}/functions/v1/admin-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SKEY2, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY2}` },
          body: JSON.stringify({ action: 'passkey_auth_options', userId: pendingMFAProfile.id }),
        }).then(x => x.json()).catch(() => null);
        if (!o?.ok) { setMfaError2(o?.message ?? 'No hay ninguna llave registrada en esta cuenta.'); return null; }
        options = o.options;
      }
      passkeyOptionsRef.current = null;   // el desafío se consume aquí
      const credential = await firmarConPasskey(options);
      const r = await fetch(`${SURL2}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SKEY2, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY2}` },
        body: JSON.stringify({ action: 'passkey_auth_verify', userId: pendingMFAProfile.id, credential, stage: 'login' }),
      }).then(x => x.json()).catch(() => null);
      if (!r?.ok) {
        if (r?.error === 'account_locked') setAccountLocked(true);
        // El servidor dice que falta un paso anterior: la pantalla se
        // devuelve sola al código de la app en vez de dejar al titular
        // atascado en una llave que nunca va a servir todavía.
        if (r?.error === 'email_step_missing') {
          setPasskeyPending(false);
          setMfaError2('Falta el código de tu app. Ingrésalo y después confirma con la llave.');
          return null;
        }
        setMfaError2(r?.message ?? 'La llave no se pudo verificar.');
        logFailedLogin(pendingMFAProfile.email ?? '', 'llave rechazada');
        return null;
      }
      const user = pendingMFAProfile;
      try { sessionStorage.setItem('mfa_ok', '1'); } catch { /* */ }
      setCurrentUser(user);
      setPasskeyPending(false);
      setMfaPending(false);
      setPendingMFAProfile(null);
      logAdminLogin(user);
      return user;
    } catch (e) {
      setMfaError2(explicarErrorPasskey(e));
      return null;
    }
  };


  // Devuelve el mensaje para la pantalla, no solo sí/no: decía "Código
  // reenviado" también cuando el freno no dejó salir nada, y "Espera un
  // momento" cuando el problema era la sesión (13 nov).
  const resendEmailCode = async (): Promise<{ ok: boolean; mensaje: string }> => {
    if (!pendingMFAProfile) return { ok: false, mensaje: 'Vuelve a entrar con tu correo y tu contraseña.' };
    try {
      const r = await pedirCodigoPanel('mfa_resend_email', pendingMFAProfile.id);
      if (r?.error === 'account_locked') setAccountLocked(true);
      const enviado = !!r?.ok && !r?.throttled;
      if (enviado) setMfaError2(null);
      return {
        ok: enviado,
        mensaje: r?.message ?? (r?.ok ? 'Código reenviado. Revisa tu correo (también la carpeta de spam).' : 'No se pudo reenviar el código. Intenta de nuevo en un momento.'),
      };
    } catch { return { ok: false, mensaje: 'No se pudo reenviar el código. Intenta de nuevo en un momento.' }; }
  };

  // Cuenta los fallos de ESTA pantalla para saber cuándo intentar la foto.
  const fallosLocalRef = useRef(0);

  const completeMFALogin = async (code: string): Promise<User | null> => {
    if (!pendingMFAProfile) return null;
    if (pendingMFAMode === 'custom' && !sesionEsDe(pendingMFAProfile.id)) return sesionCambio();
    // Cada intento empieza sin motivo: la pantalla muestra getMfaError() y
    // no debe arrastrar el del intento anterior (p. ej. el del límite de
    // intentos ya vencido) a un fallo de red o del 2FA nativo.
    setMfaError2(null);
    // Se intenta en CADA envío, no solo a partir del segundo: el conteo que
    // dispara el bloqueo vive en el servidor e incluye intentos anteriores,
    // así que el bloqueo puede saltar ya en el primero de esta pantalla.
    const fotoIntento: string | null = await tryCapturePhoto(pendingMFAProfile?.role === 'admin');
    // 2FA CUSTOM: verifica el código contra el secreto CIFRADO en el servidor
    // (mfa_verify en admin-data descifra y valida). Es el esquema que activa la
    // tarjeta de Seguridad del admin y protege el cambio de proveedor.
    if (pendingMFAMode === 'custom') {
      try {
        const SURL = SUPABASE_URL_FOR_FN, SKEY = SUPABASE_ANON_FOR_FN, token = getStoredToken();
        const r = await fetch(`${SURL}/functions/v1/admin-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
          body: JSON.stringify({ action: 'mfa_verify', userId: pendingMFAProfile.id, code, stage: 'login', foto: fotoIntento }),
        }).then(x => x.json()).catch(() => null);
        if (!r?.ok) {
          // Diagnóstico: sin esto, un fallo de AUTORIZACIÓN o un secreto que no
          // se pudo leer se mostraban igual que "código incorrecto", y no había
          // forma de saber por qué no entra con un código válido.
          // El servidor manda un mensaje YA redactado para los casos que el
          // usuario puede resolver (límite de intentos, código repetido). Se
          // usa tal cual: mostrar el código interno ("too_many_attempts") no
          // le dice nada a quien está tratando de entrar.
          const why = r?.message ? String(r.message)
            : r?.error === 'code_reused'
            ? 'Ese código ya se usó. Espera al siguiente que muestre tu app.'
            : r?.error === 'secret_unreadable'
            ? (r?.hasBackupCodes
                ? 'El 2FA está activo pero su secreto quedó ilegible para el servidor. Usa uno de tus códigos de respaldo para entrar.'
                : 'El 2FA está activo pero su secreto quedó ilegible para el servidor (se guardó con otra llave). Hay que desactivar y volver a activar el 2FA.')
            : r?.error === 'backup_invalid'
            ? 'Ese código de respaldo no es válido o ya se usó. Cada código sirve una sola vez.'
            : r?.error === 'no_secret'
            ? 'La cuenta tiene el 2FA activo pero no hay ningún secreto guardado. Hay que reactivar el 2FA.'
            : r?.error === 'No autorizado'
              ? 'La sesión no autorizó la verificación. Vuelve a intentar el inicio de sesión.'
              : r?.error ? `Verificación rechazada: ${r.error}` : null;
          if (r?.error === 'account_locked') setAccountLocked(true);
          fallosLocalRef.current += 1;
          // SIEMPRE queda un mensaje escrito, aunque el servidor no mande
          // ninguno (un código simplemente equivocado responde {ok:false} y
          // nada más). Así la pantalla puede confiar en que "sin mensaje"
          // significa "no hubo error", en vez de inventarse uno: por eso el
          // paso de la llave mostraba "código incorrecto" después de un
          // código que en realidad era correcto.
          setMfaError2(why ?? 'Código incorrecto o vencido. Ingresa el código actual de tu app.');
          // Un código de 2FA rechazado también es un intento fallido: es la
          // señal más clara de que alguien ya tiene la contraseña. PERO un
          // rechazo por límite de intentos NO es un código malo — contarlo
          // otra vez inflaba el conteo que bloquea la IP y castigaba dos
          // veces por lo mismo.
          // Tampoco un código YA USADO: era válido y llegó dos veces. Contarlo
          // como ingreso fallido bloqueaba la IP (3 en una hora contra una
          // cuenta de admin) por un reenvío de la propia pantalla.
          if (r?.error !== 'too_many_attempts' && r?.error !== 'code_reused') {
            logFailedLogin(pendingMFAProfile.email ?? '', r?.error === 'backup_invalid' ? 'código de respaldo inválido' : 'código 2FA incorrecto');
          }
          return null;
        }
        // ── Falta la llave ──────────────────────────────────────────────
        // El código de la app NO termina el ingreso si la cuenta tiene una
        // llave registrada. El servidor deja la sesión a medio abrir y la
        // pantalla pasa al último paso. No se entra todavía.
        if (r.needsPasskey) {
          setMfaError2(null);
          setPasskeyPending(true);
          return null;
        }
        const user = pendingMFAProfile;
        try { sessionStorage.setItem('mfa_ok', '1'); } catch { /* */ }
        setCurrentUser(user);
        setMfaPending(false);
        setPendingMFAProfile(null);
        logAdminLogin(user);
        return user;
      } catch { setMfaError2('No se pudo verificar el código. Revisa tu conexión e intenta de nuevo.'); return null; }
    }
    // 2FA NATIVO de Supabase Auth. Todo fallo deja un motivo escrito: la
    // pantalla entiende "sin motivo" como "no hubo error" (paso de la llave).
    if (!isSupabaseConfigured) return null;
    const fallo = (m: string) => { setMfaError2(m); return null; };
    try {
      const { data: factors } = await supabase.auth.mfa.listFactors();
      const factorId = factors?.totp?.[0]?.id;
      if (!factorId) return fallo('La cuenta no tiene una app autenticadora registrada. Escríbenos a soporte.');
      const { data: challenge, error: challengeErr } = await supabase.auth.mfa.challenge({ factorId });
      if (challengeErr || !challenge) return fallo('No se pudo iniciar la verificación. Intenta de nuevo.');
      const { error: verifyErr } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code });
      if (verifyErr) return fallo('Código incorrecto o vencido. Ingresa el código actual de tu app.');
      const user = pendingMFAProfile;
      setCurrentUser(user);
      setMfaPending(false);
      setPendingMFAProfile(null);
      return user;
    } catch { return fallo('No se pudo verificar el código. Revisa tu conexión e intenta de nuevo.'); }
  };

  const cancelMFALogin = () => {
    if (isSupabaseConfigured) supabase.auth.signOut();
    try { sessionStorage.removeItem('mfa_ok'); } catch { /* */ }
    setMfaPending(false);
    setEmailStepPending(false);
    setPasskeyPending(false);
    passkeyOptionsRef.current = null;
    setMfaPasos(2);
    setAccountLocked(false);
    setPendingMFAProfile(null);
  };

  const enrollMFA = async (): Promise<{ qrCode: string; secret: string; factorId: string } | null> => {
    const email = currentUser?.email || 'usuario@cuypay.com';
    // Local TOTP first (works without Supabase Auth session)
    try {
      const secret = generateTOTPSecret();
      const qrCode = await getTOTPQRCode(secret, email);
      return { qrCode, secret, factorId: 'local' };
    } catch (e) {
      console.error('[enrollMFA] local TOTP failed, trying Supabase Auth:', e);
    }
    // Fallback: Supabase Auth MFA (requires valid session)
    if (!isSupabaseConfigured) return null;
    try {
      const { data: existing } = await supabase.auth.mfa.listFactors();
      const unverified = existing?.totp?.filter((f: any) => f.status === 'unverified') ?? [];
      for (const f of unverified) await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'LINCOIN' });
      if (error || !data) return null;
      return { qrCode: data.totp.qr_code, secret: data.totp.secret, factorId: data.id };
    } catch { return null; }
  };

  const verifyMFAEnrollment = async (factorId: string, code: string, secret?: string): Promise<{ ok: boolean; error?: string; backupCodes?: string[] }> => {
    // If secret is provided, verify locally (no Supabase Auth required)
    if (secret) {
      const ok = verifyTOTP(secret, code);
      if (!ok) return { ok: false, error: 'Código incorrecto. Intenta nuevamente.' };
      // Persistencia ROBUSTA vía updateUserRawData: escribe SOLO la columna
      // raw_data (no dispara el candado de columnas sensibles como saveUser),
      // verifica que la fila realmente se tocó (.select('id')) y, si la RLS lo
      // bloquea en silencio, cae al edge admin-data con service-role. Actualiza
      // el estado en memoria con los campos aplanados Y anidados, así el 2FA
      // queda activo al instante y sigue activo tras recargar la página.
      if (currentUser) {
        // Optimista: marcar activo sin conservar el secreto en claro en estado.
        setCurrentUser((prev: any) => prev ? { ...prev, mfaEnabled: true, mfaFactorId: factorId } : prev);
        // Guardar el secreto CIFRADO en el servidor (mfa_set). Así nunca queda
        // en texto plano en la base. Si el endpoint no está desplegado, cae al
        // guardado legacy (texto plano) para no romper la activación.
        try {
          const SURL = SUPABASE_URL_FOR_FN; const SKEY = SUPABASE_ANON_FOR_FN; const token = getStoredToken();
          // Activarlo por primera vez pide un código al CORREO (el servidor lo
          // manda y responde pideCodigoCorreo): sin eso, quien tuviera solo la
          // contraseña se ponía su propio 2FA y enviaba dinero. La ventana del
          // código lo pide y se repite la llamada con él.
          // REEMPLAZAR un 2FA que ya está activo pide además el código ACTUAL de
          // la app (el servidor responde pideCodigo y espera otpActual): una
          // sesión robada —la marca de sesión dura 24 h— ya no alcanza para
          // ponerle a la cuenta un 2FA ajeno y dejar al titular sin el suyo.
          // Por fuera el código de la app, por dentro el del correo.
          const r: any = await conCodigo2fa((otpActual?: string) => conCodigoCorreo((codigoCorreo?: string) => fetch(`${SURL}/functions/v1/admin-data`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
            body: JSON.stringify({ action: 'mfa_set', userId: currentUser.id, secret, factorId, ...(codigoCorreo ? { codigoCorreo } : {}), ...(otpActual ? { otpActual } : {}) }),
          }).then(x => x.json()).catch(() => null)));
          // Los códigos de respaldo se devuelven UNA sola vez: aquí. La tarjeta
          // de Seguridad los muestra para que el titular los guarde. Después ya
          // no se pueden volver a leer (en la base solo queda su hash).
          if (r?.success) return { ok: true, backupCodes: r.backupCodes as string[] | undefined };
          // Se ELIMINÓ el guardado "legacy" que caía aquí y escribía el
          // secreto en TEXTO PLANO desde el navegador. Hacía dos daños: dejaba
          // la llave del 2FA legible en la fila, y como la base ahora blinda
          // esas claves contra escrituras del navegador, el guardado se
          // descartaba en silencio y la pantalla decía "activado" con el 2FA
          // apagado. Si el servidor no pudo guardarlo, se dice y no se activa.
          setCurrentUser((prev: any) => prev ? { ...prev, mfaEnabled: false, mfaFactorId: undefined } : prev);
          return { ok: false, error: r?.error ? String(r.error) : 'No pudimos guardar la verificación en dos pasos. No quedó activada — reintenta.' };
        } catch {
          setCurrentUser((prev: any) => prev ? { ...prev, mfaEnabled: false, mfaFactorId: undefined } : prev);
          return { ok: false, error: 'No pudimos contactar al servidor para guardar el 2FA. No quedó activada — reintenta.' };
        }
      }
      return { ok: true };
    }
    // No secret: check stored secret first (for existing enrolled users).
    // raw_data está aplanado tras recargar, anidado justo tras activar → ambos.
    const cu = currentUser as any;
    const storedSecret = (cu?.totpSecret ?? cu?.raw_data?.totpSecret) as string | undefined;
    if (storedSecret) {
      const ok = verifyTOTP(storedSecret, code);
      return ok ? { ok: true } : { ok: false, error: 'Código incorrecto. Intenta nuevamente.' };
    }
    // Last resort: Supabase Auth challenge/verify (requires valid session)
    if (!isSupabaseConfigured) return { ok: false, error: 'No hay secreto disponible para verificar' };
    const withTimeout = (p: Promise<any>) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 9000))]);
    try {
      const { data: challenge, error: challengeErr } = await withTimeout(supabase.auth.mfa.challenge({ factorId }));
      if (challengeErr) return { ok: false, error: challengeErr.message };
      if (!challenge) return { ok: false, error: 'No se pudo crear el desafío' };
      const { error: verifyErr } = await withTimeout(supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code }));
      if (verifyErr) return { ok: false, error: verifyErr.message };
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message === 'timeout' ? 'Sin respuesta del servidor. Revisa tu conexión.' : (e?.message || 'Error desconocido') };
    }
  };

  // Verifica un código 2FA. Si el secreto está en memoria (recién activado o
  // legacy en claro) valida local; si no (secreto cifrado en la base), lo
  // valida el SERVIDOR con mfa_verify. Devuelve true/false.
  // Verifica el código 2FA de una operación y dice POR QUÉ se rechazó.
  // Antes toda negativa se mostraba como "Código incorrecto": también "ese
  // código ya se usó" (el mismo con el que se acababa de entrar) y "demasiados
  // intentos, espera unos minutos", que rechaza incluso el código bueno.
  // Con Supabase se verifica SIEMPRE en el servidor, con su reloj: el camino
  // local usaba el reloj del equipo y fallaba si estaba corrido.
  const verificarCodigo2fa = async (code: string): Promise<{ ok: boolean; motivo?: string }> => {
    const malo = 'Código incorrecto. Usa el código de tu cuenta Lincoin en la app y revisa que la hora del celular esté en automático.';
    const cu = currentUser as any;
    const localSecret = (cu?.totpSecret ?? cu?.raw_data?.totpSecret) as string | undefined;
    if (!isSupabaseConfigured && localSecret) {
      try { return verifyTOTP(localSecret, code) ? { ok: true } : { ok: false, motivo: malo }; } catch { return { ok: false, motivo: malo }; }
    }
    if (!currentUser) return { ok: false, motivo: 'Tu sesión se cerró. Ingresa de nuevo.' };
    try {
      const SURL = SUPABASE_URL_FOR_FN; const SKEY = SUPABASE_ANON_FOR_FN; const token = getStoredToken();
      const res = await fetch(`${SURL}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
        body: JSON.stringify({ action: 'mfa_verify', userId: currentUser.id, code }),
      }).catch(() => null);
      if (!res) return { ok: false, motivo: 'No se pudo verificar el código. Revisa tu conexión e intenta de nuevo.' };
      const r: any = await res.json().catch(() => null);
      if (r?.ok) return { ok: true };
      if (r?.message) return { ok: false, motivo: String(r.message) };
      if (res.status === 401 || r?.error === 'No autorizado') return { ok: false, motivo: 'Tu sesión venció. Sal y vuelve a ingresar.' };
      if (r?.error === 'no_secret') return { ok: false, motivo: 'Tu verificación en dos pasos no tiene un código guardado. Desactívala y actívala de nuevo en Seguridad.' };
      if (r?.error === 'secret_unreadable') return { ok: false, motivo: 'No pudimos leer tu verificación en dos pasos. Usa un código de respaldo o escríbenos a soporte.' };
      return { ok: false, motivo: malo };
    } catch { return { ok: false, motivo: 'No se pudo verificar el código. Intenta de nuevo.' }; }
  };
  const verifyMfaCode = async (code: string): Promise<boolean> => (await verificarCodigo2fa(code)).ok;

  const unenrollMFA = async (factorId: string): Promise<boolean> => {
    // Local TOTP factors don't exist in Supabase Auth — just succeed
    const cuu = currentUser as any;
    if (factorId === 'local' || cuu?.totpSecret || cuu?.raw_data?.totpSecret) return true;
    if (!isSupabaseConfigured) return true;
    try {
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      return !error;
    } catch { return true; }
  };

  const getMFAStatus = async (): Promise<{ enrolled: boolean; factorId?: string; totpSecret?: string }> => {
    // Always check raw_data first — most reliable without needing Supabase Auth session.
    // ⚠️ mapSupabaseUser APLANA raw_data al nivel superior del usuario, así que
    // tras recargar la página los campos viven en currentUser.mfaEnabled (no en
    // currentUser.raw_data). Justo después de activar el 2FA sí están anidados
    // en raw_data. Leemos de AMBOS para que persista en los dos casos.
    const u = currentUser as any;
    const raw = u?.raw_data ?? {};
    const mfaEnabled  = u?.mfaEnabled  ?? raw?.mfaEnabled;
    const mfaFactorId = u?.mfaFactorId ?? raw?.mfaFactorId;
    const totpSecret  = u?.totpSecret  ?? raw?.totpSecret;
    if (mfaEnabled && mfaFactorId) {
      return { enrolled: true, factorId: mfaFactorId, totpSecret };
    }
    // Try Supabase Auth as secondary (only works with a valid session)
    if (isSupabaseConfigured) {
      try {
        const { data } = await Promise.race([
          supabase.auth.mfa.listFactors(),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('mfa_timeout')), 3000)),
        ]) as any;
        const verified = data?.totp?.find((f: any) => f.status === 'verified');
        if (verified) return { enrolled: true, factorId: verified.id };
      } catch { /* no session or Auth down */ }
    }
    return { enrolled: false };
  };

  const loginConProveedor = async (proveedor: ProveedorIngreso, role: 'personal' | 'business' | 'contador' = 'business'): Promise<string | null> => {
    if (!isSupabaseConfigured) return 'Sin conexión con el servidor.';
    setLoginError(null);
    // Persist role so it survives the OAuth redirect. Con fecha: solo vale
    // para este intento, así una pista vieja no decide el rol de otro registro.
    localStorage.setItem('cuypay_oauth_role', JSON.stringify({ role, at: Date.now() }));
    // En el panel se vuelve a la MISMA dirección (admin.lincoin.me o la puerta
    // de colaboradores): la sesión vive por dominio, y volver a lincoin.me
    // dejaba la sesión en la app de clientes y el panel sin ella. Para que
    // Supabase acepte la vuelta, la dirección tiene que estar en
    // Authentication → URL Configuration → Redirect URLs.
    const redirectTo = EN_PANEL ? `${window.location.origin}${window.location.pathname}` : window.location.origin;
    const motivo = await entrarConProveedor(supabase as any, proveedor, { url: SUPABASE_URL_FOR_FN, anon: SUPABASE_ANON_FOR_FN, redirectTo });
    if (motivo) { localStorage.removeItem('cuypay_oauth_role'); setLoginError(motivo); }
    return motivo;
  };
  const loginWithGoogle = async (role: 'personal' | 'business' | 'contador' = 'business') => { await loginConProveedor('google', role); };

  // Por qué se cerró la última sesión. Lo lee App cuando una sesión
  // desaparece estando en un panel, para decirlo en vez de mandar al inicio
  // sin explicación ("coloco el código y me manda al inicio").
  const ultimoCierreRef = useRef<{ motivo: string; at: number } | null>(null);
  const anotarCierre = (motivo: string) => { ultimoCierreRef.current = { motivo, at: Date.now() }; try { console.warn('[lincoin] sesión cerrada:', motivo); } catch { /* */ } };
  const ultimoCierre = (): string | null => { const c = ultimoCierreRef.current; return c && Date.now() - c.at < 15_000 ? c.motivo : null; };

  const logoutUser = async (motivo = 'cierre de sesión') => {
    anotarCierre(motivo);
    olvidarEnlaceClave();
    // Increment before any await so in-flight SIGNED_IN handlers abort instead of re-setting the user
    logoutCounterRef.current++;
    sessionStorage.removeItem('cuypay_admin_session');
    try { sessionStorage.removeItem('mfa_ok'); } catch { /* */ }
    localStorage.removeItem('cuypay_config');
    // Purga proactiva del token de Supabase: si el signOut de red se cuelga,
    // igual NO queda una sesión "fantasma" en localStorage que dispare
    // "Verificando sesión" en la próxima visita sin haber iniciado sesión.
    try {
      Object.keys(localStorage)
        .filter(k => k.startsWith('sb-') && k.endsWith('-auth-token'))
        .forEach(k => localStorage.removeItem(k));
    } catch { /* localStorage no disponible */ }
    // Cachés con DATOS DE PERSONAS: listas de clientes, movimientos,
    // documentos. Sobrevivían al cierre de sesión, así que quedaban en el
    // navegador de un equipo compartido para el siguiente que entrara. Se
    // borran acá, junto con el token.
    try {
      Object.keys(localStorage)
        // OJO con lo que se borra acá. 'lincoin_otp_ok_<uid>' NO va en esta
        // lista: es "confiar en este dispositivo por 30 días", y su razón de
        // ser es justamente sobrevivir al cierre de sesión. Al meterlo en la
        // purga, cada salida —incluidas las automáticas por inactividad, que
        // ahora sí ocurren— borraba la confianza y el código por correo se
        // pedía en cada ingreso. No es una credencial: sin el JWT no abre
        // nada, solo evita repetir el segundo paso en un aparato conocido.
        .filter(k =>
          k === 'cuypay_admin_users' || k === 'cuypay_admin_tx' || k === 'lincoin_tx_debug'
          || k.startsWith('cuypay_tx_')
          || k.startsWith('cuypay.admin.'))
        .forEach(k => localStorage.removeItem(k));
      localStorage.removeItem('lincoin_visto');
      localStorage.removeItem('lincoin_admin_visto');
    } catch { /* localStorage no disponible */ }
    setCurrentUser(null);
    setIsAuthLoading(false);
    // NO bloquear la UI esperando la red: el cierre local ya ocurrió arriba
    // (estado limpio + token purgado). El signOut se dispara en segundo plano
    // con un timeout de respaldo, para que "Cerrar sesión" sea instantáneo y
    // no se quede "Cerrando…" cuando la red está lenta.
    if (isSupabaseConfigured) {
      Promise.race([
        // 'global', no 'local'. Con 'local' solo se borraba el navegador: el
        // access token y el refresh token seguían VÁLIDOS hasta vencer, así
        // que un token robado servía igual después de "cerrar sesión" — y el
        // cierre por inactividad tampoco acortaba esa ventana. 'global'
        // invalida la sesión en el servidor, que es lo que la gente cree que
        // pasa al salir.
        supabase.auth.signOut({ scope: 'global' }),
        new Promise<void>(res => setTimeout(res, 1500)),
      ]).catch(() => { /* señal de red flaky: el estado local ya está limpio */ });
    }
  };

  const registerUser = async (data: any): Promise<{ error?: string }> => {
    // El registro también es solo con Google o Apple (22 dic): la cuenta la
    // crea el primer ingreso (ver el manejador de sesión).
    if (SOLO_GOOGLE_APPLE) return { error: 'El registro con correo y contraseña ya no está habilitado. Regístrate con Google o Apple.' };
    if (!isSupabaseConfigured) {
      const id = `usr_${Math.random().toString(36).substr(2, 9)}`;
      const newUser: User = {
        id, balances: { USD: 0, COP: 0, CLP: 0, MXN: 0, PEN: 0 },
        kycStatus: 'pending', notifications: [], ...data,
        ownReferralCode: id.toUpperCase().slice(-6),
      };
      lsUpsertUser(newUser);
      setCurrentUser(newUser);
      fetchData();
      return {};
    }

    // Embed role in user_metadata so onAuthStateChange can read it reliably without
    // relying on localStorage (which is prone to race conditions with hashPassword async gap).
    // Keep localStorage as a secondary fallback for email-confirmation redirects.
    // El rol que se pide desde el cliente SOLO puede ser personal o business.
    // 'admin' nunca sale de acá: el rol de admin lo pone el servidor (o la
    // base, por un admin), y el guardia de la base lo rechaza igual.
    const rolPedido: 'personal' | 'business' = data.role === 'personal' ? 'personal' : 'business';
    localStorage.setItem('cuypay_register_role', rolPedido);

    // Constancia de lo que se aceptó al registrarse (el registro no deja
    // seguir sin marcar la casilla): qué versión de los términos, la política
    // de datos y el SARLAFT, y cuándo. Va también en los metadatos de la
    // cuenta de acceso, que guarda el servidor de Auth con su propia hora:
    // ante un reclamo hay que poder mostrar qué texto aceptó la empresa.
    const aceptacionLegal = {
      version: VERSION_LEGAL,
      documentos: ['terminos', 'privacidad', 'sarlaft'],
      at: new Date().toISOString(),
    };
    const { data: authData, error } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
      options: {
        data: {
          role: rolPedido,
          full_name: data.name || 'Usuario',
          aceptacion_legal: aceptacionLegal,
        },
        ...(data.captchaToken ? { captchaToken: data.captchaToken } : {}),
      },
    });
    if (error) return { error: error.message };
    if (!authData.user) return { error: 'No se pudo crear la cuenta.' };

    const id = authData.user.id;
    const intendedRole = rolPedido;

    // País de constitución que eligió la empresa en el registro. Revisión del
    // 6 nov: se pedía en el formulario pero no se guardaba en ningún lado, y
    // de ese país sale el modelo de factura (_shared/modelo-factura.ts: sin
    // país se asume Colombia, así una empresa de Perú quedaba facturada como
    // colombiana). Va en la columna y en raw_data, que es donde lo leen el
    // servidor, Contabilidad y la bandera del cliente.
    const paisEmpresa = typeof data.country === 'string' ? data.country.trim() : '';

    // Build profile WITHOUT hash first — insert IMMEDIATELY before hashPassword's async gap
    // so onAuthStateChange's profile fetch finds our row with the correct role.
    const newProfile: any = {
      id,
      email: data.email,
      full_name: data.name || 'Usuario',
      role: intendedRole,
      balances: { USD: 0, COP: 0, CLP: 0, MXN: 0, PEN: 0 },
      kyc_status: 'pending',
      ...(paisEmpresa ? { company_country: paisEmpresa } : {}),
      raw_data: {
        notifications: [],
        ownReferralCode: id.slice(-6).toUpperCase(),
        referralCode: data.referralCode,
        aceptacionLegal,
        // Operadores: persona natural o empresa (lo eligen al registrarse).
        ...(data.tipoOperador ? { tipoOperador: data.tipoOperador } : {}),
        ...(paisEmpresa ? { companyCountry: paisEmpresa } : {}),
      },
    };

    const { error: insertError } = await supabase.from('users').insert(newProfile);
    if (insertError) {
      // Duplicate key — onAuthStateChange beat us to creating the profile.
      // Force-update the role and name to what was actually intended at registration.
      try {
        await supabase.from('users')
          .update({ role: intendedRole, full_name: data.name || 'Usuario' })
          .eq('id', id);
      } catch {}
      // El país va aparte (revisión del 6 nov): si esa columna fallara por lo
      // que fuera, no se lleva por delante el rol y el nombre de arriba. La
      // fila recién creada por el trigger no trae país, así que no se pisa
      // uno ya puesto. raw_data.companyCountry lo escribe el parche del hash
      // de más abajo (lleva el raw_data de newProfile completo).
      if (paisEmpresa) {
        try {
          await supabase.from('users').update({ company_country: paisEmpresa }).eq('id', id).is('company_country', null);
        } catch {}
      }
      // El guardia de la base revierte en silencio el cambio de rol que hace
      // el navegador: si la fila la creó el trigger (como Operador), el tipo
      // de cuenta lo fija el servidor (rol_inicial, solo cuentas recién creadas).
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.access_token && session.user?.id === id) await pedirRolInicial(intendedRole, session.access_token);
      } catch {}
    } else {
      localStorage.removeItem('cuypay_register_role');
    }

    // Compute hash after INSERT (non-blocking for login) and patch raw_data
    const passwordHash = await hashPassword(data.password, data.email);
    if (passwordHash) {
      supabase.from('users').update({
        raw_data: { ...newProfile.raw_data, passwordHash },
      }).eq('id', id).then(null, () => {});
      newProfile.raw_data = { ...newProfile.raw_data, passwordHash };
    }

    if (authData.session) setCurrentUser(mapSupabaseUser(newProfile));
    return {};
  };

  // --- ACTIONS ---

  const getBalance = (c: string) => currentUser?.balances[c] || 0;
  // Actualización OPTIMISTA del saldo local (la escritura autoritativa ya la
  // hizo el edge). Sirve para que la vista refleje al instante un cambio de
  // saldo sin depender de que fetchData relea a tiempo (que en sesiones
  // half-auth puede tardar/leer una fila distinta).
  const bumpLocalBalance = (currency: string, delta: number) => {
    setCurrentUser(prev => prev ? { ...prev, balances: { ...prev.balances, [currency]: (prev.balances?.[currency] || 0) + delta } } : prev);
  };
  // Agrega un movimiento a la lista AL INSTANTE (optimista). El movimiento real
  // ya lo escribió el edge; esto evita que la lista se vea "atrasada" mientras
  // fetchData relee (que en half-auth puede tardar). Al próximo fetch la lista
  // se reemplaza por la real (con su id definitivo), sin duplicar de forma
  // permanente. Se coalesce por `dedupKey` (ej. traceId) si se repite.
  const addLocalTx = (tx: Record<string, any>) => {
    const local = { id: Date.now(), createdAt: new Date().toISOString(), ...tx };
    setTransactions(prev => {
      const k = tx.dedupKey;
      const base = k ? prev.filter((t: any) => (t as any).dedupKey !== k) : prev;
      return [local as any, ...base];
    });
  };
  const getPersonalMovements = () => transactions.filter(t =>
    t.userId === currentUser?.id || emailUserIdsRef.current.includes(t.userId));
  const getUserNotifications = () => currentUser?.notifications || [];

  const updateUserProfile = async (id: string, data: any) => {
    if (!currentUser) return;
    if (currentUser.role !== 'admin' && currentUser.id !== id) return;
    const base = id === currentUser.id ? currentUser : users.find(u => u.id === id);
    if (!base) return;
    // Un CLIENTE no escribe saldos desde el navegador: los mueve el servidor.
    // La base rechaza esa escritura, pero la pantalla ya había mostrado el
    // saldo nuevo y seguía como si nada (consolidaciones y movimientos entre
    // rieles "hechos" que nunca pasaron). Ahora se dice que no, sin tocar la
    // vista.
    if (data?.balances && currentUser.role !== 'admin') {
      throw new Error('El saldo lo mueve el servidor: esta operación no se puede hacer desde aquí.');
    }
    const updated = { ...base, ...data };
    // Always MERGE balances — never replace — so fiat ops don't wipe crypto and vice versa
    if (data.balances) {
      updated.balances = { ...base.balances, ...data.balances };
    }
    // Igual que performConversion/requestWithdrawal: sin esto, si fetchData()
    // (poll cada 10s o un evento realtime) llega ANTES de que el upsert de
    // abajo termine, pisa este cambio optimista con el valor viejo de la DB
    // — se ve "revertirse" solo aunque sí se guardó bien (fue solo que el
    // poll ganó la carrera). Antes esto SOLO protegía currentUser — cuando
    // un admin editaba a OTRO usuario (ej. activar OTC de un cliente),
    // fetchData() pisaba el arreglo `users` sin ningún guard (ver más abajo,
    // el setUsers(mappedUsers) del poll admin no chequeaba este ref), y el
    // toggle volvía solo a "Inactivo" aunque el guardado real sí funcionara.
    pendingWriteUntilRef.current = Date.now() + 10000;
    // Update in-memory state immediately so UI doesn't get stuck even if DB save fails
    if (id === currentUser.id) setCurrentUser(updated);
    setUsers(prev => prev.map(u => u.id === id ? updated : u));
    try {
      // El rol solo viaja si este guardado lo pidió a propósito (admin).
      // El saldo solo viaja si ESTE cambio es de saldo (data.balances).
      await saveUser(updated, Object.prototype.hasOwnProperty.call(data ?? {}, 'role') && currentUser.role === 'admin', !!data?.balances);
    } catch (e) {
      // Antes el error se tragaba y la pantalla quedaba con el cambio puesto
      // como si se hubiera guardado. Se deshace lo optimista y se avisa a
      // quien llamó: si el servidor dijo que no, es que no.
      console.error('saveUser failed:', e);
      pendingWriteUntilRef.current = 0;
      if (id === currentUser.id) setCurrentUser(base as any);
      setUsers(prev => prev.map(u => u.id === id ? (base as any) : u));
      throw e;
    }
  };

  const requestDeposit = async (amount: number, currency: string, method: string, proofUrl?: string) => {
    if (!currentUser) return;
    saveTx({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      type: 'load',
      initials: 'DP',
      title: `Carga ${currency}`,
      date: new Date().toLocaleDateString(), createdAt: new Date().toISOString(),
      amount, currency, status: 'Pendiente', method, proofUrl,
    }).catch(() => {});
  };

  // Devuelve si la solicitud QUEDÓ registrada. Antes devolvía nada: sin saldo
  // salía en silencio, un error de guardado se tragaba, y la pantalla decía
  // "¡Retiro solicitado!" en todos los casos.
  const requestWithdrawal = async (amount: number, currency: string, bank: string, account: string, beneficiary: string, reason: string, docType?: string, docNumber?: string, debitKey?: string, extra?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
    // El saldo puede salir de un riel distinto al de la moneda mostrada:
    // COP tiene 3 billeteras separadas (COP / COP_BREB / COP_ACH). `debitKey`
    // dice de cuál se debita; el registro guarda `currency` para el display.
    const key = debitKey || currency;
    if (!currentUser) return { ok: false, error: 'Tu sesión expiró. Vuelve a iniciar sesión.' };
    if (getBalance(key) < amount) return { ok: false, error: 'Saldo insuficiente en la cuenta de la que sale el retiro.' };
    // El DÉBITO y la SOLICITUD los hace el servidor en un solo paso
    // (admin-data solicitar_retiro). Antes el navegador se descontaba con un
    // guardado que no esperaba y después insertaba él mismo la fila: si el
    // guardado fallaba la solicitud quedaba sin débito, y una fila insertada a
    // mano sin débito se "devolvía" al rechazarla.
    const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
    const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
    const token = getStoredToken();
    if (!token) return { ok: false, error: 'Tu sesión expiró. Vuelve a iniciar sesión.' };
    const idemKey = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    let r: any = null;
    try {
      r = await fetch(`${SURL}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: 'solicitar_retiro', userId: currentUser.id, amount, currency, debitKey: key,
          bank, account, beneficiary, reason, idemKey,
          ...(docType ? { documentType: docType } : {}),
          ...(docNumber ? { documentNumber: docNumber } : {}),
          ...(extra ? { extra } : {}),
        }),
      }).then(x => x.json()).catch(() => null);
    } catch { r = null; }
    if (!r?.ok) return { ok: false, error: r?.error ?? 'No pudimos registrar la solicitud. Revisa tus movimientos antes de repetirla.' };
    // Solo con la solicitud confirmada se refleja el saldo (el que devolvió la
    // base, o el descuento local si no vino).
    const newBal = r.balances && typeof r.balances === 'object' ? { ...currentUser.balances, ...r.balances } : { ...currentUser.balances, [key]: getBalance(key) - amount };
    pendingWriteUntilRef.current = Date.now() + 10000;
    setCurrentUser(prev => prev ? { ...prev, balances: newBal } : prev);
    setUsers(prev => prev.map(u => u.id === currentUser.id ? { ...u, balances: newBal } : u));
    fetchData();
    return { ok: true };
  };

  const performConversion = async (src: string, tgt: string, amtS: number, amtT: number, fee: number, coupon?: string): Promise<{ error?: string }> => {
    if (!currentUser) return { error: 'No autenticado' };
    if (getBalance(src) < amtS) return { error: 'Saldo insuficiente' };
    const prevBalances = currentUser.balances;
    const newBal = { ...currentUser.balances, [src]: getBalance(src) - amtS, [tgt]: (currentUser.balances[tgt] || 0) + amtT };
    pendingWriteUntilRef.current = Date.now() + 10000;
    // Update local state immediately so UI reflects change without waiting for DB
    setCurrentUser(prev => prev ? { ...prev, balances: newBal } : prev);
    setUsers(prev => prev.map(u => u.id === currentUser.id ? { ...u, balances: newBal } : u));

    const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
    const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';

    // ── Vía SEGURA: el SERVIDOR valida saldo y que el monto recibido cuadre
    //    con la tasa real, y aplica los deltas (no acepta saldos absolutos del
    //    cliente). Evita que alguien se auto-acredite saldo. Si el endpoint
    //    aún no está desplegado (o hay red mala) se cae al camino legacy. ────
    // Revisión del 6 nov: ya NO hay camino legacy. Cuando el servidor no
    // respondía success con un error fuera de la lista HARD (endpoint viejo,
    // red, 500), el navegador dejaba el saldo optimista, escribía él mismo los
    // saldos y un movimiento 'convert' y devolvía éxito: una conversión que el
    // servidor nunca aplicó (o rechazó) quedaba como hecha. Si el servidor no
    // dijo que sí, es que no: se revierte el saldo y se avisa.
    let r: any = null;
    if (isSupabaseConfigured && SURL) {
      try {
        const token = getStoredToken();
        r = await fetch(`${SURL}/functions/v1/admin-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
          body: JSON.stringify({ action: 'apply_conversion', userId: currentUser.id, src, tgt, amtS, amtT, fee, coupon }),
        }).then(x => x.json()).catch(() => null);
      } catch { r = null; }
    }
    // La parte de Lincoin queda registrada en la propia conversión (servidor).
    if (r?.success) return {};
    // Rechazo de negocio del servidor (tasa/saldo/parámetros) o fallo de
    // infraestructura → revertir siempre el saldo optimista y avisar.
    pendingWriteUntilRef.current = 0;
    setCurrentUser(prev => prev ? { ...prev, balances: prevBalances } : prev);
    setUsers(prev => prev.map(u => u.id === currentUser.id ? { ...u, balances: prevBalances } : u));
    // El refresco trae el saldo real por si el servidor sí alcanzó a aplicarla
    // y solo se perdió la respuesta.
    fetchData();
    return { error: r?.error ? String(r.error) : 'No se pudo convertir. Revisa tu saldo antes de repetir.' };
  };

  // ¿El RPC NO existe (falta su migración)? Solo en ese caso se usa el camino
  // directo viejo. Si el RPC respondió —aunque sea con un error de negocio
  // como "ya completado"— manda él: antes un doble clic hacía que el segundo
  // pedido recibiera "already_completed", cayera al camino directo y volviera
  // a acreditar el saldo desde el navegador.
  const rpcNoExiste = (e: any) => !!e && /42883|PGRST202|could not find the function|function .* does not exist/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`);

  // ── Tesorería: aprobar / rechazar depósitos y retiros ──────────────────
  // Devuelven el RESULTADO para que la pantalla diga la verdad. Antes la
  // pantalla mostraba "aprobado" siempre: las funciones de la base pedían un
  // id numérico, los movimientos tienen UUID, el error no era "función no
  // existe" y se tomaba como éxito — no se aprobaba ni se devolvía nada.
  type ResTesoreria = { ok: boolean; error?: string };
  const textoTesoreria = (code: unknown): string => {
    const c = String(code ?? '');
    if (c === 'no_pendiente') return 'Ese movimiento ya no está pendiente: alguien más lo resolvió o cambió de estado.';
    if (c === 'forbidden') return 'Tu cuenta no tiene permiso para esta acción.';
    if (c === 'tx_not_found') return 'No se encontró el movimiento.';
    // Los pone la base (2026_zz25): Tesorería exige una sesión con 2FA, y no
    // devuelve ni completa lo que el servidor nunca descontó.
    if (c === 'sin_2fa') return 'Activa tu 2FA en Seguridad: sin segundo factor no se opera Tesorería.';
    if (c === 'sesion_sin_2fa') return 'Esta sesión no verificó el código 2FA (o ya venció). Cierra sesión y vuelve a entrar con tu código.';
    if (c === 'sin_debito') return 'Esta solicitud no tiene un débito verificado por el servidor: no se puede completar. Recházala.';
    if (c === 'no_es_retiro') return 'Ese movimiento no es un retiro.';
    if (c === 'no_es_cargue') return 'Ese movimiento no es un cargue.';
    return c || 'No se pudo completar.';
  };
  // null = la función no existe en la base: se usa el camino viejo.
  const llamarTesoreria = async (fn: string, args: Record<string, unknown>): Promise<ResTesoreria | null> => {
    try {
      const { data, error } = await supabase.rpc(fn, args);
      if (rpcNoExiste(error)) return null;
      if (error) {
        const viejo = /22P02|bigint/i.test(`${error.code ?? ''} ${error.message ?? ''}`);
        return { ok: false, error: viejo ? 'La base tiene la versión vieja de esta función. Hay que correr el SQL de Tesorería (2026_zz8_tesoreria_uuid).' : (error.message || 'No se pudo completar.') };
      }
      if ((data as any)?.error) return { ok: false, error: textoTesoreria((data as any).error) };
      return { ok: true };
    } catch {
      return { ok: false, error: 'Sin respuesta del servidor. Revisa el estado del movimiento antes de repetir.' };
    } finally {
      fetchData();
    }
  };

  const approveDeposit = async (txId: any): Promise<ResTesoreria> => {
    // Vía preferida: RPC SECURITY DEFINER — los updates directos a filas de
    // OTROS usuarios los bloquea RLS en silencio. Si el RPC no está
    // deployado, cae al camino directo viejo.
    if (isSupabaseConfigured) {
      const r = await llamarTesoreria('admin_approve_deposit', { p_tx_id: txId });
      if (r) return r;
    }
    const tx = transactions.find(t => String(t.id) === String(txId));
    if (!tx || tx.status !== 'Pendiente') return { ok: false, error: textoTesoreria('no_pendiente') };
    const user = users.find(u => u.id === tx.userId);
    if (!user) return { ok: false, error: 'No se encontró el cliente.' };
    const newBal = { ...user.balances, [tx.currency]: (user.balances[tx.currency] || 0) + tx.amount };
    if (isSupabaseConfigured) {
      // Route balance update to the correct DB column to avoid fiat/crypto conflict
      const isCrypto = CRYPTO_CURRENCIES.has(tx.currency);
      // user.balances is merged fiat+crypto in memory — split when writing back to DB
      const fiatEntries   = Object.entries(newBal).filter(([k]) => !CRYPTO_CURRENCIES.has(k));
      const cryptoEntries = Object.entries(newBal).filter(([k]) =>  CRYPTO_CURRENCIES.has(k));
      const colUpdate = isCrypto
        ? { crypto_balances: Object.fromEntries(cryptoEntries) }
        : { balances: Object.fromEntries(fiatEntries) };
      const { error } = await supabase.from('users').update(colUpdate).eq('id', user.id);
      if (error) {
        console.error('[approveDeposit] Balance update failed:', error.message, error.hint, error.code, { userId: user.id, newBal });
        return { ok: false, error: `No se pudo acreditar el saldo: ${error.message}` };
      }
      setUsers(prev => prev.map(u => u.id === user.id ? { ...u, balances: newBal } : u));
      if (currentUser?.id === user.id) setCurrentUser(prev => prev ? { ...prev, balances: newBal } : prev);
    } else {
      lsUpsertUser({ ...user, balances: newBal });
    }
    await updateTxStatus(tx.id, { status: 'Completado' });
    // La cuenta de tesorería de esa moneda sube con el cargue.
    moverCuentaTesoreria(tx, 'credit');
    fetchData();
    return { ok: true };
  };

  const rejectDeposit = async (id: any): Promise<ResTesoreria> => {
    if (isSupabaseConfigured) {
      const r = await llamarTesoreria('admin_reject_deposit', { p_tx_id: id });
      if (r) return r;
    }
    await updateTxStatus(id, { status: 'Rechazado' });
    return { ok: true };
  };

  const completeWithdrawal = async (id: any): Promise<ResTesoreria> => {
    const tx = transactions.find(t => String(t.id) === String(id));
    const sincronizarTesoreria = () => moverCuentaTesoreria(tx, 'debit');
    if (isSupabaseConfigured) {
      const r = await llamarTesoreria('admin_complete_withdrawal', { p_tx_id: id });
      if (r) { if (r.ok) sincronizarTesoreria(); return r; }
    }
    if (!tx || tx.status !== 'Pendiente') return { ok: false, error: textoTesoreria('no_pendiente') };
    await updateTxStatus(id, { status: 'Completado' });
    sincronizarTesoreria();
    return { ok: true };
  };

  const rejectWithdrawal = async (id: any, reason: string): Promise<ResTesoreria> => {
    if (isSupabaseConfigured) {
      const r = await llamarTesoreria('admin_reject_withdrawal', { p_tx_id: id, p_reason: reason || null });
      if (r) return r;
    }
    const tx = transactions.find(t => String(t.id) === String(id));
    if (!tx || tx.status !== 'Pendiente') return { ok: false, error: textoTesoreria('no_pendiente') };
    const user = users.find(u => u.id === tx.userId);
    if (!user) return { ok: false, error: 'No se encontró el cliente.' };
    const newBal = { ...user.balances, [tx.currency]: (user.balances[tx.currency] || 0) + tx.amount };
    await saveUser({ ...user, balances: newBal }, false, true);
    await updateTxStatus(id, { status: 'Rechazado', reason } as any);
    return { ok: true };
  };

  // El KYC lo cambia SOLO el servidor (exige el permiso de cumplimiento y el
  // 2FA de la sesión). Antes se escribía directo en la base con la sesión del
  // admin: cualquier rol "aprobaba" y la regla del servidor no contaba.
  // Devuelve el motivo si no se aplicó.
  const verifyUser = async (id: string, s: string): Promise<string | null> => {
    try {
      const r: any = await llamarFuncion('admin-data', { action: 'set_kyc_status', userId: id, kycStatus: s });
      if (r?.success) { fetchData(); return null; }
      return String(r?.error || r?.message || 'El servidor no aplicó el cambio de KYC.');
    } catch {
      return 'No se pudo contactar el servidor. No se cambió el KYC.';
    }
  };
  const toggleUserBlock = async (id: string, b: boolean, r?: string) => { await updateUserProfile(id, { isBlocked: b, blockReason: r }); };

  // --- ADMIN ---
  const bankingOptions = config.bankingOptions || {};
  const treasuryAccounts = config.treasuryAccounts || [];
  const getAllUsers = () => users;

  // ── Admin: clientes bajo demanda ─────────────────────────────────────
  // La lectura general trae el conjunto de trabajo (equipo, pendientes, OTC,
  // recientes, dueños de los movimientos). Lo demás se pide aquí y queda en
  // `users`, así cualquier pantalla que busque por id lo encuentra.
  const postAdminData = async (body: Record<string, unknown>, ms = 20000): Promise<any> => {
    if (!SUPABASE_URL_FOR_FN) return { ok: false, error: 'Sin servidor configurado.' };
    const token = getStoredToken();
    try {
      const r = await fetch(`${SUPABASE_URL_FOR_FN}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_FOR_FN, Authorization: `Bearer ${token ?? SUPABASE_ANON_FOR_FN}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ms),
      });
      const d = await r.json().catch(() => ({}));
      return r.ok ? d : { ok: false, ...(d && typeof d === 'object' ? d : {}), error: d?.error ?? `El servidor respondió ${r.status}.` };
    } catch (e: any) { return { ok: false, error: /timeout|abort/i.test(String(e?.message)) ? 'El servidor tardó demasiado.' : String(e?.message ?? e) }; }
  };
  const sumarAExtras = (lista: User[]) => {
    if (!lista.length) return;
    for (const u of lista) { extrasRef.current.delete(u.id); extrasRef.current.set(u.id, u); }
    // Tope: los 400 más recientes. Los demás se vuelven a buscar si hacen falta.
    while (extrasRef.current.size > 400) extrasRef.current.delete(extrasRef.current.keys().next().value as string);
    const guardando = Date.now() < pendingWriteUntilRef.current;
    setUsers(prev => {
      const m = new Map(prev.map(u => [u.id, u]));
      for (const u of lista) if (!(guardando && m.has(u.id))) m.set(u.id, u);
      return Array.from(m.values());
    });
  };
  const buscarUsuarios = async (p: BusquedaUsuarios): Promise<ResultadoBusquedaUsuarios> => {
    const d = await postAdminData({ action: 'usuarios_buscar', q: p.q ?? '', tipo: p.tipo ?? 'todos', pagina: p.pagina ?? 0, porPagina: p.porPagina ?? 50 });
    if (!d?.ok) return { ok: false, usuarios: [], total: 0, conteos: null, error: d?.error ?? 'No se pudo buscar.' };
    // _tipo: empresa / persona / contador, según el servidor (que ve los
    // contadores de todas las empresas, no solo las cargadas).
    const usuarios = (Array.isArray(d.usuarios) ? d.usuarios : []).map((u: any) => ({ ...mapSupabaseUser(u), ...(u?._tipo ? { tipoCuenta: u._tipo } : {}) } as User));
    sumarAExtras(usuarios);
    return { ok: true, usuarios, total: Number(d.total) || 0, conteos: d.conteos ?? null, sinFuncionBase: d.sinFuncionBase === true };
  };
  const asegurarUsuarios = async (ids: string[]): Promise<void> => {
    const tengo = new Set(users.map(u => u.id));
    const faltan = Array.from(new Set(ids.filter(id => id && !tengo.has(id)))).slice(0, 200);
    if (!faltan.length) return;
    const d = await postAdminData({ action: 'usuarios_por_id', ids: faltan });
    if (d?.ok && Array.isArray(d.usuarios)) sumarAExtras(d.usuarios.map(mapSupabaseUser));
  };
  const getAllTransactions = () => transactions;
  const getAllPendingDeposits = () => transactions.filter(t => t.type === 'load' && t.status === 'Pendiente');
  const getAllPendingWithdrawals = () => transactions.filter(t => t.type === 'send' && t.status === 'Pendiente');
  const getTransactionHistory = () => transactions.filter(t => t.status !== 'Pendiente');
  const getAdminTeam = () => config.adminTeam || [];
  const addAdminUser = (u: any) => updateConfig({ adminTeam: [...getAdminTeam(), { ...u, id: Date.now().toString() }] });
  const updateAdminUser = (id: string, d: any) => updateConfig({ adminTeam: getAdminTeam().map((x: any) => x.id === id ? { ...x, ...d } : x) });
  const deleteAdminUser = (id: string) => updateConfig({ adminTeam: getAdminTeam().filter((x: any) => x.id !== id) });

  // Lo guarda el servidor (tesoreria_movimiento), que toca solo esa cuenta y
  // lo deja en la auditoría. Antes reescribía la configuración entera
  // (save_config, solo del dueño): a cualquiera del equipo le fallaba en
  // silencio, y la fila 'internal' con userId 'admin' no entraba a la base.
  const registerInternalMovement = async (amt: number, curr: string, type: 'credit' | 'debit', reason: string, accId: string, refId?: string): Promise<ResTesoreria> => {
    const d = await postAdminData({ action: 'tesoreria_movimiento', accountId: accId, currency: curr, type, amount: amt, reason, refId: refId || null });
    return d?.ok ? { ok: true } : { ok: false, error: d?.error || 'No se pudo registrar el movimiento.' };
  };
  // Al aprobar un cargue o un retiro, la cuenta de tesorería de esa moneda
  // se mueve igual. Si no hay cuenta registrada, no hay nada que mover.
  const moverCuentaTesoreria = (tx: any, type: 'credit' | 'debit') => {
    if (!tx || !(config.treasuryAccounts || []).some((a: any) => a.currency === tx.currency)) return;
    void postAdminData({ action: 'tesoreria_movimiento', currency: tx.currency, type, amount: Number(tx.amount), reason: type === 'credit' ? 'Cargue aprobado' : 'Retiro completado', refId: tx.id });
  };

  const updateBankList = (country: string, banks: BankDetail[]) => {
    updateConfig({ bankingOptions: { ...bankingOptions, [country]: banks } });
  };

  const restoreDatabase = (json: any): boolean => {
    try {
      if (!json || typeof json !== 'object') return false;
      if (json.users) lsSaveUsers(json.users);
      if (json.transactions) lsSaveTransactions(json.transactions);
      if (json.config) updateConfig(json.config);
      fetchData();
      return true;
    } catch { return false; }
  };

  const sendCuypayPayment = async (recipientCode: string, amount: number, currency: string): Promise<{ error?: string; desconocido?: boolean }> => {
    if (!currentUser) return { error: 'No autenticado' };
    if (!amount || !isFinite(amount) || amount <= 0) return { error: 'Monto inválido' };
    if (!recipientCode || typeof recipientCode !== 'string') return { error: 'Código de destinatario inválido' };
    const VALID_CURRENCIES = ['USD', 'COP', 'CLP', 'MXN', 'PEN'];
    if (!VALID_CURRENCIES.includes(currency)) return { error: 'Moneda no soportada' };

    if (!isSupabaseConfigured) {
      const recipient = users.find(u => u.ownReferralCode?.toUpperCase() === recipientCode.toUpperCase() && u.id !== currentUser.id);
      if (!recipient) return { error: 'Usuario no encontrado' };
      const senderBal = currentUser.balances[currency] || 0;
      if (senderBal < amount) return { error: 'Saldo insuficiente' };
      const senderNewBal = { ...currentUser.balances, [currency]: senderBal - amount };
      const recipientNewBal = { ...recipient.balances, [currency]: (recipient.balances[currency] || 0) + amount };
      lsUpsertUser({ ...currentUser, balances: senderNewBal });
      lsUpsertUser({ ...recipient, balances: recipientNewBal });
      lsInsertTx({ userId: currentUser.id, userName: currentUser.name, type: 'pay_sent', initials: 'PA', title: `PAY a ${recipient.name}`, date: new Date().toLocaleDateString(), amount, currency, status: 'Completado', recipientName: recipient.name });
      lsInsertTx({ userId: recipient.id, userName: recipient.name, type: 'pay_received', initials: 'PR', title: `PAY de ${currentUser.name}`, date: new Date().toLocaleDateString(), amount, currency, status: 'Completado', senderName: currentUser.name });
      setCurrentUser(prev => prev ? { ...prev, balances: senderNewBal } : prev);
      fetchData();
      return {};
    }

    // Verify session — warn only; fallback-logged users (no Supabase session) still proceed via anon writes
    // getSession can hang indefinitely when Supabase Auth is misconfigured — hard timeout at 3s
    const { data: { session } } = await Promise.race([
      supabase.auth.getSession(),
      new Promise<any>((_, rej) => setTimeout(() => rej(new Error('getSession_timeout')), 3000)),
    ]).catch(() => ({ data: { session: null } }));
    if (!session) {
      console.warn('[sendCuypayPayment] No Supabase session — using anon writes (RPC will be skipped)');
    }

    // Look up recipient from local users state (populated by fetchData from Supabase)
    let recipient: any = users.find(u => u.ownReferralCode?.toUpperCase() === recipientCode.toUpperCase() && u.id !== currentUser.id);
    if (!recipient) {
      // Con RLS estricta el cliente ya no ve a otros usuarios: se resuelve el
      // destinatario en el servidor (solo id + nombre). El RPC cuypay_transfer
      // igual re-valida el destino por código, así que esto es solo para la UI.
      try {
        const SURL = SUPABASE_URL_FOR_FN; const SKEY = SUPABASE_ANON_FOR_FN; const token = getStoredToken();
        const r = await fetch(`${SURL}/functions/v1/admin-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SKEY, Authorization: token ? `Bearer ${token}` : `Bearer ${SKEY}` },
          body: JSON.stringify({ action: 'lookup_recipient', code: recipientCode.toUpperCase() }),
        }).then(x => x.json()).catch(() => null);
        if (r?.found && r.id && r.id !== currentUser.id) recipient = { id: r.id, name: r.name, balances: {} };
      } catch { /* red → cae al 'no encontrado' */ }
    }
    if (!recipient) return { error: 'Usuario no encontrado' };
    if (!recipient.balances) recipient.balances = {};

    const senderBal = currentUser.balances[currency] || 0;
    if (senderBal < amount) return { error: 'Saldo insuficiente' };

    const senderNewBal = { ...currentUser.balances, [currency]: senderBal - amount };
    const recipientNewBal = { ...recipient.balances, [currency]: (recipient.balances[currency] || 0) + amount };

    // Capture IDs before any async work (closure safety)
    const snapSenderId = currentUser.id;
    const snapSenderName = currentUser.name || '';
    const snapRecipientId = recipient.id;
    const snapRecipientName = recipient.name || recipient.companyName || '';
    const now = new Date().toLocaleDateString();

    // Apply optimistic UI immediately
    const optimisticTxId = Date.now();
    setCurrentUser(prev => prev ? { ...prev, balances: senderNewBal } : prev);
    setUsers(prev => prev.map(u =>
      u.id === snapRecipientId ? { ...u, balances: recipientNewBal } : u
    ));
    setTransactions(prev => [{
      id: optimisticTxId, userId: snapSenderId, userName: snapSenderName,
      type: 'pay_sent', initials: 'PA', title: `PAY a ${snapRecipientName}`,
      date: now, amount, currency, status: 'Completado', recipientName: snapRecipientName,
    } as any, ...prev]);

    // Re-fetch real balances and transactions from Supabase after writes
    const refreshAll = async () => {
      try {
        const [{ data: uData }, { data: tData }] = await Promise.all([
          supabase.from('users').select('*'),
          supabase.from('transactions').select('*'),
        ]);
        if (uData) {
          const mapped = (uData as any[]).map(mapSupabaseUser);
          setUsers(mapped);
          const freshSender = mapped.find((u: User) => u.id === snapSenderId);
          if (freshSender) setCurrentUser(prev => prev ? { ...prev, balances: freshSender.balances } : prev);
        }
        if (tData?.length) {
          const mapped = tData.map((t: any) => ({
            id: t.id, userId: t.user_id, type: t.type,
            amount: Number(t.amount), currency: t.currency, status: t.status,
            ...t.raw_data,
          }));
          setTransactions(mapped.sort(((a:any,b:any)=> (new Date(b.createdAt??b.created_at??b.date??0).getTime()||0) - (new Date(a.createdAt??a.created_at??a.date??0).getTime()||0))));
        }
      } catch { /* ignore */ }
    };

    // Deshace lo optimista (saldo propio, saldo del destinatario y la fila
    // "Completado"). Revisión del 6 nov: solo se hacía en el rechazo de
    // negocio; si el RPC fallaba por infraestructura (red, permiso, función
    // no desplegada) o no respondía a tiempo, la pantalla se quedaba con el
    // saldo descontado y un pago "Completado" que el servidor no había hecho
    // (o no había confirmado). Si sí salió, el refresco de después lo trae.
    const revertirOptimista = () => {
      setCurrentUser(prev => prev ? { ...prev, balances: currentUser.balances } : prev);
      setUsers(prev => prev.map(u => u.id === snapRecipientId ? { ...u, balances: recipient.balances } : u));
      setTransactions(prev => prev.filter((t: any) => t.id !== optimisticTxId));
    };

    // cuypay_transfer (SECURITY DEFINER) does everything atomically server-side:
    // debits sender, credits recipient, inserts pay_sent + pay_received tx records.
    try {
      const rpcResult = await Promise.race([
        supabase.rpc('cuypay_transfer', {
          p_sender_id: snapSenderId,
          p_recipient_code: recipientCode.toUpperCase(),
          p_amount: amount,
          p_currency: currency,
        }),
        // 25 s: con 10 s, en una red lenta se cortaba un pago que el servidor
        // sí estaba haciendo, y la pantalla invitaba a repetirlo.
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('rpc_timeout')), 25000)),
      ]);
      const { data: rpcData, error: rpcError } = rpcResult as any;
      if (rpcError) {
        // Any infrastructure error (function not found 42883, permission 42501, network, etc.)
        // → fall through to direct writes. Only business-logic errors inside rpcData block us.
        console.warn('[pay] RPC infrastructure error, falling back to direct writes:', rpcError.code, rpcError.message);
      } else if (rpcData?.error) {
        const MSG: Record<string, string> = {
          no_recipient: 'Destinatario no encontrado',
          no_funds: 'Saldo insuficiente',
        };
        // Revert optimistic update on business error
        revertirOptimista();
        return { error: MSG[rpcData.error] || rpcData.error };
      } else if (rpcData?.success) {
        await refreshAll();
        return {};
      }
    } catch (e: any) {
      const msg = (e?.message || '') as string;
      if (msg === 'rpc_timeout') {
        // SIN RESPUESTA NO ES "NO SALIÓ". El pago se hace en el servidor y la
        // respuesta pudo perderse con el pago ya hecho. Antes se decía "tu
        // saldo no se movió, reintenta", y el reintento lo duplicaba.
        // Tampoco se deja la fila optimista "Completado": no sabemos si salió.
        revertirOptimista();
        refreshAll().catch(() => {});
        return { desconocido: true, error: 'No pudimos confirmar el pago a tiempo. Puede que sí haya salido: revisa tus Movimientos antes de repetirlo.' };
      }
      console.warn('[pay] RPC exception:', msg);
    }

    // Acá había un respaldo que, si el RPC daba timeout o no estaba
    // desplegado, ESCRIBÍA LOS SALDOS DIRECTO desde el navegador:
    // supabase.from('users').update({ balances: ... }). Con importes
    // calculados en el cliente y la validación de fondos también en el
    // cliente. Quien controla el navegador controla las dos cosas.
    //
    // Mover dinero es exclusivamente del servidor. Si el RPC no responde, el
    // pago no ocurre y se dice: es mejor que el usuario reintente a que el
    // saldo lo escriba la pantalla.
    revertirOptimista();
    refreshAll().catch(() => {});
    return { error: 'No pudimos completar el pago en este momento. Revisa tus Movimientos antes de repetirlo.' };
  };

  const deleteUser = async (id: string): Promise<{ error?: string }> => {
    if (!id) return { error: 'ID requerido' };
    setUsers(prev => prev.filter(u => u.id !== id));
    setTransactions(prev => prev.filter(t => t.userId !== id));
    if (!isSupabaseConfigured) {
      const ls = lsGetUsers().filter(u => u.id !== id);
      lsSaveUsers(ls);
      return {};
    }
    // Helper: run promise with a hard timeout; never throws.
    const safe = (p: Promise<any>, ms = 4000) =>
      Promise.race([p, new Promise(r => setTimeout(r, ms))]).catch(() => {});

    const isSelf = currentUserRef.current?.id === id;
    const action = isSelf ? 'delete_self' : 'delete_user';
    const body = isSelf ? { action } : { action, userId: id };

    // Fetch directo para poder mandar el JWT del admin en el header. Borrar a
    // OTRO exige el código 2FA en el servidor: se pide y se repite la llamada.
    const SURL = (import.meta.env.VITE_SUPABASE_URL as string) || '';
    const SKEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || '';
    const authHeader2 = `Bearer ${getStoredToken() ?? SKEY}`;
    const llamar = (otp?: string) => safe(
      fetch(`${SURL}/functions/v1/admin-data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': SKEY, 'Authorization': authHeader2 },
        body: JSON.stringify(otp ? { ...body, otp } : body),
      }).then(async r => {
        const d = await r.json().catch(() => ({}));
        return { respondio: true, ok: r.ok, ...d };
      }), 6000,
    ) as Promise<any>;
    const result: any = await conCodigo2fa(llamar).catch(() => undefined);

    if (result?.respondio) {
      // El servidor contestó: su respuesta es la decisión. Antes, si decía que
      // NO (sin permiso, sin 2FA), el navegador borraba igual las filas
      // directo en la base: una puerta trasera que se saltaba el permiso, el
      // 2FA y la auditoría.
      return result.ok && !result.error ? {} : { error: String(result.error ?? 'No se pudo eliminar la cuenta.') };
    }
    // Sin respuesta del servidor: no se borra nada, tampoco la propia cuenta.
    // Antes la propia tenía un "respaldo" que borraba directo en la base y
    // respondía éxito: se saltaba el 2FA y la regla de no borrar una cuenta
    // con saldo que exige delete_self (y la pantalla decía "eliminada" aunque
    // la base lo hubiera rechazado). Si el servidor no contestó, se reintenta.
    void isSelf;
    return { error: 'No hubo respuesta del servidor. No se eliminó nada; intenta de nuevo.' };
  };

  const sendPasswordReset = async (email: string, captchaToken?: string) => {
    if (!isSupabaseConfigured) return;
    // Sin contraseñas no hay nada que recuperar (22 dic).
    if (SOLO_GOOGLE_APPLE) return;
    // redirectTo: el enlace del correo debe regresar a ESTA app para que el
    // usuario fije su nueva contraseña (si no, cae en el sitio por defecto).
    await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin, ...(captchaToken ? { captchaToken } : {}) });
  };

  // Fijar la nueva contraseña tras abrir el enlace de recuperación.
  const setNewPassword = async (newPassword: string): Promise<string | null> => {
    if (!isSupabaseConfigured) return 'Sin conexión';
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) return error.message;
    setIsPasswordRecovery(false);
    recoveryRef.current = false;
    olvidarEnlaceClave();
    // Se CIERRA la sesión de recuperación: obliga a iniciar sesión de verdad,
    // con contraseña + 2FA + código de correo. Si se dejara abierta, el enlace
    // del correo seguiría siendo una entrada al panel sin segundo factor.
    try { await supabase.auth.signOut(); } catch { /* */ }
    setCurrentUser(null);
    return null;
  };

  const markNotificationsRead = () => {
    if (!currentUser) return;
    const updated = (currentUser.notifications || []).map((n: any) => ({ ...n, read: true }));
    // Las notificaciones viven en raw_data. Persistir con updateUserRawData
    // (escribe SOLO raw_data, confirma la fila y cae al edge si la RLS/candado
    // de columnas sensibles bloquea) — con updateUserProfile/saveUser el
    // candado rechazaba TODO el update si el saldo en memoria estaba viejo, y
    // el "leído" no se guardaba: al recargar volvían a salir sin leer.
    updateUserRawData(currentUser.id, { notifications: updated }).catch(() => {});
  };

  // Agrega varias notificaciones de una (dedup por id estable). Devuelve
  // cuántas NUEVAS se agregaron — la UI lo usa para sonar/animar solo cuando
  // realmente llega algo nuevo. Ids estables (ej. 'txdone-123') evitan que
  // el poll cada 10s vuelva a crear la misma notificación.
  const mergeNotifications = (news: Array<{ id: string; type?: string; title: string; message: string }>): number => {
    if (!currentUser || !news?.length) return 0;
    const existing = (currentUser.notifications || []) as any[];
    const existingIds = new Set(existing.map(x => String(x.id)));
    const toAdd = news.filter(n => !existingIds.has(String(n.id)));
    if (!toAdd.length) return 0;
    const stamped = toAdd.map(n => ({
      type: 'success', read: false,
      date: new Date().toLocaleDateString('es-CO'),
      ...n,
    }));
    const updated = [...stamped, ...existing].slice(0, 50);
    updateUserRawData(currentUser.id, { notifications: updated }).catch(() => {});
    return toAdd.length;
  };

  const deleteNotification = (id: string | number) => {
    if (!currentUser) return;
    const updated = (currentUser.notifications || []).filter((n: any) => String(n.id) !== String(id));
    updateUserRawData(currentUser.id, { notifications: updated }).catch(() => {});
  };

  const clearNotifications = () => {
    if (!currentUser) return;
    updateUserRawData(currentUser.id, { notifications: [] }).catch(() => {});
  };

  return (
    <DatabaseContext.Provider value={{
      currentUser, isAuthLoading, users, transactions, syncError, registerUser, updateUserProfile, updateUserRawData, actualizarListaRaw, loginUser, loginWithGoogle, loginConProveedor, logoutUser,
      getBalance, bumpLocalBalance, addLocalTx, getPersonalMovements, getUserNotifications, markNotificationsRead,
      mergeNotifications, deleteNotification, clearNotifications,
      requestDeposit, requestWithdrawal, performConversion, approveDeposit, rejectDeposit,
      completeWithdrawal, rejectWithdrawal, verifyUser, toggleUserBlock, isOnline, dataReady, refreshData: fetchData,
      bankingOptions, treasuryAccounts, getAllUsers, resumenUsuarios, obligaciones, buscarUsuarios, asegurarUsuarios, getAllTransactions, updateTxStatus, getAllPendingDeposits, getAllPendingWithdrawals,
      getTransactionHistory, getAdminTeam, addAdminUser, updateAdminUser, deleteAdminUser, deleteUser, registerInternalMovement,
      updateBankList, restoreDatabase, sendPasswordReset, isPasswordRecovery, setNewPassword, sendCuypayPayment,
      mfaPending, mfaErrorDetail, loginErrorDetail, completeMFALogin, cancelMFALogin, ultimoCierre,
      getLoginError: () => loginErrorRef.current, getMfaError: () => mfaErrorRef.current,
      emailStepPending, completeEmailLogin, resendEmailCode, startEmailStep, accountLocked,
      mfaCuenta: enmascararCorreo(pendingMFAProfile?.email),
      // Tras cambiar el correo de acceso: la pantalla seguía mostrando el
      // anterior (el perfil en memoria no se recarga solo) y el token de la
      // sesión traía el correo viejo. Se actualizan los dos.
      correoCambiado: async (email: string) => {
        setCurrentUser(prev => prev ? { ...prev, email } as any : prev);
        if (isSupabaseConfigured) { try { await supabase.auth.refreshSession(); } catch { /* el token se renueva solo después */ } }
      },
      passkeyPending, mfaPasos, loginConPasskey,
      enrollMFA, verifyMFAEnrollment, unenrollMFA, getMFAStatus, verifyMfaCode, verificarCodigo2fa,
    }}>
      {children}
    </DatabaseContext.Provider>
  );
};

export const useDatabase = () => {
  const context = useContext(DatabaseContext);
  if (!context) throw new Error('useDatabase must be used within DatabaseProvider');
  return context;
};
