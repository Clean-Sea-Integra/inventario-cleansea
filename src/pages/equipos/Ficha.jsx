import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import {
  cambiarEstado, darDeBaja, leerEquipo, leerHistorial, leerMantenimientos, registrarPerdida, revivir,
} from "../../api/inventario";
import { fecha, numero } from "../../lib/formatos";
import BadgeEstado from "../../components/BadgeEstado";
import { claveNueva } from "../../api/guardar";
import Dialogo from "../../components/Dialogo";
import FormEquipo from "./FormEquipo";
import FormMantenimiento from "../mantenimiento/FormMantenimiento";
import FormProximaFecha from "../mantenimiento/FormProximaFecha";

const ESTADOS = ["Disponible", "En uso", "En reparación", "Fuera de servicio"];

const ACCIONES = {
  estado: { titulo: "Cambiar estado", boton: "Cambiar estado", ejecutar: (id, v, clave) => cambiarEstado(id, v.estado, v.observaciones, clave) },
  baja: { titulo: "Dar de baja", boton: "Dar de baja", peligro: true, ejecutar: (id, v, clave) => darDeBaja(id, v.motivo, v.observaciones, clave) },
  perdida: { titulo: "Registrar pérdida", boton: "Registrar pérdida", peligro: true, ejecutar: (id, v, clave) => registrarPerdida(id, v.motivo, v.observaciones, clave) },
  revivir: { titulo: "Revivir equipo", boton: "Revivir", ejecutar: (id, v, clave) => revivir(id, v.observaciones, clave) },
};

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
};

const CAMPOS = {
  articulo_id: "Artículo",
  lugar_id: "Lugar",
  fabricante: "Fabricante",
  numero_serie: "Número de serie",
  metros: "Metros",
  condicion: "Condición",
  notas: "Notas",
  fecha_ult_mant: "Último mantenimiento",
  fecha_prox_mant: "Próximo mantenimiento",
};

const TIPOS_MANT = { preventivo: "Preventivo", correctivo: "Correctivo" };

const FECHA_HORA = new Intl.DateTimeFormat("es-AR", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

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
          <dd>{valor || <span className="tenue">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

// Cuadro de confirmación de una acción sobre el equipo.
function Accion({ tipo, equipo, onCerrar, onHecho }) {
  const { titulo, boton, peligro, ejecutar } = ACCIONES[tipo];
  const [clave] = useState(claveNueva);
  const [valores, setValores] = useState({ estado: "", motivo: "", observaciones: "" });
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);
  // No se sabe si se guardó: repetir podría cargarlo dos veces.
  const [incierto, setIncierto] = useState(false);

  const campo = (nombre) => ({
    value: valores[nombre],
    onChange: (ev) => setValores({ ...valores, [nombre]: ev.target.value }),
  });
  const faltaDato = (tipo === "estado" && !valores.estado) || (peligro && !valores.motivo.trim());

  async function confirmar(ev) {
    ev.preventDefault();
    if (faltaDato || guardando || incierto) return;
    setGuardando(true);
    setError(null);
    try {
      await ejecutar(equipo.id, valores, clave);
      onHecho();
    } catch (e) {
      // P0001 y 42501 son rechazos de la base, con el mensaje ya en castellano.
      const rechazo = ["P0001", "42501"].includes(e.code);
      setIncierto(!rechazo);
      setError(rechazo
        ? e.message
        : "No se pudo confirmar si se guardó. Cerrá este cuadro y revisá el historial antes de repetir.");
      setGuardando(false);
    }
  }

  return (
    // Al cerrar con un error se recarga la ficha: puede haber cambiado.
    <Dialogo titulo={titulo} fijo={guardando} onCerrar={error ? onHecho : onCerrar}>
      <div className={`dialogo-equipo ${peligro ? "peligro" : ""}`}>
        <strong>{equipo.codigo}</strong>
        <span>{equipo.articulo}</span>
      </div>
      <form onSubmit={confirmar}>
        {tipo === "estado" && (
          <label>
            Estado nuevo
            <select {...campo("estado")} required>
              <option value="">Elegir…</option>
              {ESTADOS.filter((x) => x !== equipo.estado).map((x) => <option key={x}>{x}</option>)}
            </select>
          </label>
        )}
        {peligro && (
          <label>
            Motivo (obligatorio)
            <textarea {...campo("motivo")} rows="2" required />
          </label>
        )}
        <label>
          Observaciones (opcional)
          <textarea {...campo("observaciones")} rows="2" />
        </label>
        {error && <p className="dialogo-error" role="alert">{error}</p>}
        <div className="dialogo-botones">
          <button type="button" className="page-btn" onClick={error ? onHecho : onCerrar} disabled={guardando}>
            Cancelar
          </button>
          <button type="submit" className={`btn ${peligro ? "btn-peligro" : ""}`} disabled={faltaDato || guardando || incierto}>
            {guardando ? "Guardando…" : boton}
          </button>
        </div>
      </form>
    </Dialogo>
  );
}

// De dónde a dónde fue. La vuelta por rechazo o anulación no tiene origen.
function Traslado({ tipo, traslado: { numero: remito, origen, destino } }) {
  let recorrido = `${origen} → ${destino}`;
  if (!origen) recorrido = `Vuelve a ${destino}`;
  else if (tipo === "PERDIDA") recorrido = `Se perdió en el camino: ${recorrido}`;
  return <p>{recorrido} · <Link to={`/remitos/${remito}`}>remito {remito}</Link></p>;
}

// Los metros y las fechas se escriben como en la ficha.
const FORMATOS = { metros: numero, fecha_ult_mant: fecha, fecha_prox_mant: fecha };
const valorDe = (campo, v) => (v == null ? "—" : FORMATOS[campo]?.(v) ?? v);

function Movimiento({ m }) {
  const cambios = Object.entries(m.cambios ?? {});
  return (
    <li>
      <div className="mov-cabecera">
        <strong>{TIPOS[m.tipo] ?? m.tipo}</strong>
        <span>{FECHA_HORA.format(new Date(m.created_at))} · {m.quien}</span>
      </div>
      {m.estado_anterior && m.estado_nuevo && <p>{m.estado_anterior} → {m.estado_nuevo}</p>}
      {m.tipo === "ALTA" && <p>Estado inicial: {m.estado_nuevo}</p>}
      {m.traslado && <Traslado tipo={m.tipo} traslado={m.traslado} />}
      {m.inv_mantenimientos && (
        <p>
          {TIPOS_MANT[m.inv_mantenimientos.tipo]} del {fecha(m.inv_mantenimientos.fecha)} · Resultado:{" "}
          {m.inv_mantenimientos.resultado}
        </p>
      )}
      {(m.tipo === "EDICION" || m.tipo === "MANTENIMIENTO") && cambios.map(([nombre, { antes, despues }]) => (
        <p key={nombre}>{CAMPOS[nombre] ?? nombre}: {valorDe(nombre, antes)} → {valorDe(nombre, despues)}</p>
      ))}
      {m.tipo === "REVIVIR" && m.cambios && (
        <p>
          Estaba {m.cambios.tipo_baja?.antes === "perdida" ? "perdido" : "dado de baja"}
          {m.cambios.motivo_baja?.antes && `: ${m.cambios.motivo_baja.antes}`}
        </p>
      )}
      {m.motivo && <p>Motivo: {m.motivo}</p>}
      {m.observaciones && <p className="tenue">{m.observaciones}</p>}
    </li>
  );
}

// Mantenimientos registrados. Un artículo que no lleva mantenimiento puede
// tener correctivos: si no tiene ninguno, no se muestra nada.
function Mantenimientos({ equipoId, version, llevaMantenimiento }) {
  const [lectura, setLectura] = useState(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vigente = true;
    leerMantenimientos(equipoId)
      .then((lista) => vigente && setLectura({ lista }))
      .catch(() => vigente && setLectura({ error: true }));
    return () => { vigente = false; };
  }, [equipoId, version, intento]);

  if (!lectura) return <p className="tenue">Cargando…</p>;
  if (lectura.error) {
    return (
      <>
        <p>No se pudieron cargar los mantenimientos.</p>
        <button className="btn" onClick={() => setIntento(intento + 1)}>Reintentar</button>
      </>
    );
  }
  if (lectura.lista.length === 0) {
    return llevaMantenimiento ? <p className="tenue">Sin mantenimientos registrados.</p> : null;
  }
  return (
    <ul className="historial mantenimientos">
      {lectura.lista.map((m) => (
        <li key={m.id}>
          <div className="mov-cabecera">
            <strong>{fecha(m.fecha)} · {TIPOS_MANT[m.tipo]}</strong>
            <span>Cargó {m.quien}</span>
          </div>
          <p>Resultado: {m.resultado}</p>
          <p>{m.descripcion}</p>
          <p>Responsable: {m.responsable}</p>
          {m.observaciones && <p className="tenue">{m.observaciones}</p>}
        </li>
      ))}
    </ul>
  );
}

// Se vuelve a leer cuando cambia `version` (después de cada acción).
function Historial({ equipoId, version }) {
  const [lectura, setLectura] = useState(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vigente = true;
    leerHistorial(equipoId)
      .then((movimientos) => vigente && setLectura({ movimientos }))
      .catch(() => vigente && setLectura({ error: true }));
    return () => { vigente = false; };
  }, [equipoId, version, intento]);

  let contenido;
  if (!lectura) {
    contenido = <p className="tenue">Cargando…</p>;
  } else if (lectura.error) {
    contenido = (
      <>
        <p>No se pudo cargar el historial.</p>
        <button className="btn" onClick={() => setIntento(intento + 1)}>Reintentar</button>
      </>
    );
  } else if (lectura.movimientos.length === 0) {
    contenido = <p className="tenue">Sin movimientos todavía.</p>;
  } else {
    contenido = (
      <ul className="historial">
        {lectura.movimientos.map((m) => <Movimiento key={m.id} m={m} />)}
      </ul>
    );
  }

  return <Seccion titulo="Historial">{contenido}</Seccion>;
}

export default function Ficha({ rol }) {
  const codigo = useParams().codigo.toUpperCase();
  // Para volver a la pantalla de la que se vino (equipos o mantenimiento) con la
  // misma búsqueda, filtros y página.
  const { state } = useLocation();
  const desde = state?.desde ?? "/equipos";
  const volver = `${desde}${state?.volver ?? ""}`;
  const textoVolver = `← Volver a ${desde.slice(1)}`;
  // Resultado de la última lectura, y para qué código e intento fue.
  const [lectura, setLectura] = useState(null);
  const [intento, setIntento] = useState(0);
  // Sube después de cada acción: recarga sin vaciar la pantalla.
  const [version, setVersion] = useState(0);
  const [accion, setAccion] = useState(null);
  const [editando, setEditando] = useState(false);
  const [registrando, setRegistrando] = useState(false);
  const [fechando, setFechando] = useState(false);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [codigo]);

  useEffect(() => {
    let vigente = true;
    leerEquipo(codigo)
      .then((equipo) => vigente && setLectura({ codigo, intento, equipo }))
      .catch(() => vigente && setLectura({ codigo, intento, error: true }));
    return () => { vigente = false; };
  }, [codigo, intento, version]);

  const lista = lectura?.codigo === codigo && lectura.intento === intento;
  const e = lista ? lectura.equipo : null;

  if (!e) {
    let titulo = "Cargando equipo…";
    if (lista) titulo = lectura.error ? "No se pudo cargar el equipo" : "No se encontró ese equipo";
    return (
      <main className="aviso">
        <h1>{titulo}</h1>
        {lista && lectura.error && (
          <button className="btn" onClick={() => setIntento(intento + 1)}>Reintentar</button>
        )}
        <p><Link to={volver}>{textoVolver}</Link></p>
      </main>
    );
  }

  // Solo para mostrar los botones: el permiso lo controla la base. En tránsito
  // no se puede tocar el equipo.
  let acciones = [];
  if (e.activo && !e.transito && (rol === "operador" || rol === "admin")) acciones = ["estado", "baja", "perdida"];
  if (!e.activo && rol === "admin") acciones = ["revivir"];
  const perdido = e.tipo_baja === "perdida";

  return (
    <main className="ficha">
      <Link className="ficha-volver" to={volver}>{textoVolver}</Link>

      <div className="ficha-cabecera">
        <div className="ficha-codigo">{e.codigo}</div>
        <h1>{e.articulo}</h1>
        <div className="ficha-badges">
          <BadgeEstado estado={e.estado} />
          {e.transito && <span className="badge badge-azul">En tránsito</span>}
          {e.vencido && <span className="badge badge-rojo">Mantenimiento vencido</span>}
          {!e.activo && <span className="badge badge-rojo">{perdido ? "Perdido" : "Dado de baja"}</span>}
        </div>
        {acciones.length > 0 && (
          <div className="ficha-acciones">
            {e.activo && <button className="page-btn" onClick={() => setEditando(true)}>Editar</button>}
            {e.activo && (
              <button className="page-btn" onClick={() => setRegistrando(true)}>Registrar mantenimiento</button>
            )}
            {e.activo && e.llevaMantenimiento && (
              <button className="page-btn" onClick={() => setFechando(true)}>Próxima fecha</button>
            )}
            {acciones.map((a) => (
              <button key={a} className={`page-btn ${ACCIONES[a].peligro ? "peligro" : ""}`} onClick={() => setAccion(a)}>
                {ACCIONES[a].titulo}
              </button>
            ))}
          </div>
        )}
      </div>

      {!e.activo && (
        <Seccion titulo={perdido ? "Pérdida" : "Baja"}>
          <Datos lista={[["Fecha", new Date(e.fecha_baja).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" })], ["Motivo", e.motivo_baja]]} />
        </Seccion>
      )}

      <Seccion titulo="Dónde está">
        {e.transito && (
          <p className="en-transito">
            En tránsito a {e.transito.destino} con el{" "}
            <Link to={`/remitos/${e.transito.numero}`}>remito {e.transito.numero}</Link>. No se puede modificar hasta que
            se confirme, se rechace o se anule.
          </p>
        )}
        <Datos lista={[["Ubicación", e.ubicacion], ["Lugar", e.lugar]]} />
      </Seccion>

      <Seccion titulo="Identificación">
        <Datos lista={[
          ["Familia", e.familia],
          ["Subtipo", e.subtipo],
          ["Fabricante", e.fabricante],
          ["Modelo", e.modelo],
          ["Capacidad", e.capacidad],
          ["Número de serie", e.numero_serie],
          ["Metros", numero(e.metros)],
          ["Condición", e.condicion],
          ["Código anterior", e.codigo_anterior],
        ]} />
      </Seccion>

      <Seccion titulo="Mantenimiento">
        {e.llevaMantenimiento || e.fecha_prox_mant || e.fecha_ult_mant ? (
          <Datos lista={[
            ["Frecuencia", e.frecuenciaDias && `Cada ${e.frecuenciaDias} días`],
            ["Último", fecha(e.fecha_ult_mant)],
            ["Próximo", fecha(e.fecha_prox_mant)],
          ]} />
        ) : (
          <p className="tenue">Este artículo no lleva mantenimiento.</p>
        )}
        <Mantenimientos key={e.id} equipoId={e.id} version={version} llevaMantenimiento={e.llevaMantenimiento} />
      </Seccion>

      <Seccion titulo="Notas">
        {e.notas ? <p className="ficha-notas">{e.notas}</p> : <p className="tenue">Sin notas.</p>}
      </Seccion>

      <Historial key={e.id} equipoId={e.id} version={version} />

      {editando && (
        <FormEquipo
          equipo={e}
          onCerrar={() => setEditando(false)}
          onHecho={() => { setEditando(false); setVersion((v) => v + 1); }}
          onFallo={() => { setEditando(false); setVersion((v) => v + 1); }}
        />
      )}

      {registrando && (
        <FormMantenimiento
          equipo={e}
          onCerrar={() => setRegistrando(false)}
          onHecho={() => { setRegistrando(false); setVersion((v) => v + 1); }}
        />
      )}

      {fechando && (
        <FormProximaFecha
          equipo={e}
          onCerrar={() => setFechando(false)}
          onHecho={() => { setFechando(false); setVersion((v) => v + 1); }}
        />
      )}

      {accion && (
        <Accion
          tipo={accion}
          equipo={e}
          onCerrar={() => setAccion(null)}
          onHecho={() => { setAccion(null); setVersion((v) => v + 1); }}
        />
      )}
    </main>
  );
}
