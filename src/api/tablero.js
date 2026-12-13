import { supabase } from "../lib/supabase";
import { leerTodo } from "./inventario";

// Solo cuenta filas (no las trae).
async function contar(tabla, filtrar = (consulta) => consulta) {
  const { count, error } = await filtrar(supabase.from(tabla).select("*", { count: "exact", head: true }));
  if (error) throw error;
  return count;
}

// Todo lo del tablero sale de las vistas inv_kpi_* (migración 13) y de la vista
// de mantenimiento que ya existía. La pantalla no escribe nada.
export async function leerTablero() {
  const [disponibilidad, stockBajo, vencidos, proximos, sinFecha, lineasConMinimo] = await Promise.all([
    leerTodo("inv_kpi_disponibilidad",
      "ubicacion_id, ubicacion_codigo, ubicacion_nombre, total, disponibles, en_uso, en_reparacion, fuera_de_servicio, en_transito",
      (consulta) => consulta, "ubicacion_codigo"),
    leerTodo("inv_kpi_stock_bajo_minimo",
      "stock_id, articulo_nombre, unidad_medida, ubicacion_id, ubicacion_codigo, ubicacion_nombre, lugar_nombre, cantidad, minimo, faltante",
      (consulta) => consulta, "stock_id"),
    contar("inv_equipos_mantenimiento", (c) => c.eq("estado_mant", "vencido")),
    contar("inv_equipos_mantenimiento", (c) => c.eq("estado_mant", "proximo")),
    contar("inv_equipos_mantenimiento", (c) => c.eq("estado_mant", "sin_fecha")),
    // Para distinguir "ninguna bajo el mínimo" de "nadie cargó mínimos".
    contar("inv_stock", (c) => c.gt("minimo", 0)),
  ]);

  return {
    disponibilidad,
    stockBajo: stockBajo.sort((a, b) => b.faltante - a.faltante),
    mantenimiento: { vencidos, proximos, sinFecha },
    lineasConMinimo,
  };
}
