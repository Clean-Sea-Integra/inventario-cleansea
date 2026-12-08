import { useEffect, useState } from "react";
import { supabase } from "./lib/supabase";
import { leerPerfil, salir } from "./api/sesion";
import Login from "./pages/login/Login";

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
  const userId = sesion?.user.id;

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_evento, nueva) => {
      setSesion(nueva);
      if (!nueva) setLectura(null);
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

  let contenido;
  if (!lista) {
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
      <Aviso titulo="En construcción">
        <p>Estamos armando el nuevo módulo de inventario.</p>
      </Aviso>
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
          <button className="back-btn" onClick={salir}>Salir</button>
        </div>
      </header>
      {contenido}
    </>
  );
}
