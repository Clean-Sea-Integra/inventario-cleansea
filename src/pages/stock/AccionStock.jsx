import { useState } from "react";
import { ajustarStock, consumirStock, perderStock } from "../../api/inventario";
import { numero } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";

const ACCIONES = {
  consumo: {
    titulo: "Consumo",
    campo: "Cantidad usada",
    boton: "Registrar consumo",
    ejecutar: (id, n, v) => consumirStock(id, n, v.motivo, v.observaciones),
  },
  perdida: {
    titulo: "Pérdida",
    campo: "Cantidad perdida",
    boton: "Registrar pérdida",
    peligro: true,
    pideMotivo: true,
    ejecutar: (id, n, v) => perderStock(id, n, v.motivo, v.observaciones),
  },
  ajuste: {
    titulo: "Ajuste",
    campo: "Cantidad contada",
    boton: "Ajustar",
    pideMotivo: true,
    ejecutar: (id, n, v) => ajustarStock(id, n, v.motivo, v.observaciones),
  },
};

// Texto → número, o null si no se entiende. Acepta coma o punto decimal; no
// acepta punto de miles ("1.000" se rechaza en vez de leerse como 1).
function leerCantidad(texto, unidad) {
  const formato = unidad === "u" ? /^\d+$/ : /^\d+([.,]\d{1,2})?$/;
  const limpio = texto.trim();
  return formato.test(limpio) ? Number(limpio.replace(",", ".")) : null;
}

// Qué le falta o sobra a la cantidad escrita, o null si está bien.
function problema(tipo, cantidad, linea) {
  if (cantidad === null) {
    return linea.unidad === "u"
      ? "Escribí un número entero, sin puntos."
      : "Escribí un número con hasta 2 decimales, sin punto de miles.";
  }
  if (tipo === "ajuste") {
    return cantidad === linea.cantidad ? "Es lo mismo que hay: no hay nada que ajustar." : null;
  }
  if (cantidad === 0) return "La cantidad tiene que ser mayor que cero.";
  if (cantidad > linea.cantidad) return `No alcanza: hay ${numero(linea.cantidad)} ${linea.unidad}.`;
  return null;
}

// Cómo queda la línea si se confirma.
function resultado(tipo, cantidad, linea) {
  const { unidad } = linea;
  if (tipo !== "ajuste") return `Quedan ${numero((linea.cantidad * 100 - cantidad * 100) / 100)} ${unidad}.`;
  const diferencia = (cantidad * 100 - linea.cantidad * 100) / 100;
  return `Hay ${numero(linea.cantidad)}, quedan ${numero(cantidad)} ${unidad}: ${diferencia > 0 ? "+" : "−"}${numero(Math.abs(diferencia))}.`;
}

const VACIO = { cantidad: "", motivo: "", observaciones: "" };

// Operaciones sobre una línea de stock.
export default function AccionStock({ linea, onCerrar, onHecho }) {
  const [tipo, setTipo] = useState("consumo");
  const [valores, setValores] = useState(VACIO);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se guardó: repetir podría descontar dos veces.
  const [incierto, setIncierto] = useState(false);

  const { campo: etiqueta, boton, peligro, pideMotivo, ejecutar } = ACCIONES[tipo];
  const cantidad = leerCantidad(valores.cantidad, linea.unidad);
  const aviso = valores.cantidad.trim() ? problema(tipo, cantidad, linea) : null;
  const falta = !valores.cantidad.trim() || Boolean(aviso) || (pideMotivo && !valores.motivo.trim());
  // Después de un error se recarga la tabla: la cantidad puede haber cambiado.
  const cerrar = error ? onHecho : onCerrar;

  const campo = (nombre) => ({
    value: valores[nombre],
    onChange: (ev) => setValores({ ...valores, [nombre]: ev.target.value }),
  });

  function elegir(nuevo) {
    setTipo(nuevo);
    setValores(VACIO);
  }

  async function confirmar(ev) {
    ev.preventDefault();
    if (falta || guardando || incierto) return;
    setGuardando(true);
    setError(null);
    try {
      await ejecutar(linea.id, cantidad, valores);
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

  return (
    <Dialogo titulo="Operar stock" fijo={guardando} onCerrar={cerrar}>
      <div className={`dialogo-equipo ${peligro ? "peligro" : ""}`}>
        <strong>{numero(linea.cantidad)} {linea.unidad}</strong>
        <span>{linea.articulo}</span>
        <span className="tenue">{[linea.ubicacion, linea.lugar].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="dialogo-tipos">
        {Object.entries(ACCIONES).map(([clave, a]) => (
          <button key={clave} type="button" className={`page-btn ${clave === tipo ? "activa" : ""}`}
            aria-pressed={clave === tipo} disabled={guardando || Boolean(error)} onClick={() => elegir(clave)}>
            {a.titulo}
          </button>
        ))}
      </div>
      <form onSubmit={confirmar}>
        <label>
          {etiqueta} ({linea.unidad})
          <input type="text" inputMode={linea.unidad === "u" ? "numeric" : "decimal"} {...campo("cantidad")} required />
        </label>
        {aviso && <p className="dialogo-error">{aviso}</p>}
        {!aviso && cantidad !== null && <p className="dialogo-nota">{resultado(tipo, cantidad, linea)}</p>}
        <label>
          Motivo ({pideMotivo ? "obligatorio" : "opcional"})
          <textarea {...campo("motivo")} rows="2" required={pideMotivo} />
        </label>
        <label>
          Observaciones (opcional)
          <textarea {...campo("observaciones")} rows="2" />
        </label>
        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={cerrar} disabled={guardando}>Cancelar</button>
          <button type="submit" className={`btn ${peligro ? "btn-peligro" : ""}`} disabled={falta || guardando || incierto}>
            {guardando ? "Guardando…" : boton}
          </button>
        </div>
      </form>
    </Dialogo>
  );
}
