import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { leerEquipo } from "../../api/inventario";
import { fecha, numero } from "../../lib/formatos";
import BadgeEstado from "../../components/BadgeEstado";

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

export default function Ficha() {
  const codigo = useParams().codigo.toUpperCase();
  // Para volver a la tabla con la misma búsqueda, filtros y página.
  const volver = `/equipos${useLocation().state?.volver ?? ""}`;
  // Resultado de la última lectura, y para qué código e intento fue.
  const [lectura, setLectura] = useState(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vigente = true;
    window.scrollTo({ top: 0 });
    leerEquipo(codigo)
      .then((equipo) => vigente && setLectura({ codigo, intento, equipo }))
      .catch(() => vigente && setLectura({ codigo, intento, error: true }));
    return () => { vigente = false; };
  }, [codigo, intento]);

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
        <p><Link to={volver}>← Volver a equipos</Link></p>
      </main>
    );
  }

  return (
    <main className="ficha">
      <Link className="ficha-volver" to={volver}>← Volver a equipos</Link>

      <div className="ficha-cabecera">
        <div className="ficha-codigo">{e.codigo}</div>
        <h1>{e.articulo}</h1>
        <div className="ficha-badges">
          <BadgeEstado estado={e.estado} />
          {e.vencido && <span className="badge badge-rojo">Mantenimiento vencido</span>}
          {!e.activo && <span className="badge badge-rojo">Dado de baja</span>}
        </div>
      </div>

      {!e.activo && (
        <Seccion titulo="Baja">
          <Datos lista={[["Fecha", fecha(e.fecha_baja?.slice(0, 10))], ["Motivo", e.motivo_baja]]} />
        </Seccion>
      )}

      <Seccion titulo="Dónde está">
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
      </Seccion>

      <Seccion titulo="Notas">
        {e.notas ? <p className="ficha-notas">{e.notas}</p> : <p className="tenue">Sin notas.</p>}
      </Seccion>
    </main>
  );
}
