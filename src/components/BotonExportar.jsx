import { useState } from "react";

// Exporta lo que la tabla muestra con los filtros de ahora (todas las filas, no solo la página).
// La librería de Excel se descarga recién al tocar un botón.
export default function BotonExportar({ nombre, columnas, filas }) {
  const [trabajando, setTrabajando] = useState(false);
  const [fallo, setFallo] = useState(false);

  async function exportar(formato) {
    setTrabajando(true);
    setFallo(false);
    try {
      const { descargarTabla } = await import("../lib/exportar");
      await descargarTabla({ nombre, columnas, filas, formato });
    } catch {
      setFallo(true);
    } finally {
      setTrabajando(false);
    }
  }

  return (
    <span className="exportar">
      {fallo && <span className="error-chico" role="alert">No se pudo exportar.</span>}
      <span className="tenue">Exportar</span>
      <button className="page-btn" disabled={trabajando || filas.length === 0} onClick={() => exportar("xlsx")}>
        {trabajando ? "Generando…" : "Excel"}
      </button>
      <button className="page-btn" disabled={trabajando || filas.length === 0} onClick={() => exportar("csv")}>CSV</button>
    </span>
  );
}
