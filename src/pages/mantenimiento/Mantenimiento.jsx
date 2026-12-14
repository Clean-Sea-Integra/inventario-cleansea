import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { leerPendientesMantenimiento } from "../../api/inventario";
import { fecha, normalizar, numero } from "../../lib/formatos";
import BadgeEstado from "../../components/BadgeEstado";
import BotonExportar from "../../components/BotonExportar";
import Filtro from "../../components/Filtro";
import Paginacion from "../../components/Paginacion";
import FormMantenimiento from "./FormMantenimiento";

const POR_PAGINA = 50;
// Los valores son los de la vista de la base (estado_mant).
const VISTAS = [
  { valor: "vencido", texto: "Vencidos" },
  { valor: "proximo", texto: "Próximos 30 días" },
  { valor: "sin_fecha", texto: "Sin fecha" },
];

const TEXTO_VISTA = { vencido: "Vencido", proximo: "Próximo", sin_fecha: "Sin fecha" };

// Se exporta la vista que se está mirando, con la búsqueda y los filtros de ahora.
const COLUMNAS_EXPORTAR = [
  { titulo: "Código", ancho: 14, valor: (e) => e.codigo },
  { titulo: "Artículo", ancho: 40, valor: (e) => e.articulo },
  { titulo: "Ubicación", ancho: 22, valor: (e) => e.ubicacion },
  { titulo: "Lugar", ancho: 20, valor: (e) => e.lugar },
  { titulo: "Estado", ancho: 18, valor: (e) => e.estado },
  { titulo: "En tránsito", ancho: 12, valor: (e) => (e.remito_en_transito_id ? "Sí" : "") },
  { titulo: "Mantenimiento", ancho: 15, valor: (e) => TEXTO_VISTA[e.estado_mant] },
  { titulo: "Último mantenimiento", ancho: 21, tipo: "fecha", valor: (e) => e.fecha_ult_mant },
  { titulo: "Próximo mantenimiento", ancho: 22, tipo: "fecha", valor: (e) => e.fecha_prox_mant },
  // Negativo = ya venció hace esa cantidad de días.
  { titulo: "Días para vencer", ancho: 17, tipo: "numero", valor: (e) => e.dias },
  { titulo: "Frecuencia (días)", ancho: 17, tipo: "numero", valor: (e) => e.frecuenciaDias },
];

const conId = (lista) => lista.map((x) => ({ valor: x.id, texto: x.nombre }));
const dias = (n) => (n === 1 ? "1 día" : `${numero(n)} días`);

function plazo(e) {
  if (e.dias === null) return "";
  if (e.dias < 0) return `Hace ${dias(-e.dias)}`;
  return e.dias === 0 ? "Vence hoy" : `En ${dias(e.dias)}`;
}

function Proximo({ equipo }) {
  if (!equipo.fecha_prox_mant) return <span className="tenue">Sin fecha</span>;
  const dia = fecha(equipo.fecha_prox_mant);
  return (
    <>
      {equipo.dias < 0 ? <span className="badge badge-rojo">{dia}</span> : dia}
      <span className="segunda-linea">{plazo(equipo)}</span>
    </>
  );
}

export default function Mantenimiento({ rol }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [verFiltros, setVerFiltros] = useState(false);
  const [registrando, setRegistrando] = useState(null);
  // Vista, búsqueda, filtros y página quedan en la dirección: se conservan al volver.
  const [params, setParams] = useSearchParams();
  const navegar = useNavigate();

  useEffect(() => {
    let vigente = true;
    leerPendientesMantenimiento()
      .then((d) => vigente && setDatos(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  const vista = VISTAS.some((v) => v.valor === params.get("vista")) ? params.get("vista") : "vencido";
  const q = params.get("q") ?? "";
  const familia = params.get("familia") ?? "";
  const ubicacion = params.get("ubicacion") ?? "";
  // Solo para mostrar el botón: el permiso lo controla la base.
  const opera = rol === "operador" || rol === "admin";

  // La ficha recibe lo necesario para volver acá igual.
  const estadoFicha = { desde: "/mantenimiento", volver: params.toString() ? `?${params}` : "" };
  const abrir = (codigo) => navegar(`/equipos/${codigo}`, { state: estadoFicha });

  function cambiar(cambios) {
    const nuevos = new URLSearchParams(params);
    nuevos.delete("pagina");
    for (const [k, v] of Object.entries(cambios)) {
      if (v) nuevos.set(k, v);
      else nuevos.delete(k);
    }
    setParams(nuevos, { replace: true });
  }

  // Búsqueda y filtros valen para las tres vistas, así las cantidades coinciden.
  const filtrados = useMemo(() => {
    if (!datos) return [];
    const palabras = normalizar(q).split(" ").filter(Boolean);
    return datos.equipos.filter((e) =>
      palabras.every((p) => e.busqueda.includes(p))
      && (!familia || e.familiaId === familia)
      && (!ubicacion || e.ubicacion_id === ubicacion));
  }, [datos, q, familia, ubicacion]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudo cargar el mantenimiento</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando mantenimiento…</h1></main>;

  const deLaVista = filtrados.filter((e) => e.estado_mant === vista);
  const paginas = Math.max(1, Math.ceil(deLaVista.length / POR_PAGINA));
  const pagina = Math.min(Math.max(1, Number(params.get("pagina")) || 1), paginas);
  const visibles = deLaVista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);
  const activos = [familia, ubicacion].filter(Boolean).length;

  function irAPagina(n) {
    const nuevos = new URLSearchParams(params);
    nuevos.set("pagina", n);
    setParams(nuevos);
    window.scrollTo({ top: 0 });
  }

  const hecho = () => { setRegistrando(null); setIntento((n) => n + 1); };

  return (
    <main>
      <div className="barra">
        <input className="buscador" type="search" value={q} onChange={(e) => cambiar({ q: e.target.value })}
          placeholder="Buscar por código, artículo, alias, serie o notas" aria-label="Buscar equipos" />
        <button className="page-btn ver-filtros" onClick={() => setVerFiltros(!verFiltros)} aria-expanded={verFiltros}>
          Filtros{activos > 0 ? ` (${activos})` : ""}
        </button>
        <div className={`filtros ${verFiltros ? "abiertos" : ""}`}>
          <Filtro todos="Todas las familias" valor={familia} opciones={conId(datos.familias)}
            onChange={(v) => cambiar({ familia: v })} />
          <Filtro todos="Todas las ubicaciones" valor={ubicacion} opciones={conId(datos.ubicaciones)}
            onChange={(v) => cambiar({ ubicacion: v })} />
        </div>
      </div>

      <div className="vistas">
        {VISTAS.map((v) => (
          <button key={v.valor} className={`page-btn ${vista === v.valor ? "activa" : ""}`}
            aria-pressed={vista === v.valor} onClick={() => cambiar({ vista: v.valor })}>
            {v.texto} ({numero(filtrados.filter((e) => e.estado_mant === v.valor).length)})
          </button>
        ))}
      </div>

      <div className="resumen">
        <span>{numero(deLaVista.length)} {deLaVista.length === 1 ? "equipo" : "equipos"}</span>
        <div className="resumen-acciones">
          <BotonExportar nombre={`mantenimiento-${vista.replace("_", "-")}`} columnas={COLUMNAS_EXPORTAR} filas={deLaVista} />
          {(q || activos > 0) && (
            <button className="enlace" onClick={() => cambiar({ q: "", familia: "", ubicacion: "" })}>Limpiar filtros</button>
          )}
        </div>
      </div>

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Código</th>
              <th>Artículo</th>
              <th>Ubicación</th>
              <th className="solo-grande">Estado</th>
              <th className="solo-grande">Último</th>
              <th className="solo-grande">Próximo</th>
              {opera && <th aria-label="Acciones" />}
            </tr>
          </thead>
          <tbody>
            {visibles.map((e) => (
              <tr key={e.id} className="fila-link" onClick={() => abrir(e.codigo)}>
                <td className="codigo">
                  <Link to={`/equipos/${e.codigo}`} state={estadoFicha} onClick={(ev) => ev.stopPropagation()}>
                    {e.codigo}
                  </Link>
                </td>
                <td>
                  {e.articulo}
                  {e.dias !== null && <span className="solo-chico">{plazo(e)}</span>}
                  {e.remito_en_transito_id && <span className="solo-chico">En tránsito</span>}
                </td>
                <td>
                  {e.ubicacion}
                  {e.lugar && <span className="segunda-linea solo-grande">{e.lugar}</span>}
                </td>
                <td className="solo-grande">
                  <BadgeEstado estado={e.estado} />
                  {e.remito_en_transito_id && <> <span className="badge badge-azul">En tránsito</span></>}
                </td>
                <td className="solo-grande">{fecha(e.fecha_ult_mant) || <span className="tenue">—</span>}</td>
                <td className="solo-grande"><Proximo equipo={e} /></td>
                {opera && (
                  <td className="derecha">
                    {!e.remito_en_transito_id && (
                      <button className="page-btn" aria-label={`Registrar mantenimiento de ${e.codigo}`}
                        onClick={(ev) => { ev.stopPropagation(); setRegistrando(e); }}>
                        Registrar
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {visibles.length === 0 && (
              <tr><td colSpan="7" className="vacio">No hay equipos en esta vista.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Paginacion pagina={pagina} paginas={paginas} onCambiar={irAPagina} />

      {registrando && (
        <FormMantenimiento equipo={registrando} onCerrar={() => setRegistrando(null)} onHecho={hecho} />
      )}
    </main>
  );
}
