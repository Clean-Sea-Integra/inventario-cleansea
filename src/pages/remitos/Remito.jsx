import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { leerRemito } from "../../api/remitos";
import { fechaHora, numero } from "../../lib/formatos";
import BadgeRemito from "../../components/BadgeRemito";
import { Confirmar, Devolver } from "./AccionRemito";

const CIERRE = {
  "Recibido": "Recibido",
  "Recibido con diferencias": "Recibido",
  "Rechazado": "Rechazado",
  "Anulado": "Anulado",
};

const volvio = (estado) => estado === "Rechazado" || estado === "Anulado";

function Seccion({ titulo, children }) {
  return (
    <section className="ficha-seccion">
      <h2>{titulo}</h2>
      {children}
    </section>
  );
}

// Pares "dato: valor"; los vacíos se muestran con una raya.
function Datos({ lista }) {
  return (
    <dl className="ficha-datos">
      {lista.map(([nombre, valor]) => (
        <div key={nombre}>
          <dt>{nombre}</dt>
          <dd>{valor || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

function Resultado({ equipo, estado }) {
  if (estado === "Emitido") return <span className="tenue en-camino">En camino</span>;
  if (volvio(estado)) return <span className="tenue">Volvió al origen</span>;
  return equipo.recibido
    ? <span className="badge badge-verde">Recibido</span>
    : <span className="badge badge-rojo">No llegó</span>;
}

function Recibida({ item, estado }) {
  if (estado === "Emitido") return <span className="tenue en-camino">En camino</span>;
  if (volvio(estado)) return <span className="tenue">Volvió al origen</span>;
  const perdido = Math.round((item.enviada - item.recibida) * 100) / 100;
  return (
    <>
      {numero(item.recibida)} <span className="tenue">{item.unidad}</span>
      {perdido > 0 && <> <span className="badge badge-rojo">Faltan {numero(perdido)}</span></>}
    </>
  );
}

export default function Remito({ rol }) {
  const nroPedido = useParams().numero.toUpperCase();
  // Para volver a la lista con la misma búsqueda y filtros.
  const volver = `/remitos${useLocation().state?.volver ?? ""}`;
  // Resultado de la última lectura, y para qué número e intento fue.
  const [lectura, setLectura] = useState(null);
  const [intento, setIntento] = useState(0);
  // Sube después de cada acción: recarga sin vaciar la pantalla.
  const [version, setVersion] = useState(0);
  const [accion, setAccion] = useState(null);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [nroPedido]);

  useEffect(() => {
    let vigente = true;
    leerRemito(nroPedido)
      .then((remito) => vigente && setLectura({ nroPedido, intento, remito }))
      .catch(() => vigente && setLectura({ nroPedido, intento, error: true }));
    return () => { vigente = false; };
  }, [nroPedido, intento, version]);

  const lista = lectura?.nroPedido === nroPedido && lectura.intento === intento;
  const r = lista ? lectura.remito : null;

  if (!r) {
    let titulo = "Cargando remito…";
    if (lista) titulo = lectura.error ? "No se pudo cargar el remito" : "No se encontró ese remito";
    return (
      <main className="aviso">
        <h1>{titulo}</h1>
        {lista && lectura.error && (
          <button className="btn" onClick={() => setIntento(intento + 1)}>Reintentar</button>
        )}
        <p><Link to={volver}>← Volver a remitos</Link></p>
      </main>
    );
  }

  const cierre = CIERRE[r.estado];
  // Solo para mostrar los botones: el permiso lo controla la base.
  const pendiente = r.estado === "Emitido";
  const puedeRecibir = pendiente && ["receptor", "operador", "admin"].includes(rol);
  const puedeAnular = pendiente && ["operador", "admin"].includes(rol);
  const terminar = () => { setAccion(null); setVersion((v) => v + 1); };

  return (
    <main className="ficha">
      <Link className="ficha-volver" to={volver}>← Volver a remitos</Link>

      <div className="solo-impresion membrete">
        <img src="/CS.png" alt="" />
        <div>
          <strong>Clean Sea</strong>
          <span>Remito de traslado de equipamiento</span>
        </div>
      </div>

      <div className="ficha-cabecera">
        <div className="ficha-codigo">{r.numero}</div>
        <h1>{r.origen} → {r.destino}</h1>
        <div className="ficha-badges"><BadgeRemito remito={r} /></div>
        <div className="ficha-acciones">
          <button className="page-btn" onClick={() => window.print()}>Imprimir</button>
          {puedeRecibir && (
            <>
              <button className="page-btn activa" onClick={() => setAccion("confirmar")}>Confirmar recepción</button>
              <button className="page-btn peligro" onClick={() => setAccion("rechazar")}>Rechazar</button>
              {puedeAnular && <button className="page-btn peligro" onClick={() => setAccion("anular")}>Anular</button>}
            </>
          )}
        </div>
      </div>

      <Seccion titulo="Emisión">
        <Datos lista={[
          ["Fecha", fechaHora(r.created_at)],
          ["Emitido por", r.emisor],
          ["Transportista", r.transportista],
          ["Observaciones", r.observaciones],
        ]} />
      </Seccion>

      {cierre && (
        <Seccion titulo={cierre === "Recibido" ? "Recepción" : cierre === "Rechazado" ? "Rechazo" : "Anulación"}>
          <Datos lista={[
            ["Fecha", fechaHora(r.fecha_cierre)],
            [`${cierre} por`, r.cerradoPor],
            ...(cierre === "Recibido" ? [["Lugar de destino", r.lugarDestino]] : []),
            ...(r.motivo ? [["Motivo", r.motivo]] : []),
            ["Observaciones", r.observaciones_cierre],
          ]} />
        </Seccion>
      )}

      {r.equipos.length > 0 && (
        <Seccion titulo={`Equipos (${r.equipos.length})`}>
          <div className="tabla-marco">
            <table className="tabla">
              <thead>
                <tr><th>Código</th><th>Artículo</th><th>Resultado</th></tr>
              </thead>
              <tbody>
                {r.equipos.map((e) => (
                  <tr key={e.id}>
                    <td className="codigo"><Link to={`/equipos/${e.codigo}`}>{e.codigo}</Link></td>
                    <td>{e.articulo}</td>
                    <td><Resultado equipo={e} estado={r.estado} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Seccion>
      )}

      {r.stock.length > 0 && (
        <Seccion titulo={`Stock (${r.stock.length})`}>
          <div className="tabla-marco">
            <table className="tabla">
              <thead>
                <tr><th>Artículo</th><th className="derecha">Enviado</th><th>Recibido</th></tr>
              </thead>
              <tbody>
                {r.stock.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.articulo}
                      {s.lugar && <div className="tenue">Salió de: {s.lugar}</div>}
                    </td>
                    <td className="derecha cantidad">{numero(s.enviada)} <span className="tenue">{s.unidad}</span></td>
                    <td><Recibida item={s} estado={r.estado} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Seccion>
      )}

      <div className="solo-impresion firmas">
        {["Entregó", "Recibió"].map((quien) => (
          <div key={quien}>
            <strong>{quien}</strong>
            <p>Firma</p>
            <p>Aclaración</p>
            <p>Fecha</p>
          </div>
        ))}
      </div>

      {accion === "confirmar" && <Confirmar remito={r} onCerrar={() => setAccion(null)} onHecho={terminar} />}
      {(accion === "rechazar" || accion === "anular") && (
        <Devolver tipo={accion} remito={r} onCerrar={() => setAccion(null)} onHecho={terminar} />
      )}
    </main>
  );
}
