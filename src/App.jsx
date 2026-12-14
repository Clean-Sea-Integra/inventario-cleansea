import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { SIN_PERMISO } from "./lib/supabase";
import { escucharSesion, leerPerfil, salir, tieneClaveTemporal } from "./api/sesion";
import CambiarClave from "./pages/login/CambiarClave";
import Login from "./pages/login/Login";
import Tablero from "./pages/tablero/Tablero";
import Equipos from "./pages/equipos/Equipos";
import Ficha from "./pages/equipos/Ficha";
import Stock from "./pages/stock/Stock";
import Remitos from "./pages/remitos/Remitos";
import Mantenimiento from "./pages/mantenimiento/Mantenimiento";

// Lo que usan pocas personas o pocas veces se descarga recién al entrar, para que la primera carga pese menos.
const Remito = lazy(() => import("./pages/remitos/Remito"));
const FormRemito = lazy(() => import("./pages/remitos/FormRemito"));
const Admin = lazy(() => import("./pages/admin/Admin"));
const Usuarios = lazy(() => import("./pages/admin/Usuarios"));
const Ubicaciones = lazy(() => import("./pages/admin/Ubicaciones"));
const Articulos = lazy(() => import("./pages/admin/Articulos"));
const Familias = lazy(() => import("./pages/admin/Familias"));
const Historial = lazy(() => import("./pages/admin/Historial"));
const Importar = lazy(() => import("./pages/importar/Importar"));

const PORTAL_URL = "https://integra.terra-mare.com.ar";

// Qué puede hacer cada rol, para que quien no tiene botones sepa por qué.
const ROLES = {
  admin: "administrador",
  operador: "operador: carga y mueve equipos y stock",
  receptor: "receptor: confirma remitos",
  consulta: "consulta: solo lectura",
};

// Título de la pestaña según la pantalla.
const TITULOS = { equipos: "Equipos", stock: "Stock", remitos: "Remitos", mantenimiento: "Mantenimiento", admin: "Admin" };
// Una dirección mal escrita (por ejemplo, "/equipos/%") no se puede decodificar: va tal cual.
function legible(texto) {
  try {
    return decodeURIComponent(texto);
  } catch {
    return texto;
  }
}
function tituloDe(pathname, hayPerfil) {
  const [pantalla, detalle] = pathname.split("/").filter(Boolean);
  if (pantalla === "confirmar") return "Enlace del sistema anterior · Inventario · Clean Sea";
  const nombre = pantalla ? TITULOS[pantalla] ?? "Inventario" : "Tablero";
  const base = "Inventario · Clean Sea";
  if (!hayPerfil) return base;
  return detalle && pantalla !== "admin" ? `${legible(detalle)} · ${nombre} · ${base}` : `${nombre} · ${base}`;
}

// Iniciales para el cuadrito de la barra: las de las dos primeras palabras del nombre, o la del mail.
function iniciales(texto) {
  const palabras = texto.split(/[\s@._-]+/).filter(Boolean);
  return palabras.slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "?";
}

// "Cargando…" que, si tarda, avisa que puede faltar la conexión.
function Cargando() {
  const [tarda, setTarda] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setTarda(true), 8000);
    return () => clearTimeout(t);
  }, []);
  return (
    <Aviso titulo="Cargando…">
      {tarda && <p>Está tardando más de lo normal. Revisá tu conexión: si no se arregla solo, recargá la página.</p>}
    </Aviso>
  );
}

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
  const [vencida, setVencida] = useState(false);
  const [saliendo, setSaliendo] = useState(false);
  const revisar = useRef(null);
  const userId = sesion?.user.id;
  const { pathname } = useLocation();

  useEffect(() => escucharSesion((nueva, seVencio) => {
    setSesion(nueva);
    setSaliendo(false);
    if (nueva) {
      setVencida(false);
    } else {
      if (seVencio) setVencida(true);
      setLectura(null);
      setCambiandoClave(false);
    }
  }), []);

  useEffect(() => {
    if (!userId) return;
    let vigente = true;
    leerPerfil()
      .then((perfil) => vigente && setLectura({ userId, intento, perfil }))
      .catch(() => vigente && setLectura({ userId, intento, error: true }));
    return () => { vigente = false; };
  }, [userId, intento]);

  // El perfil se vuelve a leer sin interrumpir lo que se está haciendo: al volver a la pestaña, al cambiar de
  // pantalla y si la base rechaza algo por permisos. Sin esto, a quien le sacan el acceso con la app abierta la
  // base le devuelve todo vacío y parece que se borró el inventario.
  useEffect(() => {
    if (!userId) return;
    let vigente = true;
    let enCurso = false;
    let ultima = Date.now();
    revisar.current = async (minimo) => {
      if (enCurso || Date.now() - ultima < minimo) return;
      enCurso = true;
      try {
        const perfil = await leerPerfil();
        if (vigente) {
          setLectura((l) => {
            const igual = l?.perfil?.rol === perfil?.rol && l?.perfil?.nombre === perfil?.nombre;
            return !l || l.error || igual ? l : { ...l, perfil };
          });
        }
      } catch {
        // Sin conexión se sigue con el perfil que ya estaba; el permiso lo controla la base.
      }
      ultima = Date.now();
      enCurso = false;
    };
    const alVolver = () => { if (document.visibilityState === "visible") revisar.current(5000); };
    const porPermiso = () => revisar.current(0);
    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener(SIN_PERMISO, porPermiso);
    return () => {
      vigente = false;
      revisar.current = null;
      document.removeEventListener("visibilitychange", alVolver);
      window.removeEventListener(SIN_PERMISO, porPermiso);
    };
  }, [userId]);

  useEffect(() => { revisar.current?.(15000); }, [pathname]);

  const conPerfil = Boolean(sesion) && lectura?.userId === userId && Boolean(lectura.perfil);
  useEffect(() => {
    document.title = sesion ? tituloDe(pathname, conPerfil) : "Ingresar · Inventario Clean Sea";
  }, [pathname, sesion, conPerfil]);

  if (sesion === undefined) return <Cargando />;
  // Los enlaces de confirmación del sistema anterior: se explica en vez de caer en Equipos sin motivo.
  if (pathname.startsWith("/confirmar/")) {
    return (
      <Aviso titulo="Este enlace es del sistema anterior">
        <p>Los remitos ya no se confirman con ese enlace. Entrá al inventario, abrí Remitos y confirmá la recepción desde ahí.</p>
        <a className="btn" href="/" style={{ display: "inline-block", textDecoration: "none", color: "#fff" }}>Ir al inventario</a>
      </Aviso>
    );
  }
  if (!sesion) return <Login vencida={vencida} />;

  const lista = lectura?.userId === userId && lectura.intento === intento;
  const perfil = lista ? lectura.perfil : null;
  const claveTemporal = tieneClaveTemporal(sesion);
  const nombreUsuario = perfil?.nombre ?? sesion.user.email;

  let contenido;
  if (claveTemporal) {
    contenido = <CambiarClave email={sesion.user.email} obligatorio />;
  } else if (!lista) {
    contenido = <Cargando />;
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
        <p>Entraste con <strong>{sesion.user.email}</strong>.</p>
      </Aviso>
    );
  } else {
    contenido = (
      <>
        <div className="hero">
          <div className="hero-eyebrow">Sistema de inventario</div>
          <div className="hero-sesion">{nombreUsuario} · {ROLES[perfil.rol] ?? perfil.rol}</div>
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
        <Suspense fallback={<Cargando />}>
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
        </Suspense>
      </>
    );
  }

  return (
    <>
      <header className="portalbar">
        <div className="portalbar-izq">
          <img src="/integra-isotipo-white.svg" alt="INTEGRA" className="portalbar-isotipo" />
          <span className="portalbar-marca">Clean Sea <span className="portalbar-modulo">· Inventario</span></span>
        </div>
        <div className="portalbar-der">
          <span className="portalbar-sep" />
          <span className="portalbar-avatar" aria-hidden="true">{iniciales(nombreUsuario)}</span>
          <span className="portalbar-usuario">{nombreUsuario}</span>
          <a className="portalbar-link" href={PORTAL_URL} aria-label="Volver al portal">
            <span className="solo-ancho">Volver al portal</span>
            <span className="solo-angosto">Portal</span>
          </a>
          {!claveTemporal && (
            <button className="portalbar-boton" aria-label="Cambiar contraseña" onClick={() => setCambiandoClave(true)}>
              <span className="solo-ancho">Cambiar contraseña</span>
              <span className="solo-angosto">Clave</span>
            </button>
          )}
          <span className="portalbar-sep" />
          <button className="portalbar-boton" aria-label="Cerrar sesión" disabled={saliendo}
            onClick={() => { setSaliendo(true); salir(); }}>
            <span className="solo-ancho">Cerrar sesión</span>
            <span className="solo-angosto">Salir</span>
          </button>
        </div>
      </header>
      {contenido}
      {cambiandoClave && !claveTemporal && (
        <CambiarClave email={sesion.user.email} onCerrar={() => setCambiandoClave(false)} />
      )}
    </>
  );
}
