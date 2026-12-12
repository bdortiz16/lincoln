import React, { Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import { ExchangeRateProvider } from './context/ExchangeRateContext';
import { SystemConfigProvider } from './context/SystemConfigContext';
import { DatabaseProvider } from './context/DatabaseContext';
import { ThemeProvider } from './context/ThemeContext';
import { lazyNamed } from './lib/lazyRetry';
import { panelDeLaDireccion, redireccionAlPanel } from './lib/rutaPanel';
import { registrarSW } from './components/pushLincoin';
import { AvisoVersionNueva } from './components/AvisoVersionNueva';

// Service worker: lo único que hace es recibir notificaciones push con la app
// cerrada. No cachea nada a propósito — ver public/sw.js.
registrarSW();

// Los paneles de admin se descargan solo en sus rutas: un cliente no los baja.
const PersonasAdminApp = lazyNamed(() => import('./components/AdminPersonas/PersonasAdminApp'), 'PersonasAdminApp');
const AdminEmpresasApp = lazyNamed(() => import('./components/AdminEmpresasApp'), 'AdminEmpresasApp');

// Hidden admin URL: /admin-personas — runs in TOTAL isolation,
// no Empresas providers, no Empresas auth.
// En admin.lincoin.me la dirección decide igual (lib/rutaPanel.ts).
// Las direcciones viejas del panel en lincoin.me mandan al subdominio antes
// de montar nada (lib/rutaPanel.ts, 11 dic).
const irAlPanel = typeof window !== 'undefined' ? redireccionAlPanel() : null;
if (irAlPanel) { try { window.location.replace(irAlPanel); } catch { /* */ } }
const panelActual = typeof window !== 'undefined' && !irAlPanel ? panelDeLaDireccion() : null;
const isPersonasAdminRoute = panelActual === 'personas';

// /admin-empresas (y /admin): panel admin de la app con SU PROPIO login,
// aislado del routing de la app de clientes (evita los bugs de ingreso
// por redirecciones de rol/splash). OJO: chequear DESPUÉS de personas —
// '/admin-personas' también empieza por '/admin'.
const isEmpresasAdminRoute = panelActual === 'empresas';

// /colaboradores: el mismo panel aislado, con la entrada del equipo interno
// (correo que asignó el dueño + 2FA obligatorio). Las secciones las decide el
// servidor según las funciones de cada colaborador.
const isColaboradoresRoute = panelActual === 'colaboradores';

// /desbloquear: la página del enlace del correo de bloqueo. Va sola, sin
// providers ni sesión: quien está bloqueado justamente no puede entrar.
const DesbloquearCuenta = lazyNamed(() => import('./components/DesbloquearCuenta'), 'DesbloquearCuenta');
const isDesbloquearRoute =
  typeof window !== 'undefined' &&
  /^\/desbloquear\/?$/.test(window.location.pathname);

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: any) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#F8FAFC', padding: '2rem', fontFamily: 'sans-serif' }}>
          <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '1rem', padding: '2rem', maxWidth: '480px', width: '100%', boxShadow: '0 4px 24px rgba(0,0,0,0.08)' }}>
            <div style={{ color: '#0C0E0D', fontWeight: 800, fontSize: '1.25rem', marginBottom: '0.5rem' }}>Algo salió mal</div>
            <div style={{ color: '#64748b', fontSize: '0.875rem', marginBottom: '1rem' }}>Ocurrió un error inesperado. Por favor recarga la página.</div>
            <details style={{ color: '#94a3b8', fontSize: '0.75rem', marginBottom: '1rem' }}>
              <summary style={{ cursor: 'pointer' }}>Detalles del error</summary>
              <pre style={{ marginTop: '0.5rem', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{this.state.error.message}</pre>
            </details>
            <button onClick={() => window.location.reload()} style={{ background: '#0C0E0D', color: 'white', border: 'none', borderRadius: '0.75rem', padding: '0.75rem 1.5rem', fontWeight: 700, fontSize: '0.875rem', cursor: 'pointer', width: '100%' }}>
              Recargar página
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#070808' }} />}>
      {irAlPanel ? (
        // Yendo a admin.lincoin.me: no se monta la app de clientes.
        <div style={{ minHeight: '100vh', background: '#070808' }} />
      ) : isDesbloquearRoute ? (
        <DesbloquearCuenta />
      ) : isPersonasAdminRoute ? (
        // 🔒 Admin Personas: independiente, sin providers de Empresas
        <PersonasAdminApp />
      ) : isEmpresasAdminRoute || isColaboradoresRoute ? (
        // 🏢🔒 Admin Empresas: login propio + AdminDashboard, sin pasar
        // por la landing ni el routing por roles de App.tsx
        <AdminEmpresasApp />
      ) : (
        // 🏢 Flujo normal (Empresas + Landing + Login + Dashboards)
        <ThemeProvider>
          <SystemConfigProvider>
            <DatabaseProvider>
              <ExchangeRateProvider>
                <App />
              </ExchangeRateProvider>
            </DatabaseProvider>
          </SystemConfigProvider>
        </ThemeProvider>
      )}
      </Suspense>
      {/* Si se publicó una versión nueva con la pestaña abierta, se avisa. */}
      <AvisoVersionNueva />
    </ErrorBoundary>
  </React.StrictMode>
);