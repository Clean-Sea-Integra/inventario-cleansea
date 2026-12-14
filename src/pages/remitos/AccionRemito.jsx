import { useState } from "react";
import { claveNueva } from "../../api/guardar";
import { anularRemito, confirmarRemito, rechazarRemito } from "../../api/remitos";
import { avisoCantidad, leerCantidad, normalizar, numero } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";

const DEVOLUCIONES = {
  rechazar: { titulo: "Rechazar remito", boton: "Rechazar", ejecutar: rechazarRemito },
  anular: { titulo: "Anular remito", boton: "Anular remito", ejecutar: anularRemito },
};

const plural = (n, uno, varios) => `${numero(n)} ${n === 1 ? uno : varios}`;

// Envío de cualquiera de las tres acciones. Después de un error se recarga el
// remito: alguien pudo cerrarlo, o no saberse si se guardó.
function useEnvio(onCerrar, onHecho) {
  const [clave] = useState(claveNueva);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);

  async function enviar(operacion) {
    if (guardando || error) return;
    setGuardando(true);
    try {
      await operacion(clave);
      onHecho();
    } catch (e) {
      // P0001 y 42501 son rechazos de la base, con el mensaje ya en castellano.
      setError(["P0001", "42501"].includes(e.code)
        ? e.message
        : "No se pudo confirmar si se guardó. Cerrá este cuadro y revisá el estado del remito.");
      setGuardando(false);
    }
  }

  return { guardando, error, enviar, cerrar: error ? onHecho : onCerrar };
}

function Botones({ envio, boton, peligro, falta }) {
  const { guardando, error, cerrar } = envio;
  return (
    <>
      {error && <p className="dialogo-error" role="alert">{error}</p>}
      <div className="dialogo-botones">
        <button type="button" className="page-btn" onClick={cerrar} disabled={guardando}>
          {error ? "Cerrar" : "Cancelar"}
        </button>
        {!error && (
          <button type="submit" className={`btn ${peligro ? "btn-peligro" : ""}`} disabled={falta || guardando}>
            {guardando ? "Guardando…" : boton}
          </button>
        )}
      </div>
    </>
  );
}

function Encabezado({ remito, peligro }) {
  return (
    <div className={`dialogo-equipo ${peligro ? "peligro" : ""}`}>
      <strong>{remito.numero}</strong>
      <span>{remito.origen} → {remito.destino}</span>
      <span className="tenue">
        {plural(remito.equipos.length, "equipo", "equipos")} · {plural(remito.stock.length, "línea de stock", "líneas de stock")}
      </span>
    </div>
  );
}

// Recepción: todo arranca como recibido y se marca solo lo que falta.
export function Confirmar({ remito, onCerrar, onHecho }) {
  const [noLlegaron, setNoLlegaron] = useState(() => new Set());
  // id del ítem → cantidad escrita; lo que no se tocó llegó entero.
  const [recibidas, setRecibidas] = useState({});
  const [q, setQ] = useState("");
  const [valores, setValores] = useState({ motivo: "", lugar: "", observaciones: "" });
  const envio = useEnvio(onCerrar, onHecho);

  const campo = (nombre) => ({
    value: valores[nombre],
    onChange: (ev) => setValores({ ...valores, [nombre]: ev.target.value }),
  });

  const stock = remito.stock.map((s) => {
    const texto = recibidas[s.id] ?? String(s.enviada).replace(".", ",");
    const cantidad = leerCantidad(texto, s.unidad);
    let aviso = null;
    if (cantidad === null) aviso = avisoCantidad(s.unidad);
    else if (cantidad > s.enviada) aviso = `No puede superar lo enviado (${numero(s.enviada)} ${s.unidad}).`;
    return { ...s, texto, cantidad, aviso };
  });
  const stockMal = stock.some((s) => s.aviso);
  const stockIncompleto = stock.filter((s) => !s.aviso && s.cantidad < s.enviada);
  const hayFaltantes = noLlegaron.size > 0 || stockIncompleto.length > 0;
  const falta = stockMal || (hayFaltantes && !valores.motivo.trim());

  const buscado = normalizar(q);
  const visibles = remito.equipos.filter((e) => normalizar(`${e.codigo} ${e.articulo}`).includes(buscado));

  function marcar(id, llego) {
    const nuevos = new Set(noLlegaron);
    if (llego) nuevos.delete(id);
    else nuevos.add(id);
    setNoLlegaron(nuevos);
  }

  function confirmar(ev) {
    ev.preventDefault();
    if (falta) return;
    envio.enviar((clave) => confirmarRemito(remito.id, {
      // Solo viaja lo que no llegó completo.
      recibidos: [
        ...[...noLlegaron].map((id) => ({ item_id: id, recibido: false })),
        ...stockIncompleto.map((s) => ({ item_id: s.id, cantidad_recibida: s.cantidad })),
      ],
      motivo: hayFaltantes ? valores.motivo : null,
      lugar: valores.lugar || null,
      observaciones: valores.observaciones,
    }, clave));
  }

  return (
    <Dialogo titulo="Confirmar recepción" fijo={envio.guardando} onCerrar={envio.cerrar}>
      <Encabezado remito={remito} />
      <p className="dialogo-nota">Está todo marcado como recibido: desmarcá o corregí solo lo que falta.</p>
      <form onSubmit={confirmar}>
        {remito.equipos.length > 0 && (
          <fieldset className="recepcion">
            <legend>Equipos</legend>
            {remito.equipos.length > 8 && (
              <input type="text" value={q} onChange={(ev) => setQ(ev.target.value)}
                placeholder="Buscar código o artículo" aria-label="Buscar en el remito" />
            )}
            <ul>
              {visibles.map((e) => (
                <li key={e.id}>
                  <label className={noLlegaron.has(e.id) ? "falta" : ""}>
                    <input type="checkbox" checked={!noLlegaron.has(e.id)} onChange={(ev) => marcar(e.id, ev.target.checked)} />
                    <span><strong>{e.codigo}</strong> {e.articulo}</span>
                  </label>
                </li>
              ))}
              {visibles.length === 0 && <li className="tenue">No hay equipos con esa búsqueda.</li>}
            </ul>
          </fieldset>
        )}
        {stock.length > 0 && (
          <fieldset className="recepcion">
            <legend>Stock: cantidad recibida</legend>
            <ul>
              {stock.map((s) => (
                <li key={s.id}>
                  <label>
                    {s.articulo}{s.lugar && ` (salió de ${s.lugar})`} · enviado {numero(s.enviada)} {s.unidad}
                    <input type="text" inputMode={s.unidad === "u" ? "numeric" : "decimal"} value={s.texto}
                      onChange={(ev) => setRecibidas({ ...recibidas, [s.id]: ev.target.value })} />
                  </label>
                  {s.aviso && <p className="dialogo-error">{s.aviso}</p>}
                </li>
              ))}
            </ul>
          </fieldset>
        )}

        {hayFaltantes && (
          <>
            <p className="dialogo-error">
              {noLlegaron.size + stockIncompleto.length === 1 ? "Falta" : "Faltan"} {[
                noLlegaron.size > 0 && plural(noLlegaron.size, "equipo", "equipos"),
                stockIncompleto.length > 0 && `stock en ${plural(stockIncompleto.length, "línea", "líneas")}`,
              ].filter(Boolean).join(" y ")}: queda registrado como pérdida.
            </p>
            <label>
              Motivo de lo que falta (obligatorio)
              <textarea {...campo("motivo")} rows="2" required />
            </label>
          </>
        )}
        <label>
          Lugar donde queda en {remito.destino} (opcional)
          <select {...campo("lugar")}>
            <option value="">Sin lugar</option>
            {remito.lugaresDestino.map((l) => <option key={l.id} value={l.id}>{l.nombre}</option>)}
          </select>
        </label>
        <label>
          Observaciones (opcional)
          <textarea {...campo("observaciones")} rows="2" />
        </label>
        <Botones envio={envio} falta={falta} peligro={hayFaltantes}
          boton={hayFaltantes ? "Confirmar con faltantes" : "Confirmar todo"} />
      </form>
    </Dialogo>
  );
}

// Rechazar o anular: todo vuelve al origen.
export function Devolver({ tipo, remito, onCerrar, onHecho }) {
  const [motivo, setMotivo] = useState("");
  const [observaciones, setObservaciones] = useState("");
  const envio = useEnvio(onCerrar, onHecho);
  const { titulo, boton, ejecutar } = DEVOLUCIONES[tipo];

  function confirmar(ev) {
    ev.preventDefault();
    if (!motivo.trim()) return;
    envio.enviar((clave) => ejecutar(remito.id, motivo, observaciones, clave));
  }

  return (
    <Dialogo titulo={titulo} fijo={envio.guardando} onCerrar={envio.cerrar}>
      <Encabezado remito={remito} peligro />
      <p className="dialogo-nota">Todo vuelve a {remito.origen}. El remito no se puede volver a abrir.</p>
      <form onSubmit={confirmar}>
        <label>
          Motivo (obligatorio)
          <textarea value={motivo} onChange={(ev) => setMotivo(ev.target.value)} rows="2" required />
        </label>
        <label>
          Observaciones (opcional)
          <textarea value={observaciones} onChange={(ev) => setObservaciones(ev.target.value)} rows="2" />
        </label>
        <Botones envio={envio} falta={!motivo.trim()} peligro boton={boton} />
      </form>
    </Dialogo>
  );
}
