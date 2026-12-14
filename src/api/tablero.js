import { supabase } from "../lib/supabase";
import { leerTodo } from "./inventario";

// Solo cuenta filas (no las trae).
async function contar(tabla, filtrar = (consulta) => consulta) {
  const { count, error } = await filtrar(supabase.from(tabla).select("*", { count: "exact", head: true }));
  if (error) throw error;
  return count;
}

// Corte de "sin movimiento": equipos sin movimiento operativo hace 6 meses o más.
export const MESES_SIN_MOVIMIENTO = 6;
const FILAS_SIN_MOVIMIENTO = 10;
const MESES_PERDIDAS = 12;

async function leerSinMovimiento() {
  const corte = new Date();
  corte.setMonth(corte.getMonth() - MESES_SIN_MOVIMIENTO);
  const { data, error, count } = await supabase
    .from("inv_kpi_sin_movimiento")
    .select("equipo_id, codigo, articulo_nombre, ubicacion_codigo, ultimo_movimiento, dias_sin_movimiento", { count: "exact" })
    .lte("ultimo_movimiento", corte.toISOString())
    .order("ultimo_movimiento")
    .limit(FILAS_SIN_MOVIMIENTO);
  if (error) throw error;
  return { total: count, filas: data };
}

// Todo lo del tablero sale de las vistas inv_kpi_* (migración 13) y de la vista
// de mantenimiento que ya existía. La pantalla no escribe nada.
export async function leerTablero() {
  const [disponibilidad, stockBajo, vencidos, proximos, sinFecha, lineasConMinimo,
    remitos, enTransito, perdidas, sinMovimiento] = await Promise.all([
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
    leerTodo("inv_kpi_remitos_pendientes",
      "remito_id, numero, origen_codigo, destino_codigo, emitido_el, dias_pendiente, items",
      (consulta) => consulta, "remito_id"),
    leerTodo("inv_kpi_stock_en_transito",
      "articulo_id, articulo_nombre, unidad_medida, destino_id, destino_codigo, destino_nombre, cantidad, remitos",
      (consulta) => consulta, "articulo_nombre"),
    leerTodo("inv_kpi_perdidas_mensual", "mes, motivo, equipos, equipos_recuperados, cantidad_stock, movimientos",
      (consulta) => consulta, "mes"),
    leerSinMovimiento(),
  ]);

  // Los 12 meses más recientes con pérdidas, del más nuevo al más viejo.
  const meses = [...new Set(perdidas.map((p) => p.mes))].sort().reverse().slice(0, MESES_PERDIDAS);
  const perdidasPorMes = meses.map((mes) => ({
    mes,
    filas: perdidas.filter((p) => p.mes === mes).sort((a, b) => b.movimientos - a.movimientos),
  }));

  return {
    disponibilidad,
    stockBajo: stockBajo.sort((a, b) => b.faltante - a.faltante),
    mantenimiento: { vencidos, proximos, sinFecha },
    lineasConMinimo,
    remitos: remitos.sort((a, b) => b.dias_pendiente - a.dias_pendiente),
    enTransito,
    perdidasPorMes,
    sinMovimiento,
  };
}
