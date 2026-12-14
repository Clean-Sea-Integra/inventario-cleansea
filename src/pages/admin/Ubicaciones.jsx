import { Fragment, useEffect, useState } from "react";
import { guardarLugar, guardarUbicacion, leerUbicaciones, mensajeDeError } from "../../api/admin";
import Dialogo from "../../components/Dialogo";

const TIPOS = [{ valor: "base", texto: "Base" }, { valor: "barco", texto: "Barco" }];
const textoTipo = (tipo) => TIPOS.find((t) => t.valor === tipo)?.texto ?? tipo;

// "3 equipos · 2 líneas de stock", o null si no tiene nada.
function contenido({ equipos, lineas }) {
  const partes = [];
  if (equipos) partes.push(`${equipos} ${equipos === 1 ? "equipo" : "equipos"}`);
  if (lineas) partes.push(`${lineas} ${lineas === 1 ? "línea" : "líneas"} de stock`);
  return partes.length ? partes.join(" · ") : null;
}

const Estado = ({ activo }) => (
  <span className={`badge ${activo ? "badge-verde" : "badge-rojo"}`}>{activo ? "Activa" : "Inactiva"}</span>
);

// Pie común de los cuadros: error y botones.
function Pie({ error, guardando, falta, onCerrar }) {
  return (
    <>
      {error && <p className="dialogo-error" role="alert">{error}</p>}
      <div className="dialogo-botones">
        <button type="button" className="page-btn" onClick={onCerrar} disabled={guardando}>Cancelar</button>
        <button type="submit" className="btn" disabled={falta || guardando}>
          {guardando ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </>
  );
}

// Casilla "Activa" con el aviso de lo que tiene si se desactiva.
function CasillaActiva({ activo, onCambio, tiene, aQuien }) {
  const lleno = contenido(tiene);
  return (
    <>
      <label>
        <span>
          <input type="checkbox" checked={activo} onChange={(ev) => onCambio(ev.target.checked)} /> Activa
        </span>
      </label>
      {!activo && (
        <p className="dialogo-nota">
          {lleno
            ? `${aQuien} tiene ${lleno}. Seguirán ahí: desactivarla sirve para vaciarla, y no se le puede ingresar nada nuevo.`
            : `${aQuien} no se podrá elegir en pantallas nuevas.`}
        </p>
      )}
    </>
  );
}

// Alta (ubicacion = null) o edición de una ubicación.
function FormUbicacion({ ubicacion, onCerrar, onHecho }) {
  const nueva = !ubicacion;
  const [codigo, setCodigo] = useState(ubicacion?.codigo ?? "");
  const [nombre, setNombre] = useState(ubicacion?.nombre ?? "");
  const [tipo, setTipo] = useState(ubicacion?.tipo ?? "base");
  const [activo, setActivo] = useState(ubicacion?.activo ?? true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  // El código de una ubicación con remitos no se puede cambiar (los números de remito lo llevan).
  const codigoFijo = !nueva && ubicacion.tieneRemitos;
  const cambios = {};
  if (nueva || (!codigoFijo && codigo.trim().toUpperCase() !== ubicacion.codigo)) cambios.codigo = codigo;
  if (nueva || nombre.trim() !== ubicacion.nombre) cambios.nombre = nombre;
  if (nueva || tipo !== ubicacion.tipo) cambios.tipo = tipo;
  if (nueva || activo !== ubicacion.activo) cambios.activo = activo;
  const falta = !nombre.trim() || (!codigoFijo && !codigo.trim()) || (!nueva && Object.keys(cambios).length === 0);

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || guardando) return;
    setGuardando(true);
    setError("");
    try {
      await guardarUbicacion(ubicacion?.id ?? null, cambios);
      onHecho();
    } catch (e) {
      setError(mensajeDeError(e));
      setGuardando(false);
    }
  }

  return (
    <Dialogo titulo={nueva ? "Nueva ubicación" : "Editar ubicación"} fijo={guardando} onCerrar={onCerrar}>
      <form onSubmit={guardar}>
        <label>
          Código (2 a 6 letras o números)
          <input type="text" value={codigo} maxLength={6} disabled={codigoFijo}
            onChange={(ev) => setCodigo(ev.target.value.toUpperCase())} required />
        </label>
        {codigoFijo && <p className="dialogo-nota">El código no se puede cambiar: esta ubicación ya emitió remitos.</p>}
        <label>
          Nombre
          <input type="text" value={nombre} onChange={(ev) => setNombre(ev.target.value)} required />
        </label>
        <label>
          Tipo
          <select value={tipo} onChange={(ev) => setTipo(ev.target.value)}>
            {TIPOS.map((t) => <option key={t.valor} value={t.valor}>{t.texto}</option>)}
          </select>
        </label>
        <CasillaActiva activo={activo} onCambio={setActivo} tiene={ubicacion ?? {}} aQuien="La ubicación" />
        <Pie error={error} guardando={guardando} falta={falta} onCerrar={onCerrar} />
      </form>
    </Dialogo>
  );
}

// Alta (lugar = null, dentro de `ubicacion`) o edición de un lugar.
function FormLugar({ ubicacion, lugar, onCerrar, onHecho }) {
  const nuevo = !lugar;
  const [nombre, setNombre] = useState(lugar?.nombre ?? "");
  const [activo, setActivo] = useState(lugar?.activo ?? true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  const cambios = {};
  if (nuevo) cambios.ubicacion_id = ubicacion.id;
  if (nuevo || nombre.trim() !== lugar.nombre) cambios.nombre = nombre;
  if (nuevo || activo !== lugar.activo) cambios.activo = activo;
  const falta = !nombre.trim() || (!nuevo && Object.keys(cambios).length === 0);

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || guardando) return;
    setGuardando(true);
    setError("");
    try {
      await guardarLugar(lugar?.id ?? null, cambios);
      onHecho();
    } catch (e) {
      setError(mensajeDeError(e));
      setGuardando(false);
    }
  }

  return (
    <Dialogo titulo={nuevo ? "Nuevo lugar" : "Editar lugar"} fijo={guardando} onCerrar={onCerrar}>
      <form onSubmit={guardar}>
        <p className="dialogo-nota">Ubicación: <strong>{ubicacion.nombre}</strong></p>
        <label>
          Nombre
          <input type="text" value={nombre} onChange={(ev) => setNombre(ev.target.value)} required />
        </label>
        <CasillaActiva activo={activo} onCambio={setActivo} tiene={lugar ?? {}} aQuien="El lugar" />
        <Pie error={error} guardando={guardando} falta={falta} onCerrar={onCerrar} />
      </form>
    </Dialogo>
  );
}

export default function Ubicaciones() {
  const [ubicaciones, setUbicaciones] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [abiertas, setAbiertas] = useState(() => new Set());
  // { ubicacion } alta de ubicación o { ubicacion: u } edición; { lugarDe: u, lugar } para lugares.
  const [cuadro, setCuadro] = useState(null);

  useEffect(() => {
    let vigente = true;
    leerUbicaciones()
      .then((d) => vigente && setUbicaciones(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudieron cargar las ubicaciones</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!ubicaciones) return <main className="aviso"><h1>Cargando ubicaciones…</h1></main>;

  const alternar = (id) => setAbiertas((previas) => {
    const nuevas = new Set(previas);
    if (!nuevas.delete(id)) nuevas.add(id);
    return nuevas;
  });
  const hecho = () => { setCuadro(null); setIntento((n) => n + 1); };

  return (
    <main className="ficha ancha">
      <section className="ficha-seccion">
        <h2>Ubicaciones y lugares</h2>
        <p>
          Nada se borra: se desactiva. Una ubicación o un lugar inactivo sigue mostrando lo que tiene, pero no recibe nada nuevo.
          El código de una ubicación que ya emitió remitos no se puede cambiar.
        </p>
        <div className="dialogo-botones">
          <button className="btn" onClick={() => setCuadro({ ubicacion: null })}>Nueva ubicación</button>
        </div>
      </section>

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Código</th>
              <th>Nombre</th>
              <th className="solo-grande">Tipo</th>
              <th>Estado</th>
              <th className="solo-grande">Contiene</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {ubicaciones.map((u) => {
              const abierta = abiertas.has(u.id);
              return (
                <Fragment key={u.id}>
                  <tr>
                    <td className="cuenta"><span className="codigo">{u.codigo}</span></td>
                    <td>{u.nombre}</td>
                    <td className="solo-grande">{textoTipo(u.tipo)}</td>
                    <td><Estado activo={u.activo} /></td>
                    <td className="solo-grande">{contenido(u) ?? <span className="tenue">—</span>}</td>
                    <td className="derecha acciones">
                      <button className="page-btn" aria-expanded={abierta} onClick={() => alternar(u.id)}>
                        Lugares ({u.lugares.length})
                      </button>
                      <button className="page-btn" onClick={() => setCuadro({ ubicacion: u })}>Editar</button>
                    </td>
                  </tr>
                  {abierta && (
                    <tr className="lugares-fila">
                      <td colSpan={6}>
                        {u.lugares.length === 0 && <p className="tenue">Sin lugares.</p>}
                        <ul className="lugares">
                          {u.lugares.map((l) => (
                            <li key={l.id}>
                              <span className="lugar-nombre">{l.nombre}</span>
                              <Estado activo={l.activo} />
                              <span className="tenue">{contenido(l)}</span>
                              <button className="page-btn" onClick={() => setCuadro({ lugarDe: u, lugar: l })}>Editar</button>
                            </li>
                          ))}
                        </ul>
                        {u.activo
                          ? <button className="page-btn" onClick={() => setCuadro({ lugarDe: u, lugar: null })}>Nuevo lugar</button>
                          : <p className="tenue">Está inactiva: no se le pueden agregar lugares.</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {cuadro && "ubicacion" in cuadro && (
        <FormUbicacion ubicacion={cuadro.ubicacion} onCerrar={() => setCuadro(null)} onHecho={hecho} />
      )}
      {cuadro && "lugarDe" in cuadro && (
        <FormLugar ubicacion={cuadro.lugarDe} lugar={cuadro.lugar} onCerrar={() => setCuadro(null)} onHecho={hecho} />
      )}
    </main>
  );
}
