import { useEffect, useState } from "react";
import { guardarPerfil, leerUsuarios, mensajeDeError } from "../../api/admin";
import { fechaHora } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";

const ROLES = [
  { valor: "consulta", texto: "Consulta", ayuda: "solo mira" },
  { valor: "receptor", texto: "Receptor", ayuda: "mira y confirma remitos" },
  { valor: "operador", texto: "Operador", ayuda: "opera equipos, stock y remitos" },
  { valor: "admin", texto: "Admin", ayuda: "todo, incluido /admin" },
];
const textoRol = (rol) => ROLES.find((r) => r.valor === rol)?.texto ?? rol;
// Un admin de Integra sin perfil acá entra igual, solo a mirar: la base lo manda con rol y sin perfil.
const esAdminIntegra = (u) => !u.tiene_perfil && Boolean(u.rol);

// Alta del perfil de una cuenta sin perfil, o edición de uno existente.
function FormPerfil({ usuario, onCerrar, onHecho }) {
  const nuevo = !usuario.tiene_perfil;
  const [nombre, setNombre] = useState(usuario.nombre ?? "");
  const [rol, setRol] = useState(usuario.rol ?? "consulta");
  const [activo, setActivo] = useState(usuario.activo ?? true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  // Solo viaja lo que cambió; en un alta, todo.
  const cambios = {};
  if (nuevo || nombre.trim() !== usuario.nombre) cambios.nombre = nombre;
  if (nuevo || rol !== usuario.rol) cambios.rol = rol;
  if (nuevo || activo !== usuario.activo) cambios.activo = activo;
  const falta = !nombre.trim() || (!nuevo && Object.keys(cambios).length === 0);

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || guardando) return;
    setGuardando(true);
    setError("");
    try {
      await guardarPerfil(usuario.user_id, cambios);
      onHecho();
    } catch (e) {
      setError(mensajeDeError(e));
      setGuardando(false);
    }
  }

  return (
    <Dialogo titulo={nuevo ? "Dar perfil" : "Editar perfil"} fijo={guardando} onCerrar={onCerrar}>
      <form onSubmit={guardar}>
        <p className="dialogo-nota">Cuenta: <strong>{usuario.email}</strong></p>
        <label>
          Nombre
          <input type="text" value={nombre} onChange={(ev) => setNombre(ev.target.value)} required />
        </label>
        <label>
          Rol
          <select value={rol} onChange={(ev) => setRol(ev.target.value)}>
            {ROLES.map((r) => <option key={r.valor} value={r.valor}>{r.texto} ({r.ayuda})</option>)}
          </select>
        </label>
        <label>
          <span>
            <input type="checkbox" checked={activo} onChange={(ev) => setActivo(ev.target.checked)} /> Activo
          </span>
        </label>
        {!activo && <p className="dialogo-nota">Una cuenta inactiva no puede entrar al inventario.</p>}
        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={onCerrar} disabled={guardando}>Cancelar</button>
          <button type="submit" className="btn" disabled={falta || guardando}>
            {guardando ? "Guardando…" : "Guardar"}
          </button>
        </div>
      </form>
    </Dialogo>
  );
}

export default function Usuarios() {
  const [usuarios, setUsuarios] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [editando, setEditando] = useState(null);

  useEffect(() => {
    let vigente = true;
    leerUsuarios()
      .then((d) => vigente && setUsuarios(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudieron cargar los usuarios</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!usuarios) return <main className="aviso"><h1>Cargando usuarios…</h1></main>;

  const sinPerfil = usuarios.filter((u) => !u.tiene_perfil && !esAdminIntegra(u)).length;
  const nombreDe = (id) => usuarios.find((u) => u.user_id === id)?.nombre ?? "otra cuenta";

  return (
    <main className="ficha ancha">
      <section className="ficha-seccion">
        <h2>Usuarios</h2>
        <p>
          Acá se da el rol. En Integra, las cuentas y el módulo Inventario se dan en la plataforma; mientras el
          inventario use su propia base, las cuentas se crean en el panel de Supabase (Authentication → Users).
          Una cuenta nueva no puede entrar hasta que le des un perfil acá, salvo los admin de Integra, que entran
          solo a mirar.
        </p>
        {sinPerfil > 0 && (
          <p className="dialogo-nota">
            <span className="badge badge-amarillo">{sinPerfil} sin perfil</span> No pueden entrar al inventario.
          </p>
        )}
      </section>

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Cuenta</th>
              <th>Nombre</th>
              <th>Rol</th>
              <th>Estado</th>
              <th className="solo-grande">Último cambio</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {usuarios.map((u) => (
              <tr key={u.user_id}>
                <td className="cuenta">{u.email}</td>
                <td>{u.tiene_perfil ? u.nombre : <span className="tenue">—</span>}</td>
                <td>
                  {u.rol ? textoRol(u.rol) : <span className="tenue">—</span>}
                  {esAdminIntegra(u) && <span className="tenue"> (admin de Integra)</span>}
                </td>
                <td>
                  {!u.tiene_perfil && !esAdminIntegra(u)
                    ? <span className="badge badge-amarillo">Sin perfil</span>
                    : <span className={`badge ${u.activo || esAdminIntegra(u) ? "badge-verde" : "badge-rojo"}`}>{u.activo || esAdminIntegra(u) ? "Activo" : "Inactivo"}</span>}
                </td>
                <td className="solo-grande">
                  {u.actualizado_en
                    ? <>{fechaHora(u.actualizado_en)} <span className="tenue">por {nombreDe(u.actualizado_por)}</span></>
                    : <span className="tenue">—</span>}
                </td>
                <td className="derecha">
                  <button className="page-btn" onClick={() => setEditando(u)}>
                    {u.tiene_perfil ? "Editar" : "Dar perfil"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editando && (
        <FormPerfil
          usuario={editando}
          onCerrar={() => setEditando(null)}
          onHecho={() => { setEditando(null); setIntento((n) => n + 1); }}
        />
      )}
    </main>
  );
}
