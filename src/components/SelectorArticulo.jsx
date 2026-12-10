import { useState } from "react";
import { normalizar } from "../lib/formatos";

// Buscador de artículos por nombre o alias, con la familia para acotar.
export default function SelectorArticulo({ articulos, familias, elegido, onElegir }) {
  const [texto, setTexto] = useState("");
  const [familia, setFamilia] = useState("");
  const palabras = normalizar(texto).split(" ").filter(Boolean);
  const encontrados = articulos.filter((a) =>
    (!familia || a.familia_id === familia) && palabras.every((p) => a.busqueda.includes(p)));
  const actual = articulos.find((a) => a.id === elegido);

  return (
    <fieldset className="selector">
      <legend>Artículo (obligatorio)</legend>
      <p className="selector-elegido">{actual ? actual.nombre : <span className="tenue">Ninguno elegido</span>}</p>
      <input type="text" value={texto} onChange={(ev) => setTexto(ev.target.value)}
        placeholder="Buscar por nombre o alias" aria-label="Buscar artículo" />
      <select value={familia} onChange={(ev) => setFamilia(ev.target.value)} aria-label="Familia">
        <option value="">Todas las familias</option>
        {familias.filter((f) => articulos.some((a) => a.familia_id === f.id))
          .map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
      </select>
      <ul className="selector-lista">
        {encontrados.map((a) => {
          // Si coincidió por un alias, se muestra cuál.
          const nombre = normalizar(a.nombre);
          const porAlias = palabras.every((p) => nombre.includes(p))
            ? null
            : a.alias.find((x) => palabras.some((p) => normalizar(x).includes(p)));
          return (
            <li key={a.id}>
              <button type="button" aria-pressed={a.id === elegido} onClick={() => onElegir(a.id)}>
                {a.nombre}
                {porAlias && <span className="tenue"> · también “{porAlias}”</span>}
              </button>
            </li>
          );
        })}
        {encontrados.length === 0 && <li className="selector-vacio">No hay artículos con esa búsqueda.</li>}
      </ul>
    </fieldset>
  );
}
