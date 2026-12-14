import { NavLink, Outlet } from "react-router-dom";

// Pantallas de /admin. Para sumar una, agregar una entrada acá y su ruta en App.jsx.
// Orden final: Usuarios, Ubicaciones y lugares, Artículos, Familias y subtipos, Historial, Importar (siempre al final).
const SECCIONES = [
  { a: "/admin/usuarios", texto: "Usuarios" },
  { a: "/admin/ubicaciones", texto: "Ubicaciones y lugares" },
  { a: "/admin/articulos", texto: "Artículos" },
  { a: "/admin/familias", texto: "Familias y subtipos" },
  { a: "/admin/historial", texto: "Historial" },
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
