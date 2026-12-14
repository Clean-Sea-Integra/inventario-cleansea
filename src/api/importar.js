import { supabase } from "../lib/supabase";

// Una función de la base por tipo de importación (migraciones 11 y 12).
const FUNCION = {
  ubicaciones: "inv_importar_ubicaciones",
  catalogo: "inv_importar_catalogo",
  equipos: "inv_importar_equipos",
  stock: "inv_importar_stock",
  fechas: "inv_importar_fechas_mant",
};

// Simula (cargar = false: hace la carga de verdad y la deshace) o carga (todo o nada).
// Devuelve el resumen: { cargado, repetido, total, nuevos, existentes, avisos, errores, filas }.
// `repetir` confirma volver a cargar las mismas filas que ya se importaron.
export async function importar(tipo, filas, archivo, { cargar = false, repetir = false } = {}) {
  const { data, error } = await supabase.rpc(FUNCION[tipo], {
    p_filas: filas, p_archivo: archivo, p_cargar: cargar, p_repetir: repetir,
  });
  if (error) throw error;
  return data;
}
