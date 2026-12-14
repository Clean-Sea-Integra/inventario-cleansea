import { Fragment, useEffect, useState } from "react";
import { guardarFamilia, guardarSubtipo, leerArticulos, mensajeDeError } from "../../api/admin";
import Dialogo from "../../components/Dialogo";

// "12 artículos · 40 equipos", o null si no tiene nada.
function contenido({ articulos, equipos }) {
  const partes = [];
  if (articulos) partes.push(`${articulos} ${articulos === 1 ? "artículo" : "artículos"}`);
  if (equipos) partes.push(`${equipos} ${equipos === 1 ? "equipo" : "equipos"}`);
  return partes.length ? partes.join(" · ") : null;
}

const Estado = ({ activo }) => (
  <span className={`badge ${activo ? "badge-verde" : "badge-rojo"}`}>{activo ? "Activa" : "Inactiva"}</span>
);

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
            ? `${aQuien} tiene ${lleno}. Seguirán ahí: desactivarla sirve para que no se use en altas nuevas.`
            : `${aQuien} no se podrá elegir en pantallas nuevas.`}
        </p>
      )}
    </>
  );
}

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

// Alta (familia = null) o edición de una familia.
function FormFamilia({ familia, onCerrar, onHecho }) {
  const nueva = !familia;
  const [prefijo, setPrefijo] = useState(familia?.prefijo ?? "");
  const [nombre, setNombre] = useState(familia?.nombre ?? "");
  const [activo, setActivo] = useState(familia?.activo ?? true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  // Con algún equipo (también de baja) los códigos ya llevan el prefijo: no se puede cambiar.
  const prefijoFijo = !nueva && familia.equiposTotal > 0;
  const cambios = {};
  if (nueva || (!prefijoFijo && prefijo.trim().toUpperCase() !== familia.prefijo)) cambios.prefijo = prefijo;
  if (nueva || nombre.trim() !== familia.nombre) cambios.nombre = nombre;
  if (nueva || activo !== familia.activo) cambios.activo = activo;
  const prefijoMalo = !prefijoFijo && !/^[A-Za-z]{3}$/.test(prefijo.trim());
  const falta = !nombre.trim() || prefijoMalo || (!nueva && Object.keys(cambios).length === 0);

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || guardando) return;
    setGuardando(true);
    setError("");
    try {
      await guardarFamilia(familia?.id ?? null, cambios);
      onHecho();
    } catch (e) {
      setError(mensajeDeError(e));
      setGuardando(false);
    }
  }

  return (
    <Dialogo titulo={nueva ? "Nueva familia" : "Editar familia"} fijo={guardando} onCerrar={onCerrar}>
      <form onSubmit={guardar}>
        <label>
          Prefijo (3 letras, sin acentos ni ñ)
          <input type="text" value={prefijo} maxLength={3} disabled={prefijoFijo}
            onChange={(ev) => setPrefijo(ev.target.value.toUpperCase())} required />
        </label>
        {prefijoFijo && (
          <p className="dialogo-nota">
            El prefijo no se puede cambiar: la familia ya tiene {familia.equiposTotal} {familia.equiposTotal === 1 ? "equipo" : "equipos"}{" "}
            (contando los dados de baja) y sus códigos llevan este prefijo.
          </p>
        )}
        {!prefijoFijo && prefijo.trim() !== "" && prefijoMalo && (
          <p className="dialogo-error">El prefijo son exactamente 3 letras, sin acentos ni ñ.</p>
        )}
        <label>
          Nombre
          <input type="text" value={nombre} onChange={(ev) => setNombre(ev.target.value)} required />
        </label>
        <CasillaActiva activo={activo} onCambio={setActivo} tiene={familia ?? {}} aQuien="La familia" />
        <Pie error={error} guardando={guardando} falta={falta} onCerrar={onCerrar} />
      </form>
    </Dialogo>
  );
}

// Alta (subtipo = null, dentro de `familia`) o edición de un subtipo.
function FormSubtipo({ familia, subtipo, onCerrar, onHecho }) {
  const nuevo = !subtipo;
  const [nombre, setNombre] = useState(subtipo?.nombre ?? "");
  const [activo, setActivo] = useState(subtipo?.activo ?? true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  const cambios = {};
  if (nuevo) cambios.familia_id = familia.id;
  if (nuevo || nombre.trim() !== subtipo.nombre) cambios.nombre = nombre;
  if (nuevo || activo !== subtipo.activo) cambios.activo = activo;
  const falta = !nombre.trim() || (!nuevo && Object.keys(cambios).length === 0);

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || guardando) return;
    setGuardando(true);
    setError("");
    try {
      await guardarSubtipo(subtipo?.id ?? null, cambios);
      onHecho();
    } catch (e) {
      setError(mensajeDeError(e));
      setGuardando(false);
    }
  }

  return (
    <Dialogo titulo={nuevo ? "Nuevo subtipo" : "Editar subtipo"} fijo={guardando} onCerrar={onCerrar}>
      <form onSubmit={guardar}>
        <p className="dialogo-nota">Familia: <strong>{familia.nombre}</strong></p>
        <label>
          Nombre
          <input type="text" value={nombre} onChange={(ev) => setNombre(ev.target.value)} required />
        </label>
        <CasillaActiva activo={activo} onCambio={setActivo} tiene={subtipo ?? {}} aQuien="El subtipo" />
        <Pie error={error} guardando={guardando} falta={falta} onCerrar={onCerrar} />
      </form>
    </Dialogo>
  );
}

export default function Familias() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [abiertas, setAbiertas] = useState(() => new Set());
  // { familia } alta (null) o edición; { subtipoDe, subtipo } para subtipos.
  const [cuadro, setCuadro] = useState(null);

  useEffect(() => {
    let vigente = true;
    leerArticulos()
      .then((d) => vigente && setDatos(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudieron cargar las familias</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando familias…</h1></main>;

  // Artículos y equipos de cada familia y de cada subtipo, a partir del catálogo.
  const familias = datos.familias.map((f) => {
    const suyos = datos.articulos.filter((a) => a.familia_id === f.id);
    return {
      ...f,
      articulos: suyos.length,
      equipos: suyos.reduce((n, a) => n + a.equipos, 0),
      equiposTotal: suyos.reduce((n, a) => n + a.equiposTotal, 0),
      subtipos: datos.subtipos
        .filter((s) => s.familia_id === f.id)
        .map((s) => ({ ...s, articulos: suyos.filter((a) => a.subtipo_id === s.id).length })),
    };
  });

  const alternar = (id) => setAbiertas((previas) => {
    const nuevas = new Set(previas);
    if (!nuevas.delete(id)) nuevas.add(id);
    return nuevas;
  });
  const hecho = () => { setCuadro(null); setIntento((n) => n + 1); };

  return (
    <main className="ficha ancha">
      <section className="ficha-seccion">
        <h2>Familias y subtipos</h2>
        <p>
          Nada se borra: se desactiva. El prefijo de una familia con equipos (también de baja) no se puede cambiar, porque
          los códigos lo llevan. Una familia inactiva no recibe subtipos nuevos.
        </p>
        <div className="dialogo-botones">
          <button className="btn" onClick={() => setCuadro({ familia: null })}>Nueva familia</button>
        </div>
      </section>

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Prefijo</th>
              <th>Nombre</th>
              <th>Estado</th>
              <th className="solo-grande">Contiene</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {familias.map((f) => {
              const abierta = abiertas.has(f.id);
              return (
                <Fragment key={f.id}>
                  <tr>
                    <td className="cuenta"><span className="codigo">{f.prefijo}</span></td>
                    <td>{f.nombre}</td>
                    <td><Estado activo={f.activo} /></td>
                    <td className="solo-grande">{contenido(f) ?? <span className="tenue">—</span>}</td>
                    <td className="derecha acciones">
                      <button className="page-btn" aria-expanded={abierta} onClick={() => alternar(f.id)}>
                        Subtipos ({f.subtipos.length})
                      </button>
                      <button className="page-btn" onClick={() => setCuadro({ familia: f })}>Editar</button>
                    </td>
                  </tr>
                  {abierta && (
                    <tr className="lugares-fila">
                      <td colSpan={5}>
                        {f.subtipos.length === 0 && <p className="tenue">Sin subtipos.</p>}
                        <ul className="lugares">
                          {f.subtipos.map((s) => (
                            <li key={s.id}>
                              <span className="lugar-nombre">{s.nombre}</span>
                              <Estado activo={s.activo} />
                              <span className="tenue">{contenido(s)}</span>
                              <button className="page-btn" onClick={() => setCuadro({ subtipoDe: f, subtipo: s })}>Editar</button>
                            </li>
                          ))}
                        </ul>
                        {f.activo
                          ? <button className="page-btn" onClick={() => setCuadro({ subtipoDe: f, subtipo: null })}>Nuevo subtipo</button>
                          : <p className="tenue">Está inactiva: no se le pueden agregar subtipos.</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {cuadro && "familia" in cuadro && (
        <FormFamilia familia={cuadro.familia} onCerrar={() => setCuadro(null)} onHecho={hecho} />
      )}
      {cuadro && "subtipoDe" in cuadro && (
        <FormSubtipo familia={cuadro.subtipoDe} subtipo={cuadro.subtipo} onCerrar={() => setCuadro(null)} onHecho={hecho} />
      )}
    </main>
  );
}
