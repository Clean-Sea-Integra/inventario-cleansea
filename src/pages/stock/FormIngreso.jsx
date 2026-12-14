import { useEffect, useState } from "react";
import { claveNueva } from "../../api/guardar";
import { ingresarStock, leerOpciones } from "../../api/inventario";
import { avisoCantidad, leerCantidad, numero } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";
import SelectorArticulo from "../../components/SelectorArticulo";

const VACIO = { articulo_id: "", ubicacion_id: "", lugar_id: "", cantidad: "", observaciones: "" };

// Ingreso eligiendo artículo, ubicación y lugar: sirve para stock donde todavía
// no hay línea. `lineas` es para mostrar si ya existe y cómo queda.
export default function FormIngreso({ lineas, onCerrar, onHecho }) {
  const [clave] = useState(claveNueva);
  const [valores, setValores] = useState(VACIO);
  const [opciones, setOpciones] = useState(null);
  const [intento, setIntento] = useState(0);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se guardó: repetir podría sumar dos veces.
  const [incierto, setIncierto] = useState(false);

  useEffect(() => {
    let vigente = true;
    leerOpciones("cantidad")
      .then((datos) => vigente && setOpciones({ datos }))
      .catch(() => vigente && setOpciones({ error: true }));
    return () => { vigente = false; };
  }, [intento]);

  const poner = (cambios) => setValores((v) => ({ ...v, ...cambios }));
  const campo = (nombre) => ({
    value: valores[nombre],
    onChange: (ev) => poner({ [nombre]: ev.target.value }),
  });

  const unidad = opciones?.datos?.articulos.find((a) => a.id === valores.articulo_id)?.unidad_medida;
  const escrito = unidad && valores.cantidad.trim();
  const cantidad = escrito ? leerCantidad(valores.cantidad, unidad) : null;
  let aviso = null;
  if (escrito && cantidad === null) aviso = avisoCantidad(unidad);
  else if (cantidad === 0) aviso = "La cantidad tiene que ser mayor que cero.";
  const linea = lineas.find((l) =>
    l.articulo_id === valores.articulo_id
    && l.ubicacion_id === valores.ubicacion_id
    && (l.lugar_id ?? "") === valores.lugar_id);
  const falta = !valores.articulo_id || !valores.ubicacion_id || cantidad === null || cantidad === 0;
  // Después de un error se recarga la tabla: la cantidad puede haber cambiado.
  const cerrar = error ? onHecho : onCerrar;

  async function guardar(ev) {
    ev.preventDefault();
    if (falta || guardando || incierto) return;
    setGuardando(true);
    setError(null);
    try {
      await ingresarStock(
        valores.articulo_id, valores.ubicacion_id, cantidad, valores.lugar_id || null, valores.observaciones, clave,
      );
      onHecho();
    } catch (e) {
      // P0001 y 42501 son rechazos de la base, con el mensaje ya en castellano.
      const rechazo = ["P0001", "42501"].includes(e.code);
      setError(rechazo
        ? e.message
        : "No se pudo confirmar si se guardó. Cerrá este cuadro y revisá la cantidad antes de repetir.");
      setIncierto(!rechazo);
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
    // A los inactivos no se les puede ingresar stock: no se ofrecen.
    const lugaresDe = lugares.filter((l) => l.ubicacion_id === valores.ubicacion_id && l.activo);

    contenido = (
      // Enter en un campo no guarda (el buscador de artículo es un campo más).
      <form onSubmit={guardar}
        onKeyDown={(ev) => { if (ev.key === "Enter" && ev.target.tagName === "INPUT") ev.preventDefault(); }}>
        <SelectorArticulo articulos={articulos.filter((a) => a.activo)} familias={familias}
          elegido={valores.articulo_id} onElegir={(id) => poner({ articulo_id: id })} />
        <label>
          Ubicación (obligatoria)
          <select value={valores.ubicacion_id} required
            onChange={(ev) => poner({ ubicacion_id: ev.target.value, lugar_id: "" })}>
            <option value="">Elegir…</option>
            {ubicaciones.filter((u) => u.activo).map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
          </select>
        </label>
        <label>
          Lugar
          <select {...campo("lugar_id")} disabled={!valores.ubicacion_id}>
            <option value="">Sin lugar</option>
            {lugaresDe.map((l) => <option key={l.id} value={l.id}>{l.nombre}</option>)}
          </select>
        </label>
        <label>
          Cantidad{unidad ? ` (${unidad})` : ""}
          <input type="text" inputMode={unidad === "u" ? "numeric" : "decimal"} {...campo("cantidad")} required />
        </label>
        {aviso && <p className="dialogo-error">{aviso}</p>}
        {valores.articulo_id && valores.ubicacion_id && (
          <p className="dialogo-nota">
            {linea
              ? `Ya hay ${numero(linea.cantidad)} ${unidad}${falta ? "." : `: quedan ${numero(linea.cantidad + cantidad)}.`}`
              : "Se crea una línea nueva."}
          </p>
        )}
        <label>
          Observaciones (opcional)
          <textarea {...campo("observaciones")} rows="2" />
        </label>

        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={cerrar} disabled={guardando}>Cancelar</button>
          <button type="submit" className="btn" disabled={falta || guardando || incierto}>
            {guardando ? "Guardando…" : "Registrar ingreso"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <Dialogo titulo="Nuevo ingreso" fijo={guardando} onCerrar={cerrar}>
      {contenido}
    </Dialogo>
  );
}
