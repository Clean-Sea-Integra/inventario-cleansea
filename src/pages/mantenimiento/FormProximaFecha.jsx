import { useState } from "react";
import { claveNueva } from "../../api/guardar";
import { fijarProximoMantenimiento } from "../../api/inventario";
import { fecha, hoy } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";

// `equipo` necesita: id, codigo, articulo y fecha_prox_mant.
export default function FormProximaFecha({ equipo, onCerrar, onHecho }) {
  const actual = equipo.fecha_prox_mant ?? "";
  const [clave] = useState(claveNueva);
  const [dia, setDia] = useState(actual);
  const [quitar, setQuitar] = useState(false);
  const [observaciones, setObservaciones] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se guardó: repetir podría cargarlo dos veces.
  const [incierto, setIncierto] = useState(false);

  // Vaciar el campo no quita la fecha: para eso está la casilla.
  const faltaDato = !quitar && (dia === "" || dia === actual);

  async function confirmar(ev) {
    ev.preventDefault();
    if (faltaDato || guardando || incierto) return;
    setGuardando(true);
    setError(null);
    try {
      await fijarProximoMantenimiento(equipo.id, quitar ? null : dia, observaciones, clave);
      onHecho();
    } catch (e) {
      // P0001 y 42501 son rechazos de la base, con el mensaje ya en castellano.
      const rechazo = ["P0001", "42501"].includes(e.code);
      setIncierto(!rechazo);
      setError(rechazo
        ? e.message
        : "No se pudo confirmar si se guardó. Cerrá este cuadro y revisá el historial antes de repetir.");
      setGuardando(false);
    }
  }

  return (
    // Al cerrar con un error se recarga: el equipo puede haber cambiado.
    <Dialogo titulo="Próximo mantenimiento" fijo={guardando} onCerrar={error ? onHecho : onCerrar}>
      <div className="dialogo-equipo">
        <strong>{equipo.codigo}</strong>
        <span>{equipo.articulo}</span>
      </div>
      <form onSubmit={confirmar}>
        <p className="dialogo-nota">
          {actual ? `Hoy está cargado el ${fecha(actual)}.` : "Todavía no tiene fecha."} Si el mantenimiento ya se
          hizo, usá “Registrar mantenimiento”.
        </p>
        <label>
          Fecha del próximo mantenimiento
          <input type="date" value={dia} onChange={(ev) => setDia(ev.target.value)} disabled={quitar} />
        </label>
        {actual && (
          <label className="dialogo-casilla">
            <input type="checkbox" checked={quitar} onChange={(ev) => setQuitar(ev.target.checked)} />
            Dejarlo sin fecha
          </label>
        )}
        <label>
          Observaciones (opcional)
          <textarea value={observaciones} onChange={(ev) => setObservaciones(ev.target.value)} rows="2" />
        </label>
        {!quitar && dia !== "" && dia < hoy() && (
          <p className="dialogo-nota" role="status">Es una fecha pasada: el equipo va a figurar vencido.</p>
        )}
        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={error ? onHecho : onCerrar} disabled={guardando}>
            Cancelar
          </button>
          <button type="submit" className="btn" disabled={faltaDato || guardando || incierto}>
            {guardando ? "Guardando…" : "Guardar"}
          </button>
        </div>
      </form>
    </Dialogo>
  );
}
