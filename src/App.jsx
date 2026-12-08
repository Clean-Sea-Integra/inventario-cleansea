const PORTAL_URL = "https://clean-sea-portal.vercel.app";

export default function App() {
  return (
    <>
      <header className="header">
        <div className="header-brand">
          <img src="/CS.png" alt="Clean Sea" className="header-logo" />
          <div>
            <div className="header-main">Clean Sea · Inventario</div>
            <div className="header-sub">Equipamiento de respuesta a derrames</div>
          </div>
        </div>
        <a className="back-btn" href={PORTAL_URL}>← Volver al portal</a>
      </header>

      <main className="aviso">
        <h1>En construcción</h1>
        <p>Estamos armando el nuevo módulo de inventario.</p>
      </main>
    </>
  );
}
