import { useState } from "react";
import { claveNueva } from "../../api/guardar";
import { ajustarStock, configurarStock, consumirStock, ingresarStock, perderStock } from "../../api/inventario";
import { avisoCantidad, leerCantidad, numero } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";

const ACCIONES = {
  consumo: {
    titulo: "Consumo",
    campo: "Cantidad usada",
    boton: "Registrar consumo",
    ejecutar: (l, n, v, clave) => consumirStock(l.id, n, v.motivo, v.observaciones, clave),
  },
  perdida: {
    titulo: "Pérdida",
    campo: "Cantidad perdida",
    boton: "Registrar pérdida",
    peligro: true,
    pideMotivo: true,
    ejecutar: (l, n, v, clave) => perderStock(l.id, n, v.motivo, v.observaciones, clave),
  },
  ajuste: {
    titulo: "Ajuste",
    campo: "Cantidad contada",
    boton: "Ajustar",
    pideMotivo: true,
    ejecutar: (l, n, v, clave) => ajustarStock(l.id, n, v.motivo, v.observaciones, clave),
  },
  ingreso: {
    titulo: "Ingreso",
    campo: "Cantidad que entra",
    boton: "Registrar ingreso",
    sinMotivo: true,
    ejecutar: (l, n, v, clave) => ingresarStock(l.articulo_id, l.ubicacion_id, n, l.lugar_id, v.observaciones, clave),
  },
  // No cambia la cantidad ni deja movimiento.
  configurar: {
    titulo: "Mínimo y notas",
    boton: "Guardar",
    soloAdmin: true,
  },
};

// Qué le falta o sobra a la cantidad escrita, o null si está bien.
function problema(tipo, cantidad, linea) {
  if (cantidad === null) return avisoCantidad(linea.unidad);
  if (tipo === "ajuste") {
    return cantidad === linea.cantidad ? "Es lo mismo que hay: no hay nada que ajustar." : null;
  }
  if (cantidad === 0) return "La cantidad tiene que ser mayor que cero.";
  if (tipo !== "ingreso" && cantidad > linea.cantidad) return `No alcanza: hay ${numero(linea.cantidad)} ${linea.unidad}.`;
  return null;
}

// Cómo queda la línea si se confirma.
function resultado(tipo, cantidad, linea) {
  const { unidad } = linea;
  if (tipo === "ingreso") return `Quedan ${numero((linea.cantidad * 100 + cantidad * 100) / 100)} ${unidad}.`;
  if (tipo !== "ajuste") return `Quedan ${numero((linea.cantidad * 100 - cantidad * 100) / 100)} ${unidad}.`;
  const diferencia = (cantidad * 100 - linea.cantidad * 100) / 100;
  return `Hay ${numero(linea.cantidad)}, quedan ${numero(cantidad)} ${unidad}: ${diferencia > 0 ? "+" : "−"}${numero(Math.abs(diferencia))}.`;
}

// Lo que cambió del mínimo y las notas: solo eso se manda. Vacío es null.
function cambiosDe(valores, linea) {
  const cambios = {};
  const minimo = valores.minimo.trim() ? leerCantidad(valores.minimo, linea.unidad) : null;
  if (minimo !== linea.minimo) cambios.minimo = minimo;
  const notas = valores.notas.trim() || null;
  if (notas !== (linea.notas || null)) cambios.notas = notas;
  return cambios;
}

const VACIO = { cantidad: "", motivo: "", observaciones: "", minimo: "", notas: "" };

// Operaciones sobre una línea de stock.
export default function AccionStock({ linea, esAdmin, onCerrar, onHecho }) {
  const [claveGuardado] = useState(claveNueva);
  const [tipo, setTipo] = useState("consumo");
  const [valores, setValores] = useState(VACIO);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se guardó: repetir podría descontar dos veces.
  const [incierto, setIncierto] = useState(false);

  const { campo: etiqueta, boton, peligro, pideMotivo, sinMotivo, ejecutar } = ACCIONES[tipo];
  const configurando = tipo === "configurar";
  const cantidad = leerCantidad(valores.cantidad, linea.unidad);
  let aviso = null;
  let falta;
  if (configurando) {
    const minimoMal = valores.minimo.trim() && leerCantidad(valores.minimo, linea.unidad) === null;
    if (minimoMal) aviso = avisoCantidad(linea.unidad);
    falta = Boolean(aviso) || Object.keys(cambiosDe(valores, linea)).length === 0;
  } else {
    if (valores.cantidad.trim()) aviso = problema(tipo, cantidad, linea);
    falta = !valores.cantidad.trim() || Boolean(aviso) || (pideMotivo && !valores.motivo.trim());
  }
  // Después de un error se recarga la tabla: la cantidad puede haber cambiado.
  const cerrar = error ? onHecho : onCerrar;

  const campo = (nombre) => ({
    value: valores[nombre],
    onChange: (ev) => setValores({ ...valores, [nombre]: ev.target.value }),
  });

  function elegir(nuevo) {
    setTipo(nuevo);
    // Mínimo y notas arrancan con lo que tiene la línea.
    setValores(nuevo === "configurar"
      ? {
        ...VACIO,
        minimo: linea.minimo === null ? "" : String(linea.minimo).replace(".", ","),
        notas: linea.notas ?? "",
      }
      : VACIO);
  }

  async function confirmar(ev) {
    ev.preventDefault();
    if (falta || guardando || incierto) return;
    setGuardando(true);
    setError(null);
    try {
      if (configurando) await configurarStock(linea.id, cambiosDe(valores, linea));
      else await ejecutar(linea, cantidad, valores, claveGuardado);
      onHecho();
    } catch (e) {
      // P0001 y 42501 son rechazos de la base, con el mensaje ya en castellano.
      const rechazo = ["P0001", "42501"].includes(e.code);
      setError(rechazo
        ? e.message
        : `No se pudo confirmar si se guardó. Cerrá este cuadro y revisá ${configurando ? "la línea" : "la cantidad"} antes de repetir.`);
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
        {Object.entries(ACCIONES).filter(([, a]) => esAdmin || !a.soloAdmin).map(([clave, a]) => (
          <button key={clave} type="button" className={`page-btn ${clave === tipo ? "activa" : ""}`}
            aria-pressed={clave === tipo} disabled={guardando || Boolean(error)} onClick={() => elegir(clave)}>
            {a.titulo}
          </button>
        ))}
      </div>
      <form onSubmit={confirmar}>
        {configurando ? (
          <>
            <label>
              Mínimo ({linea.unidad}), vacío si no tiene
              <input type="text" inputMode={linea.unidad === "u" ? "numeric" : "decimal"} {...campo("minimo")} />
            </label>
            {aviso && <p className="dialogo-error">{aviso}</p>}
            <label>
              Notas de la línea
              <textarea {...campo("notas")} rows="3" />
            </label>
          </>
        ) : (
          <>
            <label>
              {etiqueta} ({linea.unidad})
              <input type="text" inputMode={linea.unidad === "u" ? "numeric" : "decimal"} {...campo("cantidad")} required />
            </label>
            {aviso && <p className="dialogo-error">{aviso}</p>}
            {!aviso && cantidad !== null && <p className="dialogo-nota">{resultado(tipo, cantidad, linea)}</p>}
            {!sinMotivo && (
              <label>
                Motivo ({pideMotivo ? "obligatorio" : "opcional"})
                <textarea {...campo("motivo")} rows="2" required={pideMotivo} />
              </label>
            )}
            <label>
              Observaciones (opcional)
              <textarea {...campo("observaciones")} rows="2" />
            </label>
          </>
        )}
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
