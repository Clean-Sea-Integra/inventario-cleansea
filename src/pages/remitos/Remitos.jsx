import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { leerRemitos } from "../../api/remitos";
import { fechaHora, normalizar, numero } from "../../lib/formatos";
import BadgeRemito from "../../components/BadgeRemito";
import BotonExportar from "../../components/BotonExportar";
import Filtro from "../../components/Filtro";
import Paginacion from "../../components/Paginacion";

const POR_PAGINA = 50;
const ESTADOS = ["Emitido", "Recibido", "Recibido con diferencias", "Rechazado", "Anulado"];
const FILTROS = ["estado", "origen", "destino"];
const conId = (lista) => lista.map((x) => ({ valor: x.id, texto: x.nombre }));

const contenido = (r) => [
  r.equipos > 0 && `${r.equipos} ${r.equipos === 1 ? "equipo" : "equipos"}`,
  r.lineas > 0 && `${r.lineas} de stock`,
].filter(Boolean).join(" · ");

// "Cerrado por" es quien recibió, rechazó o anuló; vacío si sigue pendiente.
const COLUMNAS_EXPORTAR = [
  { titulo: "Número", ancho: 14, valor: (r) => r.numero },
  { titulo: "Origen", ancho: 22, valor: (r) => r.origen },
  { titulo: "Destino", ancho: 22, valor: (r) => r.destino },
  { titulo: "Estado", ancho: 24, valor: (r) => r.estado },
  { titulo: "Emitido", ancho: 17, valor: (r) => fechaHora(r.created_at) },
  { titulo: "Emitido por", ancho: 22, valor: (r) => r.emisor },
  { titulo: "Equipos", ancho: 9, tipo: "numero", valor: (r) => r.equipos },
  { titulo: "Líneas de stock", ancho: 15, tipo: "numero", valor: (r) => r.lineas },
  { titulo: "Ítems", ancho: 8, tipo: "numero", valor: (r) => r.items },
  { titulo: "Transportista", ancho: 22, valor: (r) => r.transportista },
  { titulo: "Cerrado por", ancho: 22, valor: (r) => r.cerradoPor },
  { titulo: "Fecha de cierre", ancho: 17, valor: (r) => fechaHora(r.fecha_cierre) },
  { titulo: "Motivo", ancho: 40, valor: (r) => r.motivo },
];

export default function Remitos({ rol }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [verFiltros, setVerFiltros] = useState(false);
  // Búsqueda, filtros y página quedan en la dirección: se conservan al volver.
  const [params, setParams] = useSearchParams();
  const navegar = useNavigate();

  useEffect(() => {
    let vigente = true;
    leerRemitos()
      .then((d) => vigente && setDatos(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudieron cargar los remitos</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando remitos…</h1></main>;

  const q = params.get("q") ?? "";
  const f = Object.fromEntries(FILTROS.map((k) => [k, params.get(k) ?? ""]));
  const activos = FILTROS.filter((k) => f[k]).length;

  const buscado = normalizar(q);
  const filtrados = datos.remitos.filter((r) =>
    normalizar(r.numero).includes(buscado)
    && (!f.estado || r.estado === f.estado)
    && (!f.origen || r.origen_id === f.origen)
    && (!f.destino || r.destino_id === f.destino));

  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const pagina = Math.min(Math.max(1, Number(params.get("pagina")) || 1), paginas);
  const visibles = filtrados.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);
  const pendientes = filtrados.filter((r) => r.estado === "Emitido").length;

  // El detalle recibe los filtros actuales para poder volver igual.
  const volver = params.toString() ? `?${params}` : "";
  const abrir = (n) => navegar(`/remitos/${n}`, { state: { volver } });

  function cambiar(cambios) {
    const nuevos = new URLSearchParams(params);
    nuevos.delete("pagina");
    for (const [k, v] of Object.entries(cambios)) {
      if (v) nuevos.set(k, v);
      else nuevos.delete(k);
    }
    setParams(nuevos, { replace: true });
  }

  function irAPagina(n) {
    const nuevos = new URLSearchParams(params);
    nuevos.set("pagina", n);
    setParams(nuevos);
    window.scrollTo({ top: 0 });
  }

  return (
    <main className="pie">
      <div className="barra">
        <input className="buscador" type="search" value={q} onChange={(e) => cambiar({ q: e.target.value })}
          placeholder="Buscar número de remito" aria-label="Buscar remitos" />
        <button className="page-btn ver-filtros" onClick={() => setVerFiltros(!verFiltros)} aria-expanded={verFiltros}>
          Filtros{activos > 0 ? ` (${activos})` : ""}
        </button>
        <div className={`filtros ${verFiltros ? "abiertos" : ""}`}>
          <Filtro todos="Todos los estados" valor={f.estado} opciones={ESTADOS.map((x) => ({ valor: x, texto: x }))}
            onChange={(v) => cambiar({ estado: v })} />
          <Filtro todos="Cualquier origen" valor={f.origen} opciones={conId(datos.ubicaciones)}
            onChange={(v) => cambiar({ origen: v })} />
          <Filtro todos="Cualquier destino" valor={f.destino} opciones={conId(datos.ubicaciones)}
            onChange={(v) => cambiar({ destino: v })} />
        </div>
      </div>

      <div className="resumen">
        <span>
          {numero(filtrados.length)} {filtrados.length === 1 ? "remito" : "remitos"}
          {pendientes > 0 && ` · ${numero(pendientes)} sin confirmar`}
        </span>
        <div className="resumen-acciones">
          <BotonExportar nombre="remitos" columnas={COLUMNAS_EXPORTAR} filas={filtrados} />
          {(q || activos > 0) && (
            <button className="enlace" onClick={() => setParams({}, { replace: true })}>Limpiar filtros</button>
          )}
          {(rol === "operador" || rol === "admin") && (
            <button className="page-btn activa" onClick={() => navegar("/remitos/nuevo")}>Nuevo remito</button>
          )}
        </div>
      </div>

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Número</th>
              <th>Origen → destino</th>
              <th>Estado</th>
              <th className="solo-grande">Emitido</th>
              <th className="solo-grande">Contenido</th>
              <th className="solo-grande">Ítems</th>
              <th className="solo-grande">Transportista</th>
              <th className="solo-grande">Cerrado por</th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((r) => (
              <tr key={r.id} className="fila-link" onClick={() => abrir(r.numero)}>
                <td className="codigo">
                  <Link to={`/remitos/${r.numero}`} state={{ volver }} onClick={(ev) => ev.stopPropagation()}>
                    {r.numero}
                  </Link>
                </td>
                <td>
                  {r.origen} → {r.destino}
                  <span className="solo-chico">{fechaHora(r.created_at)} · {contenido(r)}</span>
                </td>
                <td><BadgeRemito remito={r} /></td>
                <td className="solo-grande">{fechaHora(r.created_at)}</td>
                <td className="solo-grande">{contenido(r)}</td>
                <td className="solo-grande">{numero(r.items)}</td>
                <td className="solo-grande">{r.transportista}</td>
                <td className="solo-grande">{r.cerradoPor || <span className="tenue">—</span>}</td>
              </tr>
            ))}
            {visibles.length === 0 && (
              <tr>
                <td colSpan="8" className="vacio">
                  {datos.remitos.length === 0 ? "Todavía no hay remitos." : "No hay remitos con esos filtros."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {paginas > 1 && <Paginacion pagina={pagina} paginas={paginas} onCambiar={irAPagina} />}
    </main>
  );
}
