import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { leerEquipos } from "../../api/inventario";
import { fecha, normalizar, numero } from "../../lib/formatos";
import BadgeEstado from "../../components/BadgeEstado";
import Filtro from "../../components/Filtro";
import Paginacion from "../../components/Paginacion";
import BotonExportar from "../../components/BotonExportar";
import FormEquipo from "./FormEquipo";

const POR_PAGINA = 50;
const ESTADOS = ["Disponible", "En uso", "En reparación", "Fuera de servicio"];
// "En tránsito" no es un estado: se calcula por el remito. Como en el Tablero, un equipo en tránsito cuenta solo ahí.
const EN_TRANSITO = "En tránsito";
const CONDICIONES = ["Nuevo", "Usado"];
const FILTROS = ["situacion", "familia", "subtipo", "ubicacion", "estado", "condicion", "vencido"];
// Sin elegir nada se ven los activos.
const SITUACIONES = [
  { valor: "baja", texto: "Dados de baja" },
  { valor: "perdida", texto: "Perdidos" },
];

// Fecha y motivo de un equipo inactivo, en hora local.
const datosBaja = (e) => [
  new Date(e.fecha_baja).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" }),
  e.motivo_baja,
].join(" · ");

function Situacion({ equipo }) {
  if (equipo.remito_en_transito_id) {
    return <><BadgeEstado estado={equipo.estado} /> <span className="badge badge-azul">En tránsito</span></>;
  }
  if (equipo.activo) return <BadgeEstado estado={equipo.estado} />;
  return <span className="badge badge-rojo">{equipo.tipo_baja === "perdida" ? "Perdido" : "Dado de baja"}</span>;
}

const situacionTexto = (e) => {
  if (e.remito_en_transito_id) return "En tránsito";
  if (e.activo) return "Activo";
  return e.tipo_baja === "perdida" ? "Perdido" : "Dado de baja";
};

// Columnas de la exportación. Las fechas de mantenimiento van con el código para poder
// volver a subir el archivo y completar las que faltan.
const COLUMNAS_EXPORTAR = [
  { titulo: "Código", ancho: 14, valor: (e) => e.codigo },
  { titulo: "Código anterior", ancho: 16, valor: (e) => e.codigo_anterior },
  { titulo: "Artículo", ancho: 40, valor: (e) => e.articulo },
  { titulo: "Familia", ancho: 22, valor: (e) => e.familia },
  { titulo: "Subtipo", ancho: 22, valor: (e) => e.subtipo },
  { titulo: "Ubicación", ancho: 22, valor: (e) => e.ubicacion },
  { titulo: "Lugar", ancho: 20, valor: (e) => e.lugar },
  { titulo: "Estado", ancho: 18, valor: (e) => e.estado },
  { titulo: "Situación", ancho: 14, valor: situacionTexto },
  { titulo: "Condición", ancho: 11, valor: (e) => e.condicion },
  { titulo: "Nº serie", ancho: 18, valor: (e) => e.numero_serie },
  { titulo: "Metros", ancho: 9, tipo: "numero", valor: (e) => e.metros },
  { titulo: "Último mantenimiento", ancho: 21, tipo: "fecha", valor: (e) => e.fecha_ult_mant },
  { titulo: "Próximo mantenimiento", ancho: 22, tipo: "fecha", valor: (e) => e.fecha_prox_mant },
  { titulo: "Fecha de baja", ancho: 14, valor: (e) => (e.activo ? "" : datosBaja(e).split(" · ")[0]) },
  { titulo: "Motivo de baja", ancho: 30, valor: (e) => (e.activo ? "" : e.motivo_baja) },
  { titulo: "Notas", ancho: 40, valor: (e) => e.notas },
];

const simples = (lista) => lista.map((x) => ({ valor: x, texto: x }));
const conId = (lista) => lista.map((x) => ({ valor: x.id, texto: x.nombre }));

function Mantenimiento({ equipo }) {
  if (equipo.vencido) return <span className="badge badge-rojo">Vencido {fecha(equipo.fecha_prox_mant)}</span>;
  if (equipo.fecha_prox_mant) return fecha(equipo.fecha_prox_mant);
  return <span className="tenue">{equipo.llevaMantenimiento ? "Sin dato" : "—"}</span>;
}

export default function Equipos({ rol }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [verFiltros, setVerFiltros] = useState(false);
  const [creando, setCreando] = useState(false);
  // Búsqueda, filtros y página quedan en la dirección: se conservan al volver.
  const [params, setParams] = useSearchParams();
  const navegar = useNavigate();

  useEffect(() => {
    let vigente = true;
    leerEquipos()
      .then((d) => vigente && setDatos(d))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  const q = params.get("q") ?? "";
  const f = Object.fromEntries(FILTROS.map((k) => [k, params.get(k) ?? ""]));

  // La ficha recibe los filtros actuales para poder volver igual.
  const volver = params.toString() ? `?${params}` : "";
  const abrir = (codigo) => navegar(`/equipos/${codigo}`, { state: { volver } });

  function cambiar(cambios) {
    const nuevos = new URLSearchParams(params);
    nuevos.delete("pagina");
    for (const [k, v] of Object.entries(cambios)) {
      if (v) nuevos.set(k, v);
      else nuevos.delete(k);
    }
    setParams(nuevos, { replace: true });
  }

  const filtrados = useMemo(() => {
    if (!datos) return [];
    const palabras = normalizar(q).split(" ").filter(Boolean);
    return datos.equipos.filter((e) =>
      palabras.every((p) => e.busqueda.includes(p))
      && (params.get("situacion") ? e.tipo_baja === params.get("situacion") : e.activo)
      && (!params.get("familia") || e.familiaId === params.get("familia"))
      && (!params.get("subtipo") || e.subtipoId === params.get("subtipo"))
      && (!params.get("ubicacion") || e.ubicacion_id === params.get("ubicacion"))
      && (!params.get("estado")
        || (params.get("estado") === EN_TRANSITO
          ? Boolean(e.remito_en_transito_id)
          : e.estado === params.get("estado") && !e.remito_en_transito_id))
      && (!params.get("condicion") || e.condicion === params.get("condicion"))
      && (!params.get("vencido") || e.vencido));
  }, [datos, q, params]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudieron cargar los equipos</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando equipos…</h1></main>;

  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const pagina = Math.min(Math.max(1, Number(params.get("pagina")) || 1), paginas);
  const visibles = filtrados.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);
  const activos = FILTROS.filter((k) => f[k]).length;

  function irAPagina(n) {
    const nuevos = new URLSearchParams(params);
    nuevos.set("pagina", n);
    setParams(nuevos);
    window.scrollTo({ top: 0 });
  }

  return (
    <main>
      <div className="barra">
        <input className="buscador" type="search" value={q} onChange={(e) => cambiar({ q: e.target.value })}
          placeholder="Buscar por código, artículo, alias, serie o notas" aria-label="Buscar equipos" />
        <button className="page-btn ver-filtros" onClick={() => setVerFiltros(!verFiltros)} aria-expanded={verFiltros}>
          Filtros{activos > 0 ? ` (${activos})` : ""}
        </button>
        <div className={`filtros ${verFiltros ? "abiertos" : ""}`}>
          <Filtro todos="Activos" valor={f.situacion} opciones={SITUACIONES}
            onChange={(v) => cambiar({ situacion: v, vencido: "" })} />
          <Filtro todos="Todas las familias" valor={f.familia} opciones={conId(datos.familias)}
            onChange={(v) => cambiar({ familia: v, subtipo: "" })} />
          <Filtro todos="Todos los subtipos" valor={f.subtipo} disabled={!f.familia}
            opciones={conId(datos.subtipos.filter((s) => s.familia_id === f.familia))}
            onChange={(v) => cambiar({ subtipo: v })} />
          <Filtro todos="Todas las ubicaciones" valor={f.ubicacion} opciones={conId(datos.ubicaciones)}
            onChange={(v) => cambiar({ ubicacion: v })} />
          <Filtro todos="Todos los estados" valor={f.estado} opciones={simples([...ESTADOS, EN_TRANSITO])}
            onChange={(v) => cambiar({ estado: v })} />
          <Filtro todos="Nuevo y usado" valor={f.condicion} opciones={simples(CONDICIONES)}
            onChange={(v) => cambiar({ condicion: v })} />
          <label className="check">
            <input type="checkbox" checked={Boolean(f.vencido)} disabled={Boolean(f.situacion)}
              onChange={(e) => cambiar({ vencido: e.target.checked ? "1" : "" })} />
            Mantenimiento vencido
          </label>
        </div>
      </div>

      <div className="resumen">
        <span>{numero(filtrados.length)} {filtrados.length === 1 ? "equipo" : "equipos"}</span>
        <div className="resumen-acciones">
          <BotonExportar nombre="equipos" columnas={COLUMNAS_EXPORTAR} filas={filtrados} />
          {(q || activos > 0) && (
            <button className="enlace" onClick={() => setParams({}, { replace: true })}>Limpiar filtros</button>
          )}
          {(rol === "operador" || rol === "admin") && (
            <button className="page-btn activa" onClick={() => setCreando(true)}>Nuevo equipo</button>
          )}
        </div>
      </div>

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Código</th>
              <th>Artículo</th>
              <th className="solo-grande">Familia</th>
              <th>Ubicación</th>
              <th className="solo-grande">Lugar</th>
              <th>Estado</th>
              <th className="solo-grande">Condición</th>
              <th className="solo-grande">Nº serie</th>
              <th className="solo-grande derecha">Metros</th>
              <th className="solo-grande">{f.situacion ? "Fecha y motivo" : "Mantenimiento"}</th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((e) => (
              <tr key={e.id} className="fila-link" onClick={() => abrir(e.codigo)}>
                <td className="codigo">
                  <Link to={`/equipos/${e.codigo}`} state={{ volver }} onClick={(ev) => ev.stopPropagation()}>
                    {e.codigo}
                  </Link>
                </td>
                <td>
                  {e.articulo}
                  {!e.activo && <span className="solo-chico">{datosBaja(e)}</span>}
                </td>
                <td className="solo-grande">{e.familia}</td>
                <td>{e.ubicacion}</td>
                <td className="solo-grande">{e.lugar}</td>
                <td><Situacion equipo={e} /></td>
                <td className="solo-grande">{e.condicion}</td>
                <td className="solo-grande">{e.numero_serie}</td>
                <td className="solo-grande derecha">{numero(e.metros)}</td>
                <td className={e.activo ? "solo-grande" : "solo-grande notas"}>
                  {e.activo ? <Mantenimiento equipo={e} /> : datosBaja(e)}
                </td>
              </tr>
            ))}
            {visibles.length === 0 && (
              <tr><td colSpan="10" className="vacio">
                {activos === 0 && !q.trim() ? "Todavía no hay equipos cargados." : "No hay equipos con esos filtros."}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Paginacion pagina={pagina} paginas={paginas} onCambiar={irAPagina} />

      {creando && (
        <FormEquipo
          onCerrar={() => setCreando(false)}
          onHecho={(nuevo) => abrir(nuevo.codigo)}
          onFallo={() => { setCreando(false); setIntento((n) => n + 1); }}
        />
      )}
    </main>
  );
}
