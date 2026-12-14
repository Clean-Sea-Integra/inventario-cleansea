import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  LIMITE_EXPORTAR, POR_PAGINA_HISTORIAL, leerMovimientos, leerMovimientosParaExportar, leerOpcionesHistorial,
} from "../../api/admin";
import { fechaHora, numero } from "../../lib/formatos";
import BotonExportar from "../../components/BotonExportar";
import Filtro from "../../components/Filtro";
import Paginacion from "../../components/Paginacion";

const TIPOS = {
  ALTA: "Alta",
  EDICION: "Edición",
  CAMBIO_ESTADO: "Cambio de estado",
  BAJA: "Baja",
  PERDIDA: "Pérdida",
  REVIVIR: "Revivido",
  MANTENIMIENTO: "Mantenimiento",
  TRASLADO_SALIDA: "Traslado: salida",
  TRASLADO_ENTRADA: "Traslado: entrada",
  INGRESO: "Ingreso",
  CONSUMO: "Consumo",
  AJUSTE: "Ajuste",
};
const CLAVES = ["desde", "hasta", "tipo", "ubicacion", "usuario", "q"];

// "fecha_ult_mant" → "fecha ult mant": nombre del campo sin el _id ni los guiones bajos.
const campo = (clave) => clave.replace(/_id$/, "").replace(/_/g, " ");

const valorCambio = (v) => (v === null || v === undefined || v === "" ? "—" : String(v));

// Qué cambió, con los valores cuando se entienden. Las claves que terminan en _id guardan identificadores
// internos: de esas solo se dice el nombre del campo. Lo que no es un antes y después (el lugar de una
// línea de stock) no es un cambio y no se lista.
function detalleDeCambios(cambios) {
  const partes = Object.entries(cambios)
    .filter(([, v]) => v && typeof v === "object" && ("antes" in v || "despues" in v))
    .map(([k, v]) => (k.endsWith("_id") ? campo(k) : `${campo(k)} (${valorCambio(v.antes)} → ${valorCambio(v.despues)})`));
  return partes.length ? `Cambió: ${partes.join(", ")}` : "";
}

// Una fila del movimiento con los nombres ya resueltos (para la tabla y para exportar).
function armar(m, ubicaciones, personas) {
  const ubi = (id) => ubicaciones.get(id) ?? "";
  const dondeTexto = m.origen_id || m.destino_id
    ? `${ubi(m.origen_id) || "—"} → ${ubi(m.destino_id) || "—"}`
    : ubi(m.ubicacion_id);
  const detalle = [
    m.estado_anterior || m.estado_nuevo ? `${m.estado_anterior ?? "—"} → ${m.estado_nuevo ?? "—"}` : "",
    m.cambios ? detalleDeCambios(m.cambios) : "",
    m.motivo ? `Motivo: ${m.motivo}` : "",
  ].filter(Boolean).join(" · ");
  return {
    ...m,
    tipoTexto: TIPOS[m.tipo] ?? m.tipo,
    dondeTexto,
    detalle,
    quien: m.creado_por ? personas.get(m.creado_por) ?? "Usuario sin perfil" : "Sin usuario",
  };
}

const COLUMNAS_EXCEL = [
  { titulo: "Fecha y hora", ancho: 18, valor: (f) => fechaHora(f.created_at) },
  { titulo: "Tipo", ancho: 18, valor: (f) => f.tipoTexto },
  { titulo: "Código de equipo", ancho: 16, valor: (f) => f.equipo_codigo },
  { titulo: "Artículo", ancho: 40, valor: (f) => f.articulo_nombre },
  { titulo: "Cantidad", ancho: 10, tipo: "numero", valor: (f) => f.cantidad },
  { titulo: "Unidad", ancho: 8, valor: (f) => (f.cantidad === null ? "" : f.unidad_medida) },
  { titulo: "Ubicación", ancho: 30, valor: (f) => f.dondeTexto },
  { titulo: "Estado anterior", ancho: 16, valor: (f) => f.estado_anterior },
  { titulo: "Estado nuevo", ancho: 16, valor: (f) => f.estado_nuevo },
  { titulo: "Motivo", ancho: 30, valor: (f) => f.motivo },
  { titulo: "Observaciones", ancho: 30, valor: (f) => f.observaciones },
  { titulo: "Remito", ancho: 14, valor: (f) => f.remito_numero },
  { titulo: "Usuario", ancho: 22, valor: (f) => f.quien },
];

export default function Historial() {
  const [params, setParams] = useSearchParams();
  const [opciones, setOpciones] = useState(null);
  const [pagina, setPagina] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);

  const f = Object.fromEntries(CLAVES.map((k) => [k, params.get(k) ?? ""]));
  const numeroPagina = Math.max(1, Number(params.get("pagina")) || 1);
  // La búsqueda de texto se aplica al dejar de escribir; las demás, al instante.
  const [texto, setTexto] = useState(f.q);
  // Si la búsqueda cambia desde afuera (por ejemplo, al tocar "Historial" en el menú), el cuadro la sigue.
  const [qPrevia, setQPrevia] = useState(f.q);
  if (f.q !== qPrevia) {
    setQPrevia(f.q);
    if (texto.trim() !== f.q) setTexto(f.q);
  }

  function cambiar(cambios) {
    // Se parte de lo que hay en la dirección en este momento, no de lo que había al dibujar: si no, escribir en el
    // buscador y elegir un filtro enseguida hace que el buscador pise el filtro. (La forma con función de
    // setParams no sirve: también usa lo del último dibujo.)
    {
      const nuevos = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(cambios)) {
        if (v) nuevos.set(k, v);
        else nuevos.delete(k);
      }
      if (!("pagina" in cambios)) nuevos.delete("pagina");
      setParams(nuevos, { replace: true });
    }
  }

  useEffect(() => {
    const t = setTimeout(() => { if (texto.trim() !== f.q) cambiar({ q: texto.trim() }); }, 400);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texto]);

  useEffect(() => {
    let vigente = true;
    leerOpcionesHistorial()
      .then((o) => vigente && setOpciones(o))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  const clave = JSON.stringify([f, numeroPagina]);
  useEffect(() => {
    let vigente = true;
    leerMovimientos(JSON.parse(clave)[0], numeroPagina)
      .then((p) => vigente && setPagina(p))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave, intento]);

  const nombres = useMemo(() => opciones && ({
    ubicaciones: new Map(opciones.ubicaciones.map((u) => [u.id, u.nombre])),
    personas: new Map(opciones.personas.map((p) => [p.id, p.nombre])),
  }), [opciones]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudo cargar el historial</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!opciones || !pagina) return <main className="aviso"><h1>Cargando historial…</h1></main>;

  const filas = pagina.filas.map((m) => armar(m, nombres.ubicaciones, nombres.personas));
  const paginas = Math.max(1, Math.ceil(pagina.total / POR_PAGINA_HISTORIAL));
  const activos = CLAVES.filter((k) => f[k]).length;

  async function paraExportar() {
    const todas = await leerMovimientosParaExportar(f);
    return todas.map((m) => armar(m, nombres.ubicaciones, nombres.personas));
  }

  return (
    <main className="ficha ancha">
      <section className="ficha-seccion">
        <h2>Historial</h2>
        <p>
          Todos los movimientos de equipos y stock, del más nuevo al más viejo. Es de solo lectura: lo que se hace en la app queda
          registrado acá y no se puede cambiar.
        </p>
      </section>

      <div className="barra">
        <input className="buscador" type="search" value={texto} onChange={(ev) => setTexto(ev.target.value)}
          placeholder="Buscar por código de equipo o artículo" aria-label="Buscar en el historial" />
        <label className="filtro-fecha">
          Desde
          <input type="date" className="filtro" value={f.desde} max={f.hasta || undefined}
            onChange={(ev) => cambiar({ desde: ev.target.value })} />
        </label>
        <label className="filtro-fecha">
          Hasta
          <input type="date" className="filtro" value={f.hasta} min={f.desde || undefined}
            onChange={(ev) => cambiar({ hasta: ev.target.value })} />
        </label>
        <Filtro todos="Todos los tipos" valor={f.tipo} onChange={(v) => cambiar({ tipo: v })}
          opciones={Object.entries(TIPOS).map(([valor, texto]) => ({ valor, texto }))} />
        <Filtro todos="Todas las ubicaciones" valor={f.ubicacion} onChange={(v) => cambiar({ ubicacion: v })}
          opciones={opciones.ubicaciones.map((u) => ({ valor: u.id, texto: u.nombre }))} />
        <Filtro todos="Todos los usuarios" valor={f.usuario} onChange={(v) => cambiar({ usuario: v })}
          opciones={opciones.personas.map((p) => ({ valor: p.id, texto: p.nombre }))} />
      </div>

      <div className="resumen">
        <span>{numero(pagina.total)} {pagina.total === 1 ? "movimiento" : "movimientos"}</span>
        {activos > 0 && (
          <button className="enlace" onClick={() => { setTexto(""); setParams({}, { replace: true }); }}>Limpiar filtros</button>
        )}
        <BotonExportar nombre="historial" columnas={COLUMNAS_EXCEL} cargarFilas={paraExportar} total={pagina.total} />
      </div>
      {pagina.total > LIMITE_EXPORTAR && (
        <p className="tenue aviso-export">
          Se exportan como máximo {numero(LIMITE_EXPORTAR)} movimientos (los más nuevos): acotá las fechas para bajar el resto.
        </p>
      )}

      <div className="tabla-marco">
        <table className="tabla">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Tipo</th>
              <th>Equipo o artículo</th>
              <th className="solo-grande">Ubicación</th>
              <th className="derecha">Cantidad</th>
              <th className="solo-grande">Detalle</th>
              <th className="solo-grande">Usuario</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((m) => (
              <tr key={m.id}>
                <td>{fechaHora(m.created_at)}</td>
                <td>{m.tipoTexto}</td>
                <td>
                  {m.equipo_codigo
                    ? <Link className="codigo" to={`/equipos/${m.equipo_codigo}`}>{m.equipo_codigo}</Link>
                    : null}
                  <div className="tenue">{m.articulo_nombre}</div>
                  <div className="solo-chico">
                    {[m.dondeTexto, m.quien].filter(Boolean).join(" · ")}
                    {m.detalle && <div>{m.detalle}</div>}
                    {m.remito_numero && <div>Remito {m.remito_numero}</div>}
                  </div>
                </td>
                <td className="solo-grande">{m.dondeTexto || <span className="tenue">—</span>}</td>
                <td className="derecha">
                  {m.cantidad === null
                    ? <span className="tenue">—</span>
                    : <>{numero(m.cantidad)} <span className="tenue">{m.unidad_medida}</span></>}
                </td>
                <td className="solo-grande">
                  {m.detalle}
                  {m.remito_numero && (
                    <> <Link to={`/remitos/${m.remito_numero}`}>Remito {m.remito_numero}</Link></>
                  )}
                  {!m.detalle && !m.remito_numero && <span className="tenue">—</span>}
                </td>
                <td className="solo-grande">{m.quien}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {filas.length === 0 && <p className="sin-resultados">No hay movimientos con esos filtros.</p>}
      </div>

      {paginas > 1 && (
        <Paginacion pagina={Math.min(numeroPagina, paginas)} paginas={paginas}
          onCambiar={(n) => cambiar({ pagina: n === 1 ? "" : String(n) })} />
      )}
    </main>
  );
}
