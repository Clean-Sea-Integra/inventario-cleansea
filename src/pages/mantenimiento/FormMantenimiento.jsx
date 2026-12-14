import { useState } from "react";
import { claveNueva } from "../../api/guardar";
import { registrarMantenimiento } from "../../api/inventario";
import { fecha, hoy } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";

const RESULTADOS = ["OK", "Requiere reparación", "Fuera de servicio"];

// Solo para el aviso previo: las fechas y el estado los decide la base.
function sumarDias(iso, dias) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function avisoFechas(equipo, tipo, dia) {
  if (tipo === "correctivo") return "Un correctivo no cambia las fechas de mantenimiento.";
  if (equipo.fecha_ult_mant && dia < equipo.fecha_ult_mant) {
    return `Las fechas no cambian: ya hay un preventivo posterior (${fecha(equipo.fecha_ult_mant)}).`;
  }
  const proximo = sumarDias(dia, equipo.frecuenciaDias);
  if (dia < hoy() && equipo.fecha_prox_mant > proximo) {
    return `Próximo mantenimiento: ${fecha(proximo)}, salvo que el ${fecha(equipo.fecha_prox_mant)} se haya fijado a mano después de ese día: en ese caso, queda como está.`;
  }
  return `Próximo mantenimiento: ${fecha(proximo)}${proximo < hoy() ? " (ya vencido)" : ""}.`;
}

function avisoEstado(actual, resultado, dia) {
  let nuevo = actual;
  if (resultado === "Requiere reparación") nuevo = "En reparación";
  else if (resultado === "Fuera de servicio") nuevo = "Fuera de servicio";
  else if (actual === "En reparación" || actual === "Fuera de servicio") nuevo = "Disponible";
  if (nuevo === actual) return `El estado queda en ${actual}.`;
  if (resultado === "OK" && dia < hoy()) {
    return `El estado pasa de ${actual} a ${nuevo}, salvo que haya cambiado después de ese día: en ese caso, queda en ${actual}.`;
  }
  return `El estado pasa de ${actual} a ${nuevo}.`;
}

// `equipo` necesita: id, codigo, articulo, estado, llevaMantenimiento,
// frecuenciaDias, fecha_ult_mant y fecha_prox_mant.
export default function FormMantenimiento({ equipo, onCerrar, onHecho }) {
  const [clave] = useState(claveNueva);
  const [valores, setValores] = useState({
    fecha: hoy(),
    tipo: equipo.llevaMantenimiento ? "" : "correctivo",
    resultado: "",
    descripcion: "",
    responsable: "",
    observaciones: "",
  });
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se guardó: repetir podría cargarlo dos veces.
  const [incierto, setIncierto] = useState(false);

  const campo = (nombre) => ({
    value: valores[nombre],
    onChange: (ev) => setValores({ ...valores, [nombre]: ev.target.value }),
  });
  const fechaValida = valores.fecha !== "" && valores.fecha <= hoy();
  const faltaDato = !fechaValida || !valores.tipo || !valores.resultado
    || !valores.descripcion.trim() || !valores.responsable.trim();

  async function confirmar(ev) {
    ev.preventDefault();
    if (faltaDato || guardando || incierto) return;
    setGuardando(true);
    setError(null);
    try {
      await registrarMantenimiento(equipo.id, valores, clave);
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
    <Dialogo titulo="Registrar mantenimiento" fijo={guardando} onCerrar={error ? onHecho : onCerrar}>
      <div className="dialogo-equipo">
        <strong>{equipo.codigo}</strong>
        <span>{equipo.articulo}</span>
      </div>
      <form onSubmit={confirmar}>
        <label>
          Fecha en que se hizo
          <input type="date" {...campo("fecha")} max={hoy()} required />
        </label>
        <label>
          Tipo
          <select {...campo("tipo")} required>
            {equipo.llevaMantenimiento && (
              <>
                <option value="">Elegir…</option>
                <option value="preventivo">Preventivo</option>
              </>
            )}
            <option value="correctivo">Correctivo</option>
          </select>
        </label>
        {!equipo.llevaMantenimiento && (
          <p className="dialogo-nota">Este artículo no lleva mantenimiento: solo se registran correctivos.</p>
        )}
        <label>
          Resultado
          <select {...campo("resultado")} required>
            <option value="">Elegir…</option>
            {RESULTADOS.map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
        <label>
          Qué se hizo
          <textarea {...campo("descripcion")} rows="2" required />
        </label>
        <label>
          Responsable (quién lo hizo)
          <input type="text" {...campo("responsable")} required />
        </label>
        <label>
          Observaciones (opcional)
          <textarea {...campo("observaciones")} rows="2" />
        </label>
        {fechaValida && valores.tipo && valores.resultado && (
          <p className="dialogo-nota" role="status">
            {avisoFechas(equipo, valores.tipo, valores.fecha)} {avisoEstado(equipo.estado, valores.resultado, valores.fecha)}
          </p>
        )}
        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={error ? onHecho : onCerrar} disabled={guardando}>
            Cancelar
          </button>
          <button type="submit" className="btn" disabled={faltaDato || guardando || incierto}>
            {guardando ? "Guardando…" : "Registrar"}
          </button>
        </div>
      </form>
    </Dialogo>
  );
}
