import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { leerTablero, MESES_SIN_MOVIMIENTO } from "../../api/tablero";
import { DIAS_ATRASO } from "../../api/remitos";
import { fechaHora, numero } from "../../lib/formatos";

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
                <td className="derecha"><span className="badge badge-rojo">{numero(l.faltante)}&nbsp;{l.unidad_medida}</span></td>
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

const dias = (n) => (n === 1 ? "1 día" : `${numero(n)} días`);

// Mismo criterio que la lista de remitos: más de 7 días corridos desde la emisión.
const atrasado = (r) => r.dias_pendiente > DIAS_ATRASO;

function RemitosPendientes({ remitos }) {
  const navegar = useNavigate();
  const atrasados = remitos.filter(atrasado).length;
  return (
    <section className="tablero-seccion">
      <h2>Remitos sin confirmar</h2>
      <p className="tablero-nota">
        {remitos.length === 0
          ? "No hay remitos en tránsito."
          : `${numero(remitos.length)} ${remitos.length === 1 ? "remito" : "remitos"} en tránsito, `
            + `${numero(atrasados)} con más de ${DIAS_ATRASO} días.`}
      </p>
      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Remito</th>
              <th>Origen → destino</th>
              <th className="solo-grande">Emitido</th>
              <th className="derecha solo-grande">Ítems</th>
              <th className="derecha">Sin confirmar</th>
            </tr>
          </thead>
          <tbody>
            {remitos.map((r) => (
              <tr key={r.remito_id} className="fila-link" onClick={() => navegar(`/remitos/${r.numero}`)}>
                <td className="codigo">
                  <Link to={`/remitos/${r.numero}`} onClick={(e) => e.stopPropagation()}>{r.numero}</Link>
                </td>
                <td>{r.origen_codigo} → {r.destino_codigo}</td>
                <td className="solo-grande">{fechaHora(r.emitido_el)}</td>
                <td className="derecha solo-grande">{numero(r.items)}</td>
                <td className="derecha">
                  <span className={`badge ${atrasado(r) ? "badge-rojo" : "badge-amarillo"}`}>{dias(r.dias_pendiente)}</span>
                </td>
              </tr>
            ))}
            {remitos.length === 0 && (
              <tr><td colSpan="5" className="vacio">Ningún remito espera confirmación.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function StockEnTransito({ filas }) {
  return (
    <section className="tablero-seccion">
      <h2>Stock en tránsito</h2>
      <p className="tablero-nota">Lo enviado en remitos sin confirmar: ya no está en el origen y todavía no llegó al destino.</p>
      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Artículo</th>
              <th>Hacia</th>
              <th className="derecha">Cantidad</th>
              <th className="derecha solo-grande">Remitos</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={`${f.articulo_id}-${f.destino_id}`}>
                <td>{f.articulo_nombre}</td>
                <td>
                  <span className="codigo">{f.destino_codigo}</span>
                  <span className="segunda-linea">{f.destino_nombre}</span>
                </td>
                <td className="derecha cantidad">{numero(f.cantidad)} {f.unidad_medida}</td>
                <td className="derecha solo-grande">{numero(f.remitos)}</td>
              </tr>
            ))}
            {filas.length === 0 && (
              <tr><td colSpan="4" className="vacio">No hay stock en tránsito.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// "2026-12-01" → "Diciembre de 2026"
function nombreMes(mes) {
  const [anio, m] = mes.split("-").map(Number);
  const texto = new Date(anio, m - 1, 1).toLocaleDateString("es-AR", { month: "long", year: "numeric" });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function Perdidas({ meses }) {
  return (
    <section className="tablero-seccion">
      <h2>Pérdidas por mes y motivo</h2>
      <p className="tablero-nota">
        Los motivos se juntan sin distinguir mayúsculas, acentos ni espacios de más. La cantidad de stock suma unidades
        de medida distintas; "Movimientos" cuenta cada pérdida registrada; "Recuperados" son equipos perdidos que se revivieron después.
      </p>
      {meses.length === 0
        ? <div className="tabla-marco"><p className="sin-resultados">Todavía no se registraron pérdidas.</p></div>
        : meses.map((m) => (
          <div key={m.mes} className="perdidas-mes">
            <h3>{nombreMes(m.mes)}</h3>
            <div className="tabla-marco">
              <table className="tabla">
                <thead>
                  <tr>
                    <th>Motivo</th>
                    <th className="derecha">Equipos</th>
                    <th className="derecha">Recuperados</th>
                    <th className="derecha">Stock (cantidad)</th>
                    <th className="derecha">Movimientos</th>
                  </tr>
                </thead>
                <tbody>
                  {m.filas.map((f) => (
                    <tr key={f.motivo}>
                      <td className="motivo">{f.motivo}</td>
                      <td className="derecha">{numero(f.equipos)}</td>
                      <td className="derecha">{numero(f.equipos_recuperados)}</td>
                      <td className="derecha">{numero(f.cantidad_stock)}</td>
                      <td className="derecha">{numero(f.movimientos)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
    </section>
  );
}

function SinMovimiento({ datos }) {
  const navegar = useNavigate();
  return (
    <section className="tablero-seccion">
      <h2>Equipos sin movimiento</h2>
      <p className="tablero-nota">
        {`Activos con ${MESES_SIN_MOVIMIENTO} meses o más sin movimiento operativo (no cuentan las ediciones); `
          + "si nunca tuvieron, se cuenta desde el alta. "}
        {datos.total === 0
          ? "Hoy no hay ninguno."
          : `Son ${numero(datos.total)}${datos.total > datos.filas.length ? `; se muestran los ${datos.filas.length} más antiguos` : ""}.`}
      </p>
      {datos.total > 0 && (
        <div className="tabla-marco">
          <table className="tabla">
            <thead>
              <tr>
                <th>Código</th>
                <th>Artículo</th>
                <th className="solo-grande">Ubicación</th>
                <th className="derecha">Último movimiento</th>
              </tr>
            </thead>
            <tbody>
              {datos.filas.map((e) => (
                <tr key={e.equipo_id} className="fila-link" onClick={() => navegar(`/equipos/${e.codigo}`)}>
                  <td className="codigo">
                    <Link to={`/equipos/${e.codigo}`} onClick={(ev) => ev.stopPropagation()}>{e.codigo}</Link>
                  </td>
                  <td>{e.articulo_nombre}</td>
                  <td className="solo-grande">{e.ubicacion_codigo}</td>
                  <td className="derecha">
                    {fechaHora(e.ultimo_movimiento).slice(0, 10)}
                    <span className="segunda-linea">{dias(e.dias_sin_movimiento)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
      <RemitosPendientes remitos={datos.remitos} />
      <StockEnTransito filas={datos.enTransito} />
      <Perdidas meses={datos.perdidasPorMes} />
      <SinMovimiento datos={datos.sinMovimiento} />
    </main>
  );
}
