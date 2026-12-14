import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { leerStock } from "../../api/inventario";
import { normalizar, numero } from "../../lib/formatos";
import Filtro from "../../components/Filtro";
import BotonExportar from "../../components/BotonExportar";
import AccionStock from "./AccionStock";
import FormIngreso from "./FormIngreso";
import HistorialStock from "./HistorialStock";

const FILTROS = ["familia", "subtipo", "ubicacion"];
const conId = (lista) => lista.map((x) => ({ valor: x.id, texto: x.nombre }));

// Columnas de la exportación: las mismas dos vistas de la pantalla.
const EXPORTAR_DETALLE = [
  { titulo: "Artículo", ancho: 40, valor: (l) => l.articulo },
  { titulo: "Familia", ancho: 22, valor: (l) => l.familia },
  { titulo: "Ubicación", ancho: 22, valor: (l) => l.ubicacion },
  { titulo: "Lugar", ancho: 20, valor: (l) => l.lugar },
  { titulo: "Cantidad", ancho: 11, tipo: "numero", valor: (l) => l.cantidad },
  { titulo: "Unidad", ancho: 9, valor: (l) => l.unidad },
  { titulo: "Mínimo", ancho: 10, tipo: "numero", valor: (l) => l.minimo },
  { titulo: "Notas", ancho: 40, valor: (l) => l.notas },
];
const EXPORTAR_TOTAL = [
  { titulo: "Artículo", ancho: 40, valor: (t) => t.articulo },
  { titulo: "Familia", ancho: 22, valor: (t) => t.familia },
  { titulo: "Unidad", ancho: 9, valor: (t) => t.unidad },
  { titulo: "Ubicaciones", ancho: 13, tipo: "numero", valor: (t) => t.ubicaciones.size },
  { titulo: "Total", ancho: 11, tipo: "numero", valor: (t) => t.cantidad },
  { titulo: "En tránsito", ancho: 13, tipo: "numero", valor: (t) => t.transito },
];

// Suma por artículo (nunca entre artículos distintos: tienen distintas
// unidades). Lo que está en tránsito va aparte, sin sumarse al total. Un
// artículo sin líneas a la vista aparece igual si `mostrar` acepta su tránsito.
function totalizar(lineas, transito, mostrar) {
  const totales = new Map();
  const de = (x) => {
    let t = totales.get(x.articulo_id);
    if (!t) {
      t = {
        id: x.articulo_id, articulo: x.articulo, familia: x.familia, unidad: x.unidad,
        cantidad: 0, transito: 0, ubicaciones: new Set(),
      };
      totales.set(x.articulo_id, t);
    }
    return t;
  };
  // En centésimos, para que las sumas con decimales den exactas.
  const sumar = (a, b) => (Math.round(a * 100) + Math.round(b * 100)) / 100;
  for (const l of lineas) {
    const t = de(l);
    t.cantidad = sumar(t.cantidad, l.cantidad);
    t.ubicaciones.add(l.ubicacion);
  }
  for (const x of transito) {
    if (!totales.has(x.articulo_id) && !mostrar(x)) continue;
    const t = de(x);
    t.transito = sumar(t.transito, x.cantidad);
  }
  return [...totales.values()].sort((a, b) => a.articulo.localeCompare(b.articulo, "es"));
}

function Cantidad({ fila }) {
  return <td className="derecha cantidad">{numero(fila.cantidad)} <span className="tenue">{fila.unidad}</span></td>;
}

// Sin `onOperar` (consulta, receptor) la tabla es de solo lectura.
function Detalle({ lineas, onOperar, onHistorial }) {
  return (
    <table className="tabla">
      <thead>
        <tr>
          <th>Artículo</th>
          <th className="solo-grande">Familia</th>
          <th>Ubicación</th>
          <th className="solo-grande">Lugar</th>
          <th className="derecha">Cantidad</th>
          <th className="derecha solo-grande">Mínimo</th>
          <th className="solo-grande">Notas</th>
          {onOperar && <th />}
        </tr>
      </thead>
      <tbody>
        {lineas.map((l) => (
          <tr key={l.id}>
            <td>
              <button className="enlace-fila" title="Ver historial" onClick={() => onHistorial(l)}>{l.articulo}</button>
              {/* En el celular el lugar, el mínimo y las notas van acá abajo. */}
              {(l.lugar || l.notas || l.minimo !== null) && (
                <div className="solo-chico">
                  {[l.lugar, l.minimo !== null && `Mínimo: ${numero(l.minimo)}`, l.notas].filter(Boolean).join(" · ")}
                </div>
              )}
            </td>
            <td className="solo-grande">{l.familia}</td>
            <td>{l.ubicacion}</td>
            <td className="solo-grande">{l.lugar}</td>
            <Cantidad fila={l} />
            <td className="derecha solo-grande">{numero(l.minimo)}</td>
            <td className="solo-grande notas">{l.notas}</td>
            {onOperar && (
              <td className="derecha">
                <button className="page-btn" onClick={() => onOperar(l)}>Operar</button>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Totales({ totales, haciaUbicacion }) {
  return (
    <table className="tabla">
      <thead>
        <tr>
          <th>Artículo</th>
          <th className="solo-grande">Familia</th>
          <th className="derecha">Ubicaciones</th>
          <th className="derecha">Total</th>
          <th className="derecha">{haciaUbicacion ? "En camino acá" : "En tránsito"}</th>
        </tr>
      </thead>
      <tbody>
        {totales.map((t) => (
          <tr key={t.id}>
            <td>{t.articulo}</td>
            <td className="solo-grande">{t.familia}</td>
            <td className="derecha">{t.ubicaciones.size}</td>
            <Cantidad fila={t} />
            <td className="derecha cantidad">
              {t.transito > 0
                ? <>{numero(t.transito)} <span className="tenue">{t.unidad}</span></>
                : <span className="tenue">—</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function Stock({ rol }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [verFiltros, setVerFiltros] = useState(false);
  const [params, setParams] = useSearchParams();
  // Línea que se está operando.
  const [operando, setOperando] = useState(null);
  const [ingresando, setIngresando] = useState(false);
  const [historial, setHistorial] = useState(null);

  useEffect(() => {
    let vigente = true;
    leerStock()
      .then((d) => vigente && setDatos(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudo cargar el stock</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando stock…</h1></main>;

  const q = params.get("q") ?? "";
  const porTotal = params.get("vista") === "total";
  const f = Object.fromEntries(FILTROS.map((k) => [k, params.get(k) ?? ""]));
  const activos = FILTROS.filter((k) => f[k]).length;

  function cambiar(cambios) {
    const nuevos = new URLSearchParams(params);
    for (const [k, v] of Object.entries(cambios)) {
      if (v) nuevos.set(k, v);
      else nuevos.delete(k);
    }
    setParams(nuevos, { replace: true });
  }

  const palabras = normalizar(q).split(" ").filter(Boolean);
  const filtradas = datos.lineas.filter((l) =>
    palabras.every((p) => l.busqueda.includes(p))
    && (!f.familia || l.familiaId === f.familia)
    && (!f.subtipo || l.subtipoId === f.subtipo)
    && (!f.ubicacion || l.ubicacion_id === f.ubicacion));

  // Con una ubicación elegida, cuenta como tránsito lo que va hacia ella.
  const totales = totalizar(
    filtradas,
    datos.transito.filter((x) => !f.ubicacion || x.destino_id === f.ubicacion),
    (x) => palabras.every((p) => x.busqueda.includes(p))
      && (!f.familia || x.familiaId === f.familia)
      && (!f.subtipo || x.subtipoId === f.subtipo),
  );
  const cuantos = porTotal ? totales.length : filtradas.length;
  const nombre = porTotal ? ["artículo", "artículos"] : ["línea", "líneas"];
  // Solo para mostrar los botones: el permiso lo controla la base.
  const puedeOperar = rol === "operador" || rol === "admin";

  return (
    <main className="pie">
      <div className="barra">
        <input className="buscador" type="search" value={q} onChange={(e) => cambiar({ q: e.target.value })}
          placeholder="Buscar por artículo, alias, lugar o notas" aria-label="Buscar stock" />
        <button className="page-btn ver-filtros" onClick={() => setVerFiltros(!verFiltros)} aria-expanded={verFiltros}>
          Filtros{activos > 0 ? ` (${activos})` : ""}
        </button>
        <div className={`filtros ${verFiltros ? "abiertos" : ""}`}>
          <Filtro todos="Todas las familias" valor={f.familia} opciones={conId(datos.familias)}
            onChange={(v) => cambiar({ familia: v, subtipo: "" })} />
          <Filtro todos="Todos los subtipos" valor={f.subtipo} disabled={!f.familia}
            opciones={conId(datos.subtipos.filter((s) => s.familia_id === f.familia))}
            onChange={(v) => cambiar({ subtipo: v })} />
          <Filtro todos="Todas las ubicaciones" valor={f.ubicacion} opciones={conId(datos.ubicaciones)}
            onChange={(v) => cambiar({ ubicacion: v })} />
        </div>
      </div>

      <div className="resumen">
        <span>{cuantos} {nombre[cuantos === 1 ? 0 : 1]}</span>
        {(q || activos > 0) && (
          <button className="enlace" onClick={() => cambiar({ q: "", familia: "", subtipo: "", ubicacion: "" })}>
            Limpiar filtros
          </button>
        )}
        <BotonExportar nombre={porTotal ? "stock-total" : "stock"}
          columnas={porTotal ? EXPORTAR_TOTAL : EXPORTAR_DETALLE} filas={porTotal ? totales : filtradas} />
        <div className="vistas">
          <button className={`page-btn ${porTotal ? "" : "activa"}`} aria-pressed={!porTotal}
            onClick={() => cambiar({ vista: "" })}>Detalle</button>
          <button className={`page-btn ${porTotal ? "activa" : ""}`} aria-pressed={porTotal}
            onClick={() => cambiar({ vista: "total" })}>Total por artículo</button>
          {puedeOperar && !porTotal && (
            <button className="page-btn activa" onClick={() => setIngresando(true)}>Nuevo ingreso</button>
          )}
        </div>
      </div>

      <div className="tabla-marco">
        {porTotal
          ? <Totales totales={totales} haciaUbicacion={Boolean(f.ubicacion)} />
          : <Detalle lineas={filtradas} onOperar={puedeOperar ? setOperando : null} onHistorial={setHistorial} />}
        {cuantos === 0 && (
          <p className="sin-resultados">
            {!q.trim() && !f.familia && !f.subtipo && !f.ubicacion ? "Todavía no hay stock cargado." : "No hay stock con esos filtros."}
          </p>
        )}
      </div>

      {historial && <HistorialStock linea={historial} onCerrar={() => setHistorial(null)} />}

      {ingresando && (
        <FormIngreso
          lineas={datos.lineas}
          onCerrar={() => setIngresando(false)}
          onHecho={() => { setIngresando(false); setIntento((n) => n + 1); }}
        />
      )}

      {operando && (
        <AccionStock
          linea={operando}
          esAdmin={rol === "admin"}
          onCerrar={() => setOperando(null)}
          onHecho={() => { setOperando(null); setIntento((n) => n + 1); }}
        />
      )}
    </main>
  );
}
