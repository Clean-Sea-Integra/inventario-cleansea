import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { leerTablero } from "../../api/tablero";
import { numero } from "../../lib/formatos";

// Los nombres son las columnas de la vista inv_kpi_disponibilidad.
const ESTADOS = [
  { clave: "disponibles", texto: "Disponible" },
  { clave: "en_uso", texto: "En uso" },
  { clave: "en_reparacion", texto: "En reparación" },
  { clave: "fuera_de_servicio", texto: "Fuera de servicio" },
  { clave: "en_transito", texto: "En tránsito" },
];

const MAX_STOCK_BAJO = 10;

const porcentaje = (parte, total) => (total > 0 ? Math.round((100 * parte) / total) : 0);

function Barra({ fila }) {
  const descripcion = ESTADOS.map((e) => `${e.texto}: ${fila[e.clave]}`).join(", ");
  return (
    <div className="barra-disp" role="img" aria-label={descripcion}>
      {ESTADOS.map((e) => fila[e.clave] > 0 && (
        <span key={e.clave} className={`seg-${e.clave}`} style={{ width: `${(100 * fila[e.clave]) / fila.total}%` }} />
      ))}
    </div>
  );
}

function Disponibilidad({ filas }) {
  const navegar = useNavigate();
  const general = {
    total: 0, disponibles: 0, en_uso: 0, en_reparacion: 0, fuera_de_servicio: 0, en_transito: 0,
  };
  for (const f of filas) for (const k of Object.keys(general)) general[k] += f[k];

  const fila = (f, clave, nombre, destino) => (
    <tr key={clave} className={destino ? "fila-link" : ""} onClick={destino ? () => navegar(destino) : undefined}>
      <td>{nombre}</td>
      <td className="derecha">{numero(f.total)}</td>
      <td>
        {f.total === 0
          ? <span className="tenue">Sin equipos</span>
          : (
            <div className="disp-celda">
              <Barra fila={f} />
              <span className="pct">{porcentaje(f.disponibles, f.total)}%</span>
            </div>
          )}
      </td>
      {ESTADOS.map((e) => <td key={e.clave} className="derecha solo-grande">{numero(f[e.clave])}</td>)}
    </tr>
  );

  return (
    <section className="tablero-seccion">
      <h2>Disponibilidad por ubicación</h2>
      <p className="tablero-nota">Equipos activos. El porcentaje es el de equipos disponibles sobre el total.</p>
      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Ubicación</th>
              <th className="derecha">Total</th>
              <th>% disponible</th>
              {ESTADOS.map((e) => <th key={e.clave} className="derecha solo-grande">{e.texto}</th>)}
            </tr>
          </thead>
          <tbody>
            {fila(general, "todas", <strong>Todas</strong>, "/equipos")}
            {filas.map((f) => fila(f, f.ubicacion_id,
              <>
                <span className="codigo">{f.ubicacion_codigo}</span>
                <span className="segunda-linea">{f.ubicacion_nombre}</span>
              </>,
              `/equipos?ubicacion=${f.ubicacion_id}`))}
          </tbody>
        </table>
      </div>
      <ul className="leyenda" aria-label="Referencias de colores">
        {ESTADOS.map((e) => (
          <li key={e.clave}><span className={`punto seg-${e.clave}`} />{e.texto}</li>
        ))}
      </ul>
    </section>
  );
}

function Mantenimiento({ datos }) {
  const { vencidos, proximos, sinFecha } = datos;
  return (
    <section className="tablero-seccion">
      <h2>Mantenimiento</h2>
      <p className="tablero-nota">Los equipos sin fecha de próximo mantenimiento no cuentan como vencidos.</p>
      <div className="kpis">
        <Link className={`kpi ${vencidos > 0 ? "kpi-rojo" : ""}`} to="/mantenimiento?vista=vencido">
          <span className="kpi-num">{numero(vencidos)}</span>
          <span className="kpi-etiqueta">Vencidos</span>
        </Link>
        <Link className="kpi" to="/mantenimiento?vista=proximo">
          <span className="kpi-num">{numero(proximos)}</span>
          <span className="kpi-etiqueta">Vencen en los próximos 30 días</span>
        </Link>
        <Link className="kpi" to="/mantenimiento?vista=sin_fecha">
          <span className="kpi-num">{numero(sinFecha)}</span>
          <span className="kpi-etiqueta">Sin fecha cargada</span>
        </Link>
      </div>
    </section>
  );
}

function StockBajo({ lineas, lineasConMinimo }) {
  const navegar = useNavigate();
  const visibles = lineas.slice(0, MAX_STOCK_BAJO);
  // Se abre el stock de esa ubicación, buscando el artículo.
  const abrir = (l) => navegar(`/stock?ubicacion=${l.ubicacion_id}&q=${encodeURIComponent(l.articulo_nombre)}`);

  return (
    <section className="tablero-seccion">
      <h2>Stock bajo el mínimo</h2>
      <p className="tablero-nota">
        {lineasConMinimo === 0
          ? "Todavía no hay líneas con mínimo cargado: el admin lo define en la pantalla de Stock."
          : `Se controlan ${numero(lineasConMinimo)} ${lineasConMinimo === 1 ? "línea con mínimo cargado" : "líneas con mínimo cargado"}.`}
      </p>
      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Artículo</th>
              <th>Ubicación</th>
              <th className="derecha">Cantidad</th>
              <th className="derecha solo-grande">Mínimo</th>
              <th className="derecha">Falta</th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((l) => (
              <tr key={l.stock_id} className="fila-link" onClick={() => abrir(l)}>
                <td>{l.articulo_nombre}</td>
                <td>
                  <span className="codigo">{l.ubicacion_codigo}</span>
                  {l.lugar_nombre && <span className="segunda-linea">{l.lugar_nombre}</span>}
                </td>
                <td className="derecha cantidad">{numero(l.cantidad)}</td>
                <td className="derecha solo-grande">{numero(l.minimo)}</td>
                <td className="derecha"><span className="badge badge-rojo">{numero(l.faltante)} {l.unidad_medida}</span></td>
              </tr>
            ))}
            {lineas.length === 0 && (
              <tr><td colSpan="5" className="vacio">Ninguna línea está por debajo de su mínimo.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {lineas.length > MAX_STOCK_BAJO && (
        <p className="tablero-nota">
          Se muestran las {MAX_STOCK_BAJO} con más faltante, de {numero(lineas.length)}. <Link to="/stock">Ver el stock</Link>
        </p>
      )}
    </section>
  );
}

export default function Tablero() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vigente = true;
    leerTablero()
      .then((d) => vigente && setDatos(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudo cargar el tablero</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando tablero…</h1></main>;

  return (
    <main className="tablero">
      <Disponibilidad filas={datos.disponibilidad} />
      <Mantenimiento datos={datos.mantenimiento} />
      <StockBajo lineas={datos.stockBajo} lineasConMinimo={datos.lineasConMinimo} />
    </main>
  );
}
