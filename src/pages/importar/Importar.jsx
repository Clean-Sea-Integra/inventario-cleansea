import { useState } from "react";
import { leerListasPlantillas } from "../../api/inventario";
import { PLANTILLAS, descargarPlantilla } from "../../lib/plantillas";

// Por ahora solo las plantillas; la carga del archivo (simular y cargar) llega después.
export default function Importar() {
  const [trabajando, setTrabajando] = useState(null);
  const [fallo, setFallo] = useState(false);

  async function bajar(tipo) {
    setTrabajando(tipo);
    setFallo(false);
    try {
      await descargarPlantilla(tipo, await leerListasPlantillas());
    } catch {
      setFallo(true);
    } finally {
      setTrabajando(null);
    }
  }

  return (
    <main className="ficha">
      <section className="ficha-seccion">
        <h2>Importar desde Excel</h2>
        <p>
          La importación solo agrega: nunca modifica ni borra lo que ya está cargado. Descargá la plantilla,
          completala y después subila: primero se simula y se muestra qué pasaría, y recién ahí se carga.
        </p>
      </section>

      <section className="ficha-seccion">
        <h2>Plantillas</h2>
        <p>
          Cada plantilla trae la hoja Listas con los valores válidos de hoy (artículos, ubicaciones, lugares…).
          Para completar fechas de mantenimiento de equipos que ya existen, usá la exportación de la pantalla de
          Equipos: se vuelve a subir con las fechas completas.
        </p>
        {fallo && <p className="error-chico" role="alert">No se pudo armar la plantilla. Intentá de nuevo.</p>}
        <ul className="plantillas">
          {Object.entries(PLANTILLAS).map(([tipo, p]) => (
            <li key={tipo}>
              <div>
                <strong>{p.nombre}</strong>
                <span className="tenue">{p.descripcion}</span>
              </div>
              <button className="page-btn" disabled={trabajando !== null} onClick={() => bajar(tipo)}>
                {trabajando === tipo ? "Generando…" : "Descargar plantilla"}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
