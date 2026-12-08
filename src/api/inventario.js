import { supabase } from "../lib/supabase";
import { hoy, normalizar } from "../lib/formatos";

// Supabase entrega como máximo 1000 filas por consulta: se pide en tandas
// hasta completar el total, para que no falten filas sin avisar.
const TANDA = 1000;

async function leerTodo(tabla, columnas) {
  const filas = [];
  for (;;) {
    const { data, error, count } = await supabase
      .from(tabla)
      .select(columnas, { count: "exact" })
      .order("id")
      .range(filas.length, filas.length + TANDA - 1);
    if (error) throw error;
    filas.push(...data);
    if (data.length === 0 || filas.length >= count) return filas;
  }
}

const porId = (filas) => new Map(filas.map((f) => [f.id, f]));
const porNombre = (a, b) => a.nombre.localeCompare(b.nombre, "es");

// Equipos activos con los nombres ya resueltos, más las listas para filtrar.
export async function leerEquipos() {
  const [equipos, catalogo, familias, subtipos, ubicaciones, lugares, alias] = await Promise.all([
    leerTodo("inv_equipos", "id, codigo, codigo_anterior, articulo_id, ubicacion_id, lugar_id, estado, condicion, numero_serie, metros, fecha_prox_mant, notas, activo"),
    leerTodo("inv_catalogo", "id, nombre, familia_id, subtipo_id, lleva_mantenimiento"),
    leerTodo("inv_familias", "id, nombre"),
    leerTodo("inv_subtipos", "id, nombre, familia_id"),
    leerTodo("inv_ubicaciones", "id, codigo, nombre"),
    leerTodo("inv_lugares", "id, nombre"),
    leerTodo("inv_alias", "id, articulo_id, alias"),
  ]);

  const articulos = porId(catalogo);
  const familia = porId(familias);
  const subtipo = porId(subtipos);
  const ubicacion = porId(ubicaciones);
  const lugar = porId(lugares);

  const aliasDe = new Map();
  for (const a of alias) {
    aliasDe.set(a.articulo_id, `${aliasDe.get(a.articulo_id) ?? ""} ${a.alias}`);
  }

  const fechaHoy = hoy();
  const lista = equipos
    .filter((e) => e.activo)
    .map((e) => {
      const art = articulos.get(e.articulo_id);
      return {
        ...e,
        articulo: art?.nombre ?? "",
        familiaId: art?.familia_id ?? "",
        familia: familia.get(art?.familia_id)?.nombre ?? "",
        subtipoId: art?.subtipo_id ?? "",
        subtipo: subtipo.get(art?.subtipo_id)?.nombre ?? "",
        ubicacion: ubicacion.get(e.ubicacion_id)?.nombre ?? "",
        ubicacionCodigo: ubicacion.get(e.ubicacion_id)?.codigo ?? "",
        lugar: lugar.get(e.lugar_id)?.nombre ?? "",
        llevaMantenimiento: art?.lleva_mantenimiento ?? false,
        vencido: Boolean(e.fecha_prox_mant) && e.fecha_prox_mant < fechaHoy,
        busqueda: normalizar(
          [e.codigo, e.codigo_anterior, art?.nombre, aliasDe.get(e.articulo_id), e.numero_serie, e.notas].join(" "),
        ),
      };
    })
    .sort((a, b) => a.codigo.localeCompare(b.codigo));

  return {
    equipos: lista,
    familias: [...familias].sort(porNombre),
    subtipos: [...subtipos].sort(porNombre),
    ubicaciones: [...ubicaciones].sort(porNombre),
  };
}
