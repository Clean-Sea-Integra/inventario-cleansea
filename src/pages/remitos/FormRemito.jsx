import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { claveNueva } from "../../api/guardar";
import { leerEquipos, leerStock } from "../../api/inventario";
import { emitirRemito } from "../../api/remitos";
import { avisoCantidad, leerCantidad, normalizar, numero } from "../../lib/formatos";
import BadgeEstado from "../../components/BadgeEstado";
import Dialogo from "../../components/Dialogo";
import Filtro from "../../components/Filtro";

// El mismo tope que pone la base.
const MAX_ITEMS = 500;
const ESTADOS = ["Disponible", "En uso", "En reparación", "Fuera de servicio"];
const SIN_FILTROS = { q: "", familia: "", lugar: "", estado: "" };

const simples = (lista) => lista.map((x) => ({ valor: x, texto: x }));
const conId = (lista) => lista.map((x) => ({ valor: x.id, texto: x.nombre }));
const plural = (n, uno, varios) => `${numero(n)} ${n === 1 ? uno : varios}`;
const coincide = (texto, q) => normalizar(q).split(" ").filter(Boolean).every((p) => texto.includes(p));

function problema(texto, linea) {
  const cantidad = leerCantidad(texto, linea.unidad);
  if (cantidad === null) return avisoCantidad(linea.unidad);
  if (cantidad === 0) return "Tiene que ser mayor que cero.";
  if (cantidad > linea.cantidad) return `No alcanza: hay ${numero(linea.cantidad)} ${linea.unidad}.`;
  return null;
}

// Resumen antes de emitir.
function Confirmar({ datos, resumen, onCerrar, onRechazo, onIncierto }) {
  const [clave] = useState(claveNueva);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se emitió: repetir podría mandar todo dos veces.
  const [incierto, setIncierto] = useState(false);
  const navegar = useNavigate();
  // Después de un error se recargan los datos (o se va a la lista a revisar).
  const cerrar = !error ? onCerrar : incierto ? onIncierto : onRechazo;

  async function emitir(ev) {
    ev.preventDefault();
    if (guardando || error) return;
    setGuardando(true);
    try {
      const remito = await emitirRemito(datos, clave);
      navegar(`/remitos/${remito.numero}`);
    } catch (e) {
      // P0001 y 42501 son rechazos de la base, con el mensaje ya en castellano.
      const rechazo = ["P0001", "42501"].includes(e.code);
      setError(rechazo
        ? e.message
        : "No se pudo confirmar si se emitió. Revisá la lista de remitos antes de repetir.");
      setIncierto(!rechazo);
      setGuardando(false);
    }
  }

  return (
    <Dialogo titulo="Emitir remito" fijo={guardando} onCerrar={cerrar}>
      <div className="dialogo-equipo">
        <span>{resumen.origen} → {resumen.destino}</span>
        <span className="tenue">
          {plural(resumen.equipos, "equipo", "equipos")} · {plural(resumen.stock.length, "línea de stock", "líneas de stock")}
        </span>
      </div>
      {resumen.stock.length > 0 && (
        <ul className="resumen-stock">
          {resumen.stock.map((s) => <li key={s.id}>{numero(s.enviar)} {s.unidad} · {s.articulo}</li>)}
        </ul>
      )}
      <p className="dialogo-nota">Los equipos quedan en tránsito y el stock se descuenta del origen.</p>
      <form onSubmit={emitir}>
        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={cerrar} disabled={guardando}>
            {error ? "Cerrar" : "Cancelar"}
          </button>
          {!error && (
            <button type="submit" className="btn" disabled={guardando}>{guardando ? "Emitiendo…" : "Emitir"}</button>
          )}
        </div>
      </form>
    </Dialogo>
  );
}

export default function FormRemito() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const [cabecera, setCabecera] = useState({ origen: "", destino: "", transportista: "", observaciones: "" });
  const [elegidos, setElegidos] = useState(() => new Set());
  // id de línea de stock → cantidad escrita.
  const [cantidades, setCantidades] = useState({});
  const [filtro, setFiltro] = useState(SIN_FILTROS);
  const [qStock, setQStock] = useState("");
  const [confirmando, setConfirmando] = useState(false);
  const navegar = useNavigate();

  useEffect(() => {
    let vigente = true;
    Promise.all([leerEquipos(), leerStock()])
      .then(([e, s]) => vigente && setDatos({ ...e, lineas: s.lineas }))
      .catch(() => vigente && setError(true));
    return () => { vigente = false; };
  }, [intento]);

  if (error) {
    return (
      <main className="aviso">
        <h1>No se pudieron cargar los datos</h1>
        <p>Verificá tu conexión e intentá de nuevo.</p>
        <button className="btn" onClick={() => { setError(false); setIntento(intento + 1); }}>Reintentar</button>
      </main>
    );
  }
  if (!datos) return <main className="aviso"><h1>Cargando…</h1></main>;

  const { origen, destino } = cabecera;
  const enOrigen = datos.equipos.filter((e) => e.ubicacion_id === origen && e.activo && !e.remito_en_transito_id);
  const stockOrigen = datos.lineas.filter((l) => l.ubicacion_id === origen && l.cantidad > 0);

  const filtrados = enOrigen.filter((e) =>
    coincide(e.busqueda, filtro.q)
    && (!filtro.familia || e.familiaId === filtro.familia)
    && (!filtro.lugar || e.lugar === filtro.lugar)
    && (!filtro.estado || e.estado === filtro.estado));
  const todos = filtrados.length > 0 && filtrados.every((e) => elegidos.has(e.id));
  const stockVisible = stockOrigen.filter((l) => coincide(l.busqueda, qStock));

  // Solo cuenta lo que sigue disponible en el origen.
  const equipos = enOrigen.filter((e) => elegidos.has(e.id));
  const pedidas = stockOrigen.filter((l) => cantidades[l.id]?.trim());
  const stockMal = pedidas.some((l) => problema(cantidades[l.id], l));
  const total = equipos.length + pedidas.length;
  const falta = !origen || !destino || total === 0 || total > MAX_ITEMS || stockMal;

  const poner = (campo) => (ev) => setCabecera({ ...cabecera, [campo]: ev.target.value });

  function cambiarOrigen(id) {
    setCabecera({ ...cabecera, origen: id, destino: id === destino ? "" : destino });
    setElegidos(new Set());
    setCantidades({});
    setFiltro(SIN_FILTROS);
    setQStock("");
  }

  function marcar(ids, poniendo) {
    const nuevos = new Set(elegidos);
    for (const id of ids) {
      if (poniendo) nuevos.add(id);
      else nuevos.delete(id);
    }
    setElegidos(nuevos);
  }

  const nombreDe = (id) => datos.ubicaciones.find((u) => u.id === id)?.nombre ?? "";
  const familias = datos.familias.filter((f) => enOrigen.some((e) => e.familiaId === f.id));
  const lugares = [...new Set(enOrigen.map((e) => e.lugar).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));

  return (
    <main className="ficha">
      <Link className="ficha-volver" to="/remitos">← Volver a remitos</Link>

      <section className="ficha-seccion">
        <h2>Nuevo remito</h2>
        <div className="campos">
          <label>
            Origen
            <select className="filtro" value={origen} onChange={(ev) => cambiarOrigen(ev.target.value)}>
              <option value="">Elegir…</option>
              {datos.ubicaciones.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </label>
          <label>
            Destino
            <select className="filtro" value={destino} onChange={poner("destino")}>
              <option value="">Elegir…</option>
              {datos.ubicaciones.filter((u) => u.activo && u.id !== origen)
                .map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </label>
          <label>
            Transportista (opcional)
            <input className="filtro" type="text" value={cabecera.transportista} onChange={poner("transportista")} />
          </label>
          <label>
            Observaciones (opcional)
            <input className="filtro" type="text" value={cabecera.observaciones} onChange={poner("observaciones")} />
          </label>
        </div>
      </section>

      {!origen && <p className="sin-resultados">Elegí el origen para ver sus equipos y stock.</p>}

      {origen && (
        <section className="ficha-seccion">
          <h2>Equipos · {plural(equipos.length, "seleccionado", "seleccionados")}</h2>
          <div className="filtros-remito">
            <input className="filtro" type="search" value={filtro.q} placeholder="Buscar código o artículo"
              aria-label="Buscar equipos" onChange={(ev) => setFiltro({ ...filtro, q: ev.target.value })} />
            <Filtro todos="Todas las familias" valor={filtro.familia} opciones={conId(familias)}
              onChange={(v) => setFiltro({ ...filtro, familia: v })} />
            <Filtro todos="Todos los lugares" valor={filtro.lugar} opciones={simples(lugares)}
              onChange={(v) => setFiltro({ ...filtro, lugar: v })} />
            <Filtro todos="Todos los estados" valor={filtro.estado} opciones={simples(ESTADOS)}
              onChange={(v) => setFiltro({ ...filtro, estado: v })} />
          </div>
          <div className="seleccion">
            <label className="check">
              <input type="checkbox" checked={todos} disabled={filtrados.length === 0}
                onChange={(ev) => marcar(filtrados.map((e) => e.id), ev.target.checked)} />
              Seleccionar todos los filtrados ({numero(filtrados.length)})
            </label>
            {equipos.length > 0 && (
              <button type="button" className="enlace" onClick={() => setElegidos(new Set())}>Quitar selección</button>
            )}
          </div>
          {filtrados.length === 0 ? (
            <p className="sin-resultados">
              {enOrigen.length === 0 ? "No hay equipos disponibles para trasladar en el origen." : "No hay equipos con esos filtros."}
            </p>
          ) : (
            <div className="tabla-marco lista-remito">
              <table className="tabla">
                <thead>
                  <tr><th /><th>Código</th><th>Artículo</th><th className="solo-grande">Lugar</th><th>Estado</th></tr>
                </thead>
                <tbody>
                  {filtrados.map((e) => (
                    <tr key={e.id} className="fila-link" onClick={() => marcar([e.id], !elegidos.has(e.id))}>
                      <td>
                        <input type="checkbox" checked={elegidos.has(e.id)} aria-label={e.codigo}
                          onClick={(ev) => ev.stopPropagation()} onChange={(ev) => marcar([e.id], ev.target.checked)} />
                      </td>
                      <td className="codigo">{e.codigo}</td>
                      <td>{e.articulo}</td>
                      <td className="solo-grande">{e.lugar}</td>
                      <td><BadgeEstado estado={e.estado} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {origen && (
        <section className="ficha-seccion">
          <h2>Stock · {plural(pedidas.length, "línea", "líneas")} para enviar</h2>
          {stockOrigen.length === 0 ? (
            <p className="sin-resultados">No hay stock en el origen.</p>
          ) : (
            <>
              <div className="filtros-remito">
                <input className="filtro" type="search" value={qStock} placeholder="Buscar artículo o lugar"
                  aria-label="Buscar stock" onChange={(ev) => setQStock(ev.target.value)} />
              </div>
              <div className="tabla-marco lista-remito">
                <table className="tabla">
                  <thead>
                    <tr><th>Artículo</th><th className="derecha">Hay</th><th>Enviar</th></tr>
                  </thead>
                  <tbody>
                    {stockVisible.map((l) => {
                      const texto = cantidades[l.id] ?? "";
                      const aviso = texto.trim() ? problema(texto, l) : null;
                      return (
                        <tr key={l.id}>
                          <td>
                            {l.articulo}
                            {l.lugar && <div className="tenue">{l.lugar}</div>}
                          </td>
                          <td className="derecha cantidad">{numero(l.cantidad)} <span className="tenue">{l.unidad}</span></td>
                          <td>
                            <input className="filtro enviar" type="text" value={texto} aria-label={`Enviar ${l.articulo}`}
                              inputMode={l.unidad === "u" ? "numeric" : "decimal"}
                              onChange={(ev) => setCantidades({ ...cantidades, [l.id]: ev.target.value })} />
                            {aviso && <div className="dialogo-error">{aviso}</div>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      <div className="emitir">
        <span>
          {plural(equipos.length, "equipo", "equipos")} · {plural(pedidas.length, "línea de stock", "líneas de stock")}
          {total > MAX_ITEMS && <strong className="dialogo-error"> · Máximo {MAX_ITEMS} ítems por remito</strong>}
          {stockMal && <strong className="dialogo-error"> · Revisá las cantidades</strong>}
        </span>
        <button className="btn" disabled={falta} onClick={() => setConfirmando(true)}>Emitir remito</button>
      </div>

      {confirmando && (
        <Confirmar
          datos={{
            origen, destino,
            transportista: cabecera.transportista,
            observaciones: cabecera.observaciones,
            items: [
              ...equipos.map((e) => ({ equipo_id: e.id })),
              ...pedidas.map((l) => ({ stock_id: l.id, cantidad: leerCantidad(cantidades[l.id], l.unidad) })),
            ],
          }}
          resumen={{
            origen: nombreDe(origen),
            destino: nombreDe(destino),
            equipos: equipos.length,
            stock: pedidas.map((l) => ({ ...l, enviar: leerCantidad(cantidades[l.id], l.unidad) })),
          }}
          onCerrar={() => setConfirmando(false)}
          onRechazo={() => { setConfirmando(false); setIntento((n) => n + 1); }}
          onIncierto={() => navegar("/remitos")}
        />
      )}
    </main>
  );
}
