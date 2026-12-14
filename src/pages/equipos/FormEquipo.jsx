import { useEffect, useState } from "react";
import { claveNueva } from "../../api/guardar";
import { altaEquipo, editarEquipo, leerOpciones } from "../../api/inventario";
import Dialogo from "../../components/Dialogo";
import SelectorArticulo from "../../components/SelectorArticulo";

const ESTADOS = ["Disponible", "En uso", "En reparación", "Fuera de servicio"];

// Valores del formulario, siempre como texto.
const inicialesDe = (e) => ({
  articulo_id: e?.articulo_id ?? "",
  ubicacion_id: e?.ubicacion_id ?? "",
  lugar_id: e?.lugar_id ?? "",
  condicion: e?.condicion ?? "",
  estado: "Disponible",
  fabricante: e?.fabricantePropio ?? "",
  numero_serie: e?.numero_serie ?? "",
  metros: e?.metros == null ? "" : String(e.metros),
  notas: e?.notas ?? "",
  observaciones: "",
});

// Texto → lo que espera la base (vacío es null).
function paraGuardar(campo, valor) {
  const texto = valor.trim();
  if (!texto) return null;
  return campo === "metros" ? Number(texto) : texto;
}

const EDITABLES = ["articulo_id", "lugar_id", "fabricante", "numero_serie", "metros", "condicion", "notas"];

// Alta (sin `equipo`) o edición. `onHecho` recibe el equipo creado en el alta.
// `onFallo`: se cerró después de un error, conviene recargar.
export default function FormEquipo({ equipo, onCerrar, onHecho, onFallo }) {
  const alta = !equipo;
  const [iniciales] = useState(() => inicialesDe(equipo));
  const [clave] = useState(claveNueva);
  const [valores, setValores] = useState(iniciales);
  const [opciones, setOpciones] = useState(null);
  const [intento, setIntento] = useState(0);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se guardó: repetir podría cargarlo dos veces.
  const [incierto, setIncierto] = useState(false);

  useEffect(() => {
    let vigente = true;
    leerOpciones()
      .then((datos) => vigente && setOpciones({ datos }))
      .catch(() => vigente && setOpciones({ error: true }));
    return () => { vigente = false; };
  }, [intento]);

  const poner = (cambios) => setValores((v) => ({ ...v, ...cambios }));
  const campo = (nombre) => ({
    value: valores[nombre],
    onChange: (ev) => poner({ [nombre]: ev.target.value }),
  });

  const cambios = Object.fromEntries(
    EDITABLES
      .filter((c) => paraGuardar(c, valores[c]) !== paraGuardar(c, iniciales[c]))
      .map((c) => [c, paraGuardar(c, valores[c])]),
  );
  const falta = !valores.articulo_id || !valores.condicion || (alta && !valores.ubicacion_id);
  const sinCambios = !alta && Object.keys(cambios).length === 0;
  const cerrar = error ? onFallo : onCerrar;

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || sinCambios || guardando || incierto) return;
    setGuardando(true);
    setError(null);
    try {
      const observaciones = valores.observaciones.trim() || null;
      if (alta) {
        const datos = Object.fromEntries(Object.entries(valores).map(([c, v]) => [c, paraGuardar(c, v)]));
        onHecho(await altaEquipo(datos, clave));
      } else {
        await editarEquipo(equipo.id, cambios, observaciones, clave);
        onHecho();
      }
    } catch (e) {
      // P0001 y 42501 son rechazos de la base, con el mensaje ya en castellano.
      const rechazo = ["P0001", "42501"].includes(e.code);
      setIncierto(!rechazo);
      setError(rechazo
        ? e.message
        : `No se pudo confirmar si se guardó. Cerrá este cuadro y revisá ${alta ? "la tabla" : "el historial"} antes de repetir.`);
      setGuardando(false);
    }
  }

  let contenido;
  if (!opciones?.datos) {
    contenido = (
      <>
        <p className="tenue">{opciones?.error ? "No se pudieron cargar las opciones." : "Cargando…"}</p>
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={onCerrar}>Cancelar</button>
          {opciones?.error && (
            <button type="button" className="btn" onClick={() => { setOpciones(null); setIntento(intento + 1); }}>
              Reintentar
            </button>
          )}
        </div>
      </>
    );
  } else {
    const { articulos, familias, ubicaciones, lugares } = opciones.datos;
    // Los inactivos no se ofrecen, salvo el que el equipo ya tiene.
    const ofrecidos = articulos.filter((a) => a.activo || a.id === iniciales.articulo_id);
    const lugaresDe = lugares.filter((l) =>
      l.ubicacion_id === valores.ubicacion_id && (l.activo || l.id === iniciales.lugar_id));
    const delCatalogo = articulos.find((a) => a.id === valores.articulo_id)?.fabricante;

    contenido = (
      // Enter en un campo no guarda: un alta sin querer gasta un código.
      <form onSubmit={guardar}
        onKeyDown={(ev) => { if (ev.key === "Enter" && ev.target.tagName === "INPUT") ev.preventDefault(); }}>
        <SelectorArticulo articulos={ofrecidos} familias={familias} elegido={valores.articulo_id}
          onElegir={(id) => poner({ articulo_id: id })} />
        {!alta && cambios.articulo_id && <p className="dialogo-nota">El código {equipo.codigo} no cambia.</p>}

        {alta ? (
          <label>
            Ubicación (obligatoria)
            <select value={valores.ubicacion_id} required
              onChange={(ev) => poner({ ubicacion_id: ev.target.value, lugar_id: "" })}>
              <option value="">Elegir…</option>
              {ubicaciones.filter((u) => u.activo).map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </label>
        ) : (
          <p className="dialogo-nota">Ubicación: <strong>{equipo.ubicacion}</strong> (se cambia con un remito).</p>
        )}
        <label>
          Lugar
          <select {...campo("lugar_id")} disabled={!valores.ubicacion_id}>
            <option value="">Sin lugar</option>
            {lugaresDe.map((l) => <option key={l.id} value={l.id}>{l.nombre}</option>)}
          </select>
        </label>
        <label>
          Condición (obligatoria)
          <select {...campo("condicion")} required>
            <option value="">Elegir…</option>
            <option>Nuevo</option>
            <option>Usado</option>
          </select>
        </label>
        {alta && (
          <label>
            Estado
            <select {...campo("estado")}>
              {ESTADOS.map((x) => <option key={x}>{x}</option>)}
            </select>
          </label>
        )}
        <label>
          Fabricante
          <input type="text" {...campo("fabricante")} placeholder={delCatalogo ?? ""} />
        </label>
        <label>
          Número de serie
          <input type="text" {...campo("numero_serie")} />
        </label>
        <label>
          Metros
          <input type="number" min="0.01" step="0.01" {...campo("metros")} />
        </label>
        <label>
          Notas del equipo
          <textarea {...campo("notas")} rows="2" />
        </label>
        <label>
          Observaciones del movimiento (opcional)
          <textarea {...campo("observaciones")} rows="2" />
        </label>

        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={cerrar} disabled={guardando}>Cancelar</button>
          <button type="submit" className="btn" disabled={falta || sinCambios || guardando || incierto}>
            {guardando ? "Guardando…" : alta ? "Crear equipo" : "Guardar cambios"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <Dialogo titulo={alta ? "Nuevo equipo" : `Editar ${equipo.codigo}`} fijo={guardando} onCerrar={cerrar}>
      {contenido}
    </Dialogo>
  );
}
