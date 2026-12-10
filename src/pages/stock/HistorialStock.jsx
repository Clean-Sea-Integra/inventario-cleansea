import { useEffect, useState } from "react";
import { leerHistorialStock } from "../../api/inventario";
import { numero } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";

const TIPOS = {
  INGRESO: "Ingreso",
  CONSUMO: "Consumo",
  PERDIDA: "Pérdida",
  AJUSTE: "Ajuste",
  TRASLADO_SALIDA: "Traslado: salida",
  TRASLADO_ENTRADA: "Traslado: entrada",
};

const FECHA_HORA = new Intl.DateTimeFormat("es-AR", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

// Llegada incompleta de un remito.
function Faltante({ numero: remito, enviada, recibida, unidad }) {
  const perdido = Math.round((enviada - recibida) * 100) / 100;
  return (
    <p>
      Llegaron {numero(recibida)} de {numero(enviada)} {unidad} ({numero(perdido)} {perdido === 1 ? "perdida" : "perdidas"} en
      el camino, remito {remito})
    </p>
  );
}

function Movimiento({ m, unidad }) {
  const { antes, despues } = m.cambios.cantidad;
  const diferencia = Math.round((despues - antes) * 100) / 100;
  return (
    <li>
      <div className="mov-cabecera">
        <strong>{TIPOS[m.tipo] ?? m.tipo}</strong>
        <span>{FECHA_HORA.format(new Date(m.created_at))} · {m.quien}</span>
      </div>
      <p>
        <strong>{diferencia > 0 ? "+" : "−"}{numero(Math.abs(diferencia))} {unidad}</strong>
        <span className="tenue"> · de {numero(antes)} a {numero(despues)}</span>
      </p>
      {m.faltante && <Faltante {...m.faltante} unidad={unidad} />}
      {m.motivo && <p>Motivo: {m.motivo}</p>}
      {m.observaciones && <p className="tenue">{m.observaciones}</p>}
    </li>
  );
}

// Movimientos de una línea de stock. Lo puede ver cualquier rol.
export default function HistorialStock({ linea, onCerrar }) {
  const [lectura, setLectura] = useState(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vigente = true;
    leerHistorialStock(linea)
      .then((movimientos) => vigente && setLectura({ movimientos }))
      .catch(() => vigente && setLectura({ error: true }));
    return () => { vigente = false; };
  }, [linea, intento]);

  let contenido;
  if (!lectura) {
    contenido = <p className="tenue">Cargando…</p>;
  } else if (lectura.error) {
    contenido = (
      <>
        <p>No se pudo cargar el historial.</p>
        <button className="btn" onClick={() => { setLectura(null); setIntento(intento + 1); }}>Reintentar</button>
      </>
    );
  } else if (lectura.movimientos.length === 0) {
    contenido = <p className="tenue">Sin movimientos todavía.</p>;
  } else {
    contenido = (
      <ul className="historial">
        {lectura.movimientos.map((m) => <Movimiento key={m.id} m={m} unidad={linea.unidad} />)}
      </ul>
    );
  }

  return (
    <Dialogo titulo="Historial" onCerrar={onCerrar}>
      <div className="dialogo-equipo">
        <strong>{numero(linea.cantidad)} {linea.unidad}</strong>
        <span>{linea.articulo}</span>
        <span className="tenue">{[linea.ubicacion, linea.lugar].filter(Boolean).join(" · ")}</span>
      </div>
      {contenido}
      <div className="dialogo-botones">
        <button type="button" className="page-btn" onClick={onCerrar}>Cerrar</button>
      </div>
    </Dialogo>
  );
}
