import { useEffect, useState } from "react";
import { Navigate, NavLink, Route, Routes } from "react-router-dom";
import { supabase } from "./lib/supabase";
import { leerPerfil, salir, tieneClaveTemporal } from "./api/sesion";
import CambiarClave from "./pages/login/CambiarClave";
import Login from "./pages/login/Login";
import Tablero from "./pages/tablero/Tablero";
import Equipos from "./pages/equipos/Equipos";
import Ficha from "./pages/equipos/Ficha";
import Stock from "./pages/stock/Stock";
import Remitos from "./pages/remitos/Remitos";
import Remito from "./pages/remitos/Remito";
import FormRemito from "./pages/remitos/FormRemito";
import Mantenimiento from "./pages/mantenimiento/Mantenimiento";
import Admin from "./pages/admin/Admin";
import Usuarios from "./pages/admin/Usuarios";
import Ubicaciones from "./pages/admin/Ubicaciones";
import Articulos from "./pages/admin/Articulos";
import Familias from "./pages/admin/Familias";
import Historial from "./pages/admin/Historial";
import Importar from "./pages/importar/Importar";

const PORTAL_URL = "https://clean-sea-portal.vercel.app";

function Aviso({ titulo, children }) {
  return (
    <main className="aviso">
      <h1>{titulo}</h1>
      {children}
    </main>
  );
}

export default function App() {
  // undefined: todavía no se sabe; null: sin sesión.
  const [sesion, setSesion] = useState(undefined);
  // Resultado de la última lectura del perfil, y para qué usuario e intento fue.
  const [lectura, setLectura] = useState(null);
  const [intento, setIntento] = useState(0);
  const [cambiandoClave, setCambiandoClave] = useState(false);
  const userId = sesion?.user.id;

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_evento, nueva) => {
      setSesion(nueva);
      if (!nueva) {
        setLectura(null);
        setCambiandoClave(false);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!userId) return;
    let vigente = true;
    leerPerfil(userId)
      .then((perfil) => vigente && setLectura({ userId, intento, perfil }))
      .catch(() => vigente && setLectura({ userId, intento, error: true }));
    return () => { vigente = false; };
  }, [userId, intento]);

  if (sesion === undefined) return <Aviso titulo="Cargando…" />;
  if (!sesion) return <Login />;

  const lista = lectura?.userId === userId && lectura.intento === intento;
  const perfil = lista ? lectura.perfil : null;
  const claveTemporal = tieneClaveTemporal(sesion);

  let contenido;
  if (claveTemporal) {
    contenido = <CambiarClave email={sesion.user.email} obligatorio />;
  } else if (!lista) {
    contenido = <Aviso titulo="Cargando…" />;
  } else if (lectura.error) {
    contenido = (
      <Aviso titulo="No se pudo cargar tu perfil">
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => setIntento(intento + 1)}>Reintentar</button>
      </Aviso>
    );
  } else if (!perfil) {
    contenido = (
      <Aviso titulo="Sin acceso">
        <p>Tu cuenta no tiene permiso para el inventario. Pedile acceso al administrador.</p>
      </Aviso>
    );
  } else {
    contenido = (
      <>
        <div className="hero">
          <div className="hero-eyebrow">Sistema de inventario</div>
          <h1 className="hero-title">Equipamiento <span>operativo</span></h1>
          <nav className="tabs">
            <NavLink to="/" end className="tab-btn">Tablero</NavLink>
            <NavLink to="/equipos" className="tab-btn">Equipos</NavLink>
            <NavLink to="/stock" className="tab-btn">Stock</NavLink>
            <NavLink to="/remitos" className="tab-btn">Remitos</NavLink>
            <NavLink to="/mantenimiento" className="tab-btn">Mantenimiento</NavLink>
            {perfil.rol === "admin" && <NavLink to="/admin" className="tab-btn">Admin</NavLink>}
          </nav>
        </div>
        <Routes>
          <Route path="/" element={<Tablero />} />
          <Route path="/equipos" element={<Equipos rol={perfil.rol} />} />
          <Route path="/equipos/:codigo" element={<Ficha rol={perfil.rol} />} />
          <Route path="/stock" element={<Stock rol={perfil.rol} />} />
          <Route path="/remitos" element={<Remitos rol={perfil.rol} />} />
          {/* Solo para no mostrar la pantalla: el permiso lo controla la base. */}
          <Route path="/remitos/nuevo" element={["operador", "admin"].includes(perfil.rol)
            ? <FormRemito />
            : <Navigate to="/remitos" replace />} />
          <Route path="/remitos/:numero" element={<Remito rol={perfil.rol} />} />
          <Route path="/mantenimiento" element={<Mantenimiento rol={perfil.rol} />} />
          {/* Solo para no mostrar la pantalla: el permiso lo controla la base. */}
          <Route path="/importar" element={<Navigate to="/admin/importar" replace />} />
          {/* Un solo control de rol para todo /admin; las pantallas nuevas se suman como hijas. */}
          <Route path="/admin" element={perfil.rol === "admin" ? <Admin /> : <Navigate to="/equipos" replace />}>
            <Route index element={<Navigate to="usuarios" replace />} />
            <Route path="usuarios" element={<Usuarios />} />
            <Route path="ubicaciones" element={<Ubicaciones />} />
            <Route path="articulos" element={<Articulos />} />
            <Route path="familias" element={<Familias />} />
            <Route path="historial" element={<Historial />} />
            <Route path="importar" element={<Importar />} />
          </Route>
          <Route path="*" element={<Navigate to="/equipos" replace />} />
        </Routes>
      </>
    );
  }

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
        <div className="header-acciones">
          {perfil && <span className="header-nombre">{perfil.nombre}</span>}
          <a className="back-btn" href={PORTAL_URL}>← Volver al portal</a>
          {!claveTemporal && (
            <button className="back-btn" aria-label="Cambiar contraseña" onClick={() => setCambiandoClave(true)}>
              <span className="solo-ancho">Cambiar contraseña</span>
              <span className="solo-angosto">Clave</span>
            </button>
          )}
          <button className="back-btn" onClick={salir}>Salir</button>
        </div>
      </header>
      {contenido}
      {cambiandoClave && !claveTemporal && (
        <CambiarClave email={sesion.user.email} onCerrar={() => setCambiandoClave(false)} />
      )}
    </>
  );
}
