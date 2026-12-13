import { NavLink, Outlet } from "react-router-dom";

// Pantallas de /admin. Para sumar una, agregar una entrada acá y su ruta en App.jsx.
const SECCIONES = [
  { a: "/admin/importar", texto: "Importar" },
];

// Layout de /admin: menú interno y, debajo, la pantalla elegida.
export default function Admin() {
  return (
    <>
      <nav className="admin-menu">
        {SECCIONES.map((s) => (
          <NavLink key={s.a} to={s.a} className={({ isActive }) => `page-btn${isActive ? " activa" : ""}`}>
            {s.texto}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  );
}
