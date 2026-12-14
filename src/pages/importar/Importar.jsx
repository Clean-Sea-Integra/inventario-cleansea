import { useState } from "react";
import { leerListasPlantillas } from "../../api/inventario";
import { importar } from "../../api/importar";
import { ErrorArchivo, ORDEN_IMPORTACION, PLANTILLAS, descargarPlantilla, leerArchivo } from "../../lib/plantillas";
import { fechaHora, numero } from "../../lib/formatos";
import Dialogo from "../../components/Dialogo";
import Filtro from "../../components/Filtro";
import Paginacion from "../../components/Paginacion";

const POR_PAGINA = 50;

// Lo que significa cada resultado de la base. En fechas, "nuevo" es "se completan las fechas".
const RESULTADOS = {
  nuevo: { texto: "Nuevo", color: "verde" },
  existente: { texto: "Ya existe (se saltea)", color: "azul" },
  aviso: { texto: "Aviso (se saltea)", color: "amarillo" },
  error: { texto: "Error", color: "rojo" },
};
const ETIQUETAS_FECHAS = { nuevo: "Se completan las fechas", existente: "Sin cambios (se saltea)" };
const etiqueta = (tipo, resultado) =>
  (tipo === "fechas" ? ETIQUETAS_FECHAS[resultado] : null) ?? RESULTADOS[resultado]?.texto ?? resultado;

const plural = (n, uno, varios) => `${numero(n)} ${n === 1 ? uno : varios}`;

function mensajeDeError(e) {
  if (e instanceof ErrorArchivo) return e.message;
  if (e?.code === "42501") return "Solo un admin puede importar.";
  // Los errores que lanza la base ya vienen en castellano; los de conexión, no.
  if (e?.code === "P0001" && e.message) return e.message;
  if (e?.code === "57014" || /timeout|timed out/i.test(e?.message ?? "")) {
    return "La base tardó demasiado en responder. Probá con menos filas o intentá de nuevo en unos minutos.";
  }
  return "No se pudo completar la operación. Verificá tu conexión e intentá de nuevo.";
}

export default function Importar() {
  // Descarga de plantillas
  const [bajando, setBajando] = useState(null);
  const [falloPlantilla, setFalloPlantilla] = useState(false);

  // Importación: elegir → leyendo → simulando → listo → cargando → cargado
  const [tipo, setTipo] = useState("");
  const [paso, setPaso] = useState("elegir");
  const [nombreArchivo, setNombreArchivo] = useState("");
  const [lectura, setLectura] = useState(null);
  const [resumen, setResumen] = useState(null);
  const [error, setError] = useState("");
  const [ver, setVer] = useState("");
  const [pagina, setPagina] = useState(1);
  const [confirmando, setConfirmando] = useState(false);
  const [repetir, setRepetir] = useState(false);
  const [clave, setClave] = useState(0);
  const [fallaReporte, setFallaReporte] = useState(false);

  const ocupado = ["leyendo", "simulando", "cargando"].includes(paso);

  async function bajarPlantilla(t) {
    setBajando(t);
    setFalloPlantilla(false);
    try {
      await descargarPlantilla(t, await leerListasPlantillas());
    } catch {
      setFalloPlantilla(true);
    } finally {
      setBajando(null);
    }
  }

  function reiniciar(nuevoTipo = tipo) {
    setTipo(nuevoTipo);
    setPaso("elegir");
    setNombreArchivo("");
    setLectura(null);
    setResumen(null);
    setError("");
    setVer("");
    setPagina(1);
    setConfirmando(false);
    setRepetir(false);
    setFallaReporte(false);
    setClave((n) => n + 1);
  }

  async function elegirArchivo(evento) {
    const archivo = evento.target.files[0];
    if (!archivo) return;
    // Se vacía el campo: así se puede volver a elegir el mismo archivo después de corregirlo.
    evento.target.value = "";
    setNombreArchivo(archivo.name);
    setError("");
    setResumen(null);
    setVer("");
    setPagina(1);
    setPaso("leyendo");
    try {
      const leido = await leerArchivo(archivo, tipo);
      setLectura(leido);
      setPaso("simulando");
      setResumen(await importar(tipo, leido.filas, archivo.name));
      setPaso("listo");
    } catch (e) {
      setError(mensajeDeError(e));
      setLectura(null);
      setPaso("elegir");
    }
  }

  async function cargar() {
    setError("");
    setPaso("cargando");
    try {
      const r = await importar(tipo, lectura.filas, nombreArchivo, { cargar: true, repetir });
      setConfirmando(false);
      setResumen(r);
      if (r.cargado) {
        setPaso("cargado");
      } else {
        setError("No se cargó nada. Revisá el resultado.");
        setPaso("listo");
      }
    } catch (e) {
      setConfirmando(false);
      setError(mensajeDeError(e));
      setPaso("listo");
    }
  }

  async function bajarReporte() {
    setFallaReporte(false);
    try {
      const { descargarTabla } = await import("../../lib/exportar");
      const conCodigo = resumen.filas.some((f) => f.codigo_asignado || f.codigo);
      await descargarTabla({
        nombre: `reporte-${tipo}-${resumen.cargado ? "carga" : "simulacion"}`,
        formato: "xlsx",
        filas: resumen.filas,
        columnas: [
          { titulo: "Fila", ancho: 8, tipo: "numero", valor: (f) => f.fila },
          { titulo: "Resultado", ancho: 26, valor: (f) => etiqueta(tipo, f.resultado) },
          { titulo: "Mensaje", ancho: 90, valor: (f) => f.mensaje },
          ...(conCodigo ? [{ titulo: "Código", ancho: 16, valor: (f) => f.codigo_asignado ?? f.codigo }] : []),
        ],
      });
    } catch {
      setFallaReporte(true);
    }
  }

  const filas = resumen?.filas ?? [];
  const visibles = ver ? filas.filter((f) => f.resultado === ver) : filas;
  const paginas = Math.max(1, Math.ceil(visibles.length / POR_PAGINA));
  const paginaActual = Math.min(pagina, paginas);
  const enPagina = visibles.slice((paginaActual - 1) * POR_PAGINA, paginaActual * POR_PAGINA);
  const conCodigo = filas.some((f) => f.codigo_asignado || f.codigo);
  const cuenta = (r) => filas.filter((f) => f.resultado === r).length;
  const puedeCargar = paso === "listo" && resumen && resumen.errores === 0 && resumen.nuevos > 0;
  const nombreTipo = tipo ? PLANTILLAS[tipo].nombre : "";

  return (
    <main className="ficha ancha">
      <section className="ficha-seccion">
        <h2>Importar desde Excel</h2>
        <p>
          La importación solo agrega: nunca modifica ni borra lo que ya está cargado. Descargá la plantilla,
          completala y después subila: primero se simula y se muestra qué pasaría, y recién ahí se carga.
          Si una sola fila tiene error, no se carga ninguna.
        </p>
      </section>

      <section className="ficha-seccion">
        <h2>Orden recomendado</h2>
        <p>Cada paso usa lo que cargó el anterior; si empezás por el final, la simulación va a marcar error.</p>
        <ol className="orden-importacion">
          {ORDEN_IMPORTACION.map((o) => (
            <li key={o.tipo}><strong>{PLANTILLAS[o.tipo].nombre}</strong> <span className="tenue">· {o.detalle}</span></li>
          ))}
        </ol>
      </section>

      <section className="ficha-seccion">
        <h2>Plantillas</h2>
        <p>
          Cada plantilla trae la hoja Listas con los valores válidos de hoy (artículos, ubicaciones, lugares…).
          Para las fechas de mantenimiento no hay plantilla: usá la exportación de la pantalla Equipos (botón Excel),
          completá las fechas y subila tal cual.
        </p>
        {falloPlantilla && <p className="error-chico" role="alert">No se pudo armar la plantilla. Intentá de nuevo.</p>}
        <ul className="plantillas">
          {Object.entries(PLANTILLAS).filter(([, p]) => !p.sinPlantilla).map(([t, p]) => (
            <li key={t}>
              <div>
                <strong>{p.nombre}</strong>
                <span className="tenue">{p.descripcion}</span>
              </div>
              <button className="page-btn" disabled={bajando !== null} onClick={() => bajarPlantilla(t)}>
                {bajando === t ? "Generando…" : "Descargar plantilla"}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="ficha-seccion">
        <h2>Subir un archivo</h2>
        <div className="importar-form">
          <label>
            Qué vas a importar
            <select className="filtro" value={tipo} disabled={ocupado} onChange={(e) => reiniciar(e.target.value)}>
              <option value="">Elegir…</option>
              {ORDEN_IMPORTACION.map((o, i) => (
                <option key={o.tipo} value={o.tipo}>{i + 1}. {PLANTILLAS[o.tipo].nombre}</option>
              ))}
            </select>
          </label>
          <label>
            Archivo Excel (.xlsx)
            <input key={clave} type="file" accept=".xlsx" disabled={!tipo || ocupado} onChange={elegirArchivo} />
          </label>
        </div>
        {tipo === "fechas" && (
          <p className="tenue">
            Se leen solo las columnas Código, Último mantenimiento y Próximo mantenimiento; las demás se ignoran.
            Si no hay hoja "Datos", se usa la primera. Solo completa fechas vacías.
          </p>
        )}
        {error && <p className="error-chico" role="alert">{error}</p>}
        {paso === "leyendo" && <p className="tenue">Leyendo {nombreArchivo}…</p>}
        {paso === "simulando" && <p className="tenue">Simulando la carga de {plural(lectura.filas.length, "fila", "filas")}…</p>}
      </section>

      {resumen && (
        <section className="ficha-seccion">
          <h2>{paso === "cargado" ? "Carga hecha" : "Resultado de la simulación"} · {nombreTipo}</h2>
          <p>
            <strong>{nombreArchivo}</strong>: {plural(resumen.total, "fila leída", "filas leídas")} ·{" "}
            {numero(resumen.nuevos)} {tipo === "fechas" ? "con fechas para completar" : "nuevas"} ·{" "}
            {numero(resumen.existentes)} ya existen · {plural(resumen.avisos, "aviso", "avisos")} ·{" "}
            {plural(resumen.errores, "error", "errores")}
          </p>
          {paso === "cargado" && (
            <p className="importar-ok" role="status">
              Se cargó todo: {tipo === "fechas" ? plural(resumen.nuevos, "equipo con fechas completadas", "equipos con fechas completadas") : plural(resumen.nuevos, "fila nueva", "filas nuevas")}.
              {tipo === "equipos" && " Los códigos asignados están en la tabla."}
            </p>
          )}
          {paso !== "cargado" && resumen.errores > 0 && (
            <p className="error-chico">Hay errores: corregí el archivo y volvé a subirlo. No se carga nada hasta que no quede ninguno.</p>
          )}
          {paso !== "cargado" && resumen.errores === 0 && resumen.nuevos === 0 && (
            <p className="tenue">No hay nada nuevo para cargar.</p>
          )}
          {resumen.repetido && paso !== "cargado" && (
            <p className="importar-aviso">
              Estas mismas filas ya se importaron el {fechaHora(resumen.repetido.fecha)} (archivo "{resumen.repetido.archivo}"
              {resumen.repetido.nombre ? `, por ${resumen.repetido.nombre}` : ""}).
              {resumen.nuevos > 0 && " Para cargarlas de nuevo hay que confirmarlo."}
            </p>
          )}
          {lectura?.ignoradas.length > 0 && (
            <p className="tenue">Columnas ignoradas: {lectura.ignoradas.join(", ")}.</p>
          )}
          {tipo === "catalogo" && (
            <div className="importar-nuevos">
              {resumen.familias_nuevas?.length > 0 && (
                <p>Familias nuevas (revisá que no sean errores de tipeo): {resumen.familias_nuevas.map((f) => `${f.nombre} (${f.prefijo}, fila ${f.fila})`).join(" · ")}</p>
              )}
              {resumen.subtipos_nuevos?.length > 0 && (
                <p>Subtipos nuevos: {resumen.subtipos_nuevos.map((s) => `${s.nombre} en ${s.familia} (fila ${s.fila})`).join(" · ")}</p>
              )}
              {resumen.alias_nuevos > 0 && <p>Alias nuevos: {numero(resumen.alias_nuevos)}.</p>}
            </div>
          )}
          {tipo === "ubicaciones" && (
            <p className="tenue">
              Ubicaciones nuevas: {numero(resumen.ubicaciones_nuevas)} · lugares nuevos: {numero(resumen.lugares_nuevos)}.
            </p>
          )}

          <div className="importar-acciones">
            <Filtro todos={`Todas las filas (${numero(filas.length)})`} valor={ver}
              opciones={Object.keys(RESULTADOS).filter((r) => cuenta(r) > 0)
                .map((r) => ({ valor: r, texto: `${etiqueta(tipo, r)} (${numero(cuenta(r))})` }))}
              onChange={(v) => { setVer(v); setPagina(1); }} />
            <button className="page-btn" onClick={bajarReporte}>Bajar reporte (Excel)</button>
            {fallaReporte && <span className="error-chico" role="alert">No se pudo armar el reporte.</span>}
          </div>

          <div className="tabla-marco">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Fila</th>
                  <th>Resultado</th>
                  <th>Mensaje</th>
                  {conCodigo && <th>Código</th>}
                </tr>
              </thead>
              <tbody>
                {enPagina.map((f) => (
                  <tr key={f.fila}>
                    <td className="codigo">{f.fila}</td>
                    <td><span className={`badge badge-${RESULTADOS[f.resultado]?.color ?? "azul"}`}>{etiqueta(tipo, f.resultado)}</span></td>
                    <td>{f.mensaje || <span className="tenue">—</span>}</td>
                    {conCodigo && <td className="codigo">{f.codigo_asignado ?? f.codigo ?? ""}</td>}
                  </tr>
                ))}
                {enPagina.length === 0 && <tr><td colSpan={conCodigo ? 4 : 3} className="vacio">No hay filas con ese filtro.</td></tr>}
              </tbody>
            </table>
          </div>
          {paginas > 1 && <Paginacion pagina={paginaActual} paginas={paginas} onCambiar={setPagina} />}

          <div className="importar-acciones">
            {paso !== "cargado" && (
              <button className="btn" disabled={!puedeCargar} onClick={() => { setRepetir(false); setConfirmando(true); }}>
                Cargar
              </button>
            )}
            <button className="page-btn" disabled={ocupado} onClick={() => reiniciar()}>
              {paso === "cargado" ? "Importar otro archivo" : "Elegir otro archivo"}
            </button>
          </div>
        </section>
      )}

      {confirmando && (
        <Dialogo titulo="Confirmar la carga" fijo={paso === "cargando"} onCerrar={() => setConfirmando(false)}>
          <p className="dialogo-nota">
            Se van a {tipo === "fechas" ? "completar las fechas de" : "agregar"} {plural(resumen.nuevos, "fila", "filas")} de
            {" "}{nombreTipo.toLowerCase()} desde "{nombreArchivo}". Desde acá no se puede deshacer.
          </p>
          {resumen.repetido && (
            <label className="dialogo-casilla">
              <input type="checkbox" checked={repetir} onChange={(e) => setRepetir(e.target.checked)} />
              Ya se importaron estas mismas filas el {fechaHora(resumen.repetido.fecha)}: cargarlas de nuevo igual
            </label>
          )}
          <div className="dialogo-botones">
            <button type="button" className="page-btn" onClick={() => setConfirmando(false)} disabled={paso === "cargando"}>Cancelar</button>
            <button type="button" className="btn" onClick={cargar} disabled={paso === "cargando" || (resumen.repetido && !repetir)}>
              {paso === "cargando" ? "Cargando…" : "Cargar"}
            </button>
          </div>
        </Dialogo>
      )}
    </main>
  );
}
