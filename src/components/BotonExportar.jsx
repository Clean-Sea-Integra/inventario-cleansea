import { useState } from "react";
import { esFallaDeCarga } from "../lib/excel";

// Exporta lo que la tabla muestra con los filtros de ahora (todas las filas, no solo la página).
// La librería de Excel se descarga recién al tocar un botón.
// Si la tabla se pagina en la base, en vez de `filas` se pasa `cargarFilas` (trae todo lo filtrado
// al tocar el botón) y `total` (cuántas son, para saber si hay algo que exportar).
export default function BotonExportar({ nombre, columnas, filas, cargarFilas, total }) {
  const [trabajando, setTrabajando] = useState(false);
  const [fallo, setFallo] = useState("");

  async function exportar(formato) {
    setTrabajando(true);
    setFallo("");
    try {
      const { descargarTabla } = await import("../lib/exportar");
      await descargarTabla({ nombre, columnas, filas: cargarFilas ? await cargarFilas() : filas, formato });
    } catch (e) {
      setFallo(esFallaDeCarga(e)
        ? "No se pudo exportar: recargá la página (puede haber una versión nueva)."
        : "No se pudo exportar.");
    } finally {
      setTrabajando(false);
    }
  }

  const sinFilas = cargarFilas ? !total : filas.length === 0;

  return (
    <span className="exportar">
      {fallo && <span className="error-chico" role="alert">{fallo}</span>}
      <span className="tenue">Exportar</span>
      <button className="page-btn" disabled={trabajando || sinFilas} onClick={() => exportar("xlsx")}>
        {trabajando ? "Generando…" : "Excel"}
      </button>
      <button className="page-btn" disabled={trabajando || sinFilas} onClick={() => exportar("csv")}>CSV</button>
    </span>
  );
}
