import { useEffect, useState } from "react";
import {
  agregarAlias, guardarArticulo, leerArticulos, mensajeDeError, quitarAlias,
} from "../../api/admin";
import { normalizar } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";
import Filtro from "../../components/Filtro";

const CONTROLES = [
  { valor: "unidad", texto: "Por unidad (cada equipo con su código)" },
  { valor: "cantidad", texto: "Por cantidad (stock)" },
];
const UNIDADES = [
  { valor: "u", texto: "u (unidades)" }, { valor: "m", texto: "m (metros)" },
  { valor: "l", texto: "l (litros)" }, { valor: "kg", texto: "kg (kilos)" },
];

// "3 equipos · 2 líneas de stock", o null si no tiene nada.
function contenido({ equipos, lineas }) {
  const partes = [];
  if (equipos) partes.push(`${equipos} ${equipos === 1 ? "equipo" : "equipos"}`);
  if (lineas) partes.push(`${lineas} ${lineas === 1 ? "línea" : "líneas"} de stock`);
  return partes.length ? partes.join(" · ") : null;
}

// Lo que ya usa ese texto: nombre de un artículo o alias, para avisar antes de mandarlo a la base.
function quienLoUsa(texto, articulos, { sinNombreDe, sinAlias } = {}) {
  const buscado = normalizar(texto);
  if (!buscado) return null;
  for (const a of articulos) {
    if (a.id !== sinNombreDe && normalizar(a.nombre) === buscado) return `Ya existe el artículo "${a.nombre}".`;
    if (a.id === sinAlias) continue;
    const alias = a.alias.find((x) => normalizar(x.alias) === buscado);
    if (alias) return `"${alias.alias}" ya es un alias de "${a.nombre}".`;
  }
  return null;
}

// Alias de un artículo: se agregan y se quitan en el momento (no esperan al botón Guardar).
function Alias({ articulo, articulos, onCambio }) {
  const [texto, setTexto] = useState("");
  const [quitando, setQuitando] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");

  // El alias no puede ser el nombre ni el alias de ningún artículo, ni siquiera de este.
  const choque = quienLoUsa(texto, articulos, { sinNombreDe: null });

  async function ejecutar(accion) {
    setOcupado(true);
    setError("");
    let guardado = false;
    try {
      await accion();
      guardado = true;
      await onCambio();
      return true;
    } catch (e) {
      setError(guardado
        ? "Se guardó, pero no se pudo actualizar la lista. Recargá la página para verlo."
        : mensajeDeError(e));
      return guardado;
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section className="alias">
      <h3>Alias</h3>
      <p className="dialogo-nota">Otros nombres con los que se busca el artículo. Un alias no puede repetir el nombre ni el alias de otro.</p>
      {articulo.alias.length === 0 && <p className="tenue">Sin alias.</p>}
      <ul className="lugares">
        {articulo.alias.map((a) => (
          <li key={a.id}>
            <span className="lugar-nombre">{a.alias}</span>
            {quitando === a.id ? (
              <>
                <span className="tenue">¿Quitarlo?</span>
                <button type="button" className="page-btn peligro" disabled={ocupado}
                  onClick={async () => { if (await ejecutar(() => quitarAlias(a.id))) setQuitando(null); }}>
                  Sí, quitar
                </button>
                <button type="button" className="page-btn" disabled={ocupado} onClick={() => setQuitando(null)}>No</button>
              </>
            ) : (
              <button type="button" className="page-btn" disabled={ocupado} onClick={() => setQuitando(a.id)}>Quitar</button>
            )}
          </li>
        ))}
      </ul>
      <div className="alias-nuevo">
        <input type="text" value={texto} placeholder="Nuevo alias" aria-label="Nuevo alias"
          onChange={(ev) => setTexto(ev.target.value)}
          onKeyDown={(ev) => { if (ev.key === "Enter") ev.preventDefault(); }} />
        <button type="button" className="page-btn activa" disabled={!texto.trim() || ocupado || Boolean(choque)}
          onClick={async () => { if (await ejecutar(() => agregarAlias(articulo.id, texto))) setTexto(""); }}>
          Agregar
        </button>
      </div>
      {choque && <p className="dialogo-error">{choque}</p>}
      {error && <p className="dialogo-error" role="alert">{error}</p>}
    </section>
  );
}

// Alta (articulo = null) o edición.
function FormArticulo({ articulo, articulos, familias, subtipos, onCerrar, onHecho, onCambioAlias }) {
  const nuevo = !articulo;
  const [nombre, setNombre] = useState(articulo?.nombre ?? "");
  const [familiaId, setFamiliaId] = useState(articulo?.familia_id ?? "");
  const [subtipoId, setSubtipoId] = useState(articulo?.subtipo_id ?? "");
  const [fabricante, setFabricante] = useState(articulo?.fabricante ?? "");
  const [modelo, setModelo] = useState(articulo?.modelo ?? "");
  const [capacidad, setCapacidad] = useState(articulo?.capacidad ?? "");
  const [control, setControl] = useState(articulo?.control ?? "unidad");
  const [unidad, setUnidad] = useState(articulo?.unidad_medida ?? "u");
  const [lleva, setLleva] = useState(articulo?.lleva_mantenimiento ?? false);
  const [frecuencia, setFrecuencia] = useState(articulo?.frecuencia_mant_dias?.toString() ?? "");
  const [activo, setActivo] = useState(articulo?.activo ?? true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  // Con equipos o stock, el control y la unidad no se pueden cambiar.
  const bloqueado = !nuevo && articulo.conStock;
  // Con equipos, tampoco la familia: los códigos de los equipos llevan su prefijo y no cambian.
  const familiaFija = !nuevo && articulo.conEquipos;
  const dias = /^\d{1,5}$/.test(frecuencia.trim()) ? Number(frecuencia) : null;
  const frecuenciaMala = lleva && (dias === null || dias === 0);

  // Solo lo activo, más lo que el artículo ya tenía.
  const familiasOfrecidas = familias.filter((f) => f.activo || f.id === articulo?.familia_id);
  const subtiposOfrecidos = subtipos.filter((s) =>
    s.familia_id === familiaId && (s.activo || s.id === articulo?.subtipo_id));

  const texto = (valor) => valor.trim();
  const cambios = {};
  if (nuevo || texto(nombre) !== articulo.nombre) cambios.nombre = nombre;
  if (nuevo || familiaId !== articulo.familia_id) cambios.familia_id = familiaId;
  if ((nuevo && subtipoId) || (!nuevo && subtipoId !== (articulo.subtipo_id ?? ""))) cambios.subtipo_id = subtipoId || null;
  for (const [campo, valor] of [["fabricante", fabricante], ["modelo", modelo], ["capacidad", capacidad]]) {
    if (texto(valor) !== (articulo?.[campo] ?? "")) cambios[campo] = valor;
  }
  if (nuevo || control !== articulo.control) cambios.control = control;
  if (nuevo || unidad !== articulo.unidad_medida) cambios.unidad_medida = unidad;
  if (nuevo || lleva !== articulo.lleva_mantenimiento) cambios.lleva_mantenimiento = lleva;
  // Sin mantenimiento no se manda frecuencia: la base la vacía sola.
  if (lleva && (nuevo || !articulo.lleva_mantenimiento || dias !== articulo.frecuencia_mant_dias)) {
    cambios.frecuencia_mant_dias = dias;
  }
  if (nuevo || activo !== articulo.activo) cambios.activo = activo;

  const choque = quienLoUsa(nombre, articulos, { sinNombreDe: articulo?.id, sinAlias: articulo?.id });
  const falta = !nombre.trim() || !familiaId || frecuenciaMala || Boolean(choque)
    || (!nuevo && Object.keys(cambios).length === 0);
  const cambiaFrecuencia = !nuevo && articulo.lleva_mantenimiento && "frecuencia_mant_dias" in cambios;

  function elegirControl(valor) {
    setControl(valor);
    if (valor === "unidad") setUnidad("u");
  }

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || guardando) return;
    setGuardando(true);
    setError("");
    try {
      await guardarArticulo(articulo?.id ?? null, cambios);
      onHecho();
    } catch (e) {
      setError(mensajeDeError(e));
      setGuardando(false);
    }
  }

  return (
    <Dialogo titulo={nuevo ? "Nuevo artículo" : "Editar artículo"} fijo={guardando} onCerrar={onCerrar}>
      <form id="form-articulo" onSubmit={guardar}>
        <label>
          Nombre
          <input type="text" value={nombre} onChange={(ev) => setNombre(ev.target.value)} required />
        </label>
        {choque && <p className="dialogo-error">{choque}</p>}
        <label>
          Familia
          <select value={familiaId} required disabled={familiaFija}
            onChange={(ev) => { setFamiliaId(ev.target.value); setSubtipoId(""); }}>
            <option value="">Elegir…</option>
            {familiasOfrecidas.map((f) => <option key={f.id} value={f.id}>{f.nombre}{f.activo ? "" : " (inactiva)"}</option>)}
          </select>
        </label>
        {familiaFija && (
          <p className="dialogo-nota">
            La familia no se puede cambiar: el artículo ya tiene equipos y sus códigos llevan el prefijo de la familia, que es permanente.
          </p>
        )}
        <label>
          Subtipo (opcional)
          <select value={subtipoId} disabled={!familiaId} onChange={(ev) => setSubtipoId(ev.target.value)}>
            <option value="">Sin subtipo</option>
            {subtiposOfrecidos.map((s) => <option key={s.id} value={s.id}>{s.nombre}{s.activo ? "" : " (inactivo)"}</option>)}
          </select>
        </label>
        <label>
          Fabricante (opcional)
          <input type="text" value={fabricante} onChange={(ev) => setFabricante(ev.target.value)} />
        </label>
        <label>
          Modelo (opcional)
          <input type="text" value={modelo} onChange={(ev) => setModelo(ev.target.value)} />
        </label>
        <label>
          Capacidad (opcional)
          <input type="text" value={capacidad} onChange={(ev) => setCapacidad(ev.target.value)} />
        </label>
        <label>
          Control
          <select value={control} disabled={bloqueado} onChange={(ev) => elegirControl(ev.target.value)}>
            {CONTROLES.map((c) => <option key={c.valor} value={c.valor}>{c.texto}</option>)}
          </select>
        </label>
        <label>
          Unidad
          <select value={unidad} disabled={bloqueado || control === "unidad"} onChange={(ev) => setUnidad(ev.target.value)}>
            {UNIDADES.map((u) => <option key={u.valor} value={u.valor}>{u.texto}</option>)}
          </select>
        </label>
        {bloqueado && (
          <p className="dialogo-nota">El control y la unidad no se pueden cambiar: el artículo ya tiene equipos o stock.</p>
        )}
        <label>
          <span>
            <input type="checkbox" checked={lleva} onChange={(ev) => setLleva(ev.target.checked)} /> Lleva mantenimiento
          </span>
        </label>
        {lleva && (
          <label>
            Frecuencia (días)
            <input type="text" inputMode="numeric" value={frecuencia} onChange={(ev) => setFrecuencia(ev.target.value)} />
          </label>
        )}
        {frecuenciaMala && frecuencia.trim() !== "" && (
          <p className="dialogo-error">La frecuencia es un número entero de días, mayor que cero.</p>
        )}
        {cambiaFrecuencia && (
          <p className="dialogo-nota">Cambiar la frecuencia no toca las fechas de los equipos: vale desde el próximo preventivo.</p>
        )}
        <label>
          <span>
            <input type="checkbox" checked={activo} onChange={(ev) => setActivo(ev.target.checked)} /> Activo
          </span>
        </label>
        {!activo && (
          <p className="dialogo-nota">
            {contenido(articulo ?? {})
              ? `Tiene ${contenido(articulo)}. Seguirán ahí: desactivarlo sirve para vaciarlo, y no se podrá cargar nada nuevo.`
              : "No se podrá elegir en pantallas nuevas."}
          </p>
        )}
      </form>

      {!nuevo && <Alias articulo={articulo} articulos={articulos} onCambio={onCambioAlias} />}

      {error && <p className="dialogo-error" role="alert">{error}</p>}
      <div className="dialogo-botones">
        <button type="button" className="page-btn" onClick={onCerrar} disabled={guardando}>
          {nuevo ? "Cancelar" : "Cerrar"}
        </button>
        <button type="submit" form="form-articulo" className="btn" disabled={falta || guardando}>
          {guardando ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </Dialogo>
  );
}

export default function Articulos() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [q, setQ] = useState("");
  const [familia, setFamilia] = useState("");
  const [estado, setEstado] = useState("");
  // null: cerrado; "nuevo": alta; un id: edición de ese artículo.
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
        <h1>No se pudieron cargar los artículos</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando artículos…</h1></main>;

  const palabras = normalizar(q).split(" ").filter(Boolean);
  const filtrados = datos.articulos.filter((a) => {
    const texto = normalizar([a.nombre, a.familia, a.subtipo, ...a.alias.map((x) => x.alias)].join(" "));
    return palabras.every((p) => texto.includes(p))
      && (!familia || a.familia_id === familia)
      && (!estado || (estado === "activos") === a.activo);
  });
  const editando = cuadro && cuadro !== "nuevo" ? datos.articulos.find((a) => a.id === cuadro) : null;

  // Los alias se guardan al instante: se vuelve a leer sin cerrar el cuadro.
  async function recargar() {
    setDatos(await leerArticulos());
  }

  return (
    <main className="ficha ancha">
      <section className="ficha-seccion">
        <h2>Artículos</h2>
        <p>
          Nada se borra: se desactiva. Con equipos o stock cargado, el control y la unidad no se pueden cambiar.
          Los alias son otros nombres con los que se busca el artículo.
        </p>
        <div className="dialogo-botones">
          <button className="btn" onClick={() => setCuadro("nuevo")}>Nuevo artículo</button>
        </div>
      </section>

      <div className="barra">
        <input type="search" className="buscador" placeholder="Buscar artículo, alias o familia" aria-label="Buscar artículo"
          value={q} onChange={(ev) => setQ(ev.target.value)} />
        <Filtro todos="Todas las familias" valor={familia} onChange={setFamilia}
          opciones={datos.familias.map((f) => ({ valor: f.id, texto: f.nombre }))} />
        <Filtro todos="Activos e inactivos" valor={estado} onChange={setEstado}
          opciones={[{ valor: "activos", texto: "Solo activos" }, { valor: "inactivos", texto: "Solo inactivos" }]} />
      </div>
      <div className="resumen"><span>{filtrados.length} {filtrados.length === 1 ? "artículo" : "artículos"}</span></div>

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Artículo</th>
              <th className="solo-grande">Control</th>
              <th className="solo-grande">Mantenimiento</th>
              <th>Estado</th>
              <th className="solo-grande">Contiene</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtrados.map((a) => (
              <tr key={a.id}>
                <td>
                  {a.nombre}
                  <div className="tenue">
                    {a.familia}{a.subtipo ? ` · ${a.subtipo}` : ""}
                    {a.alias.length > 0 && ` · ${a.alias.length} alias`}
                  </div>
                </td>
                <td className="solo-grande">{a.control === "unidad" ? "Por unidad" : `Por cantidad (${a.unidad_medida})`}</td>
                <td className="solo-grande">
                  {a.lleva_mantenimiento ? `Cada ${a.frecuencia_mant_dias} días` : <span className="tenue">No lleva</span>}
                </td>
                <td>
                  <span className={`badge ${a.activo ? "badge-verde" : "badge-rojo"}`}>{a.activo ? "Activo" : "Inactivo"}</span>
                </td>
                <td className="solo-grande">{contenido(a) ?? <span className="tenue">—</span>}</td>
                <td className="derecha acciones">
                  <button className="page-btn" onClick={() => setCuadro(a.id)}>Editar</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtrados.length === 0 && <p className="sin-resultados">No hay artículos con esos filtros.</p>}
      </div>

      {cuadro && (cuadro === "nuevo" || editando) && (
        <FormArticulo
          articulo={editando}
          articulos={datos.articulos}
          familias={datos.familias}
          subtipos={datos.subtipos}
          onCerrar={() => setCuadro(null)}
          onHecho={() => { setCuadro(null); setIntento((n) => n + 1); }}
          onCambioAlias={recargar}
        />
      )}
    </main>
  );
}
