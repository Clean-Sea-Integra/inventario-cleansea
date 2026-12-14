import { supabase } from "../lib/supabase";
import { leerTodo } from "./inventario";

// Funciones de /admin (migración 14). Solo un admin puede llamarlas; la base lo verifica.
// En las de guardar, `cambios` lleva solo los campos que se cargan o cambian.

// Todas las cuentas, con su perfil si lo tienen. Las que no tienen perfil vienen primero.
export async function leerUsuarios() {
  const { data, error } = await supabase.rpc("inv_admin_usuarios");
  if (error) throw error;
  return data;
}

// Crea el perfil de una cuenta o cambia nombre, rol y activo.
export async function guardarPerfil(userId, cambios) {
  const { data, error } = await supabase.rpc("inv_admin_perfil_guardar", {
    p_user_id: userId, p_cambios: cambios,
  });
  if (error) throw error;
  return data;
}

// Los rechazos de la base (P0001, 42501) ya vienen en castellano; los demás errores, no.
export function mensajeDeError(e) {
  if (e?.code === "42501") return "Solo un admin puede hacer esto.";
  if (e?.code === "P0001" && e.message) return e.message;
  return "No se pudo guardar. Verificá tu conexión e intentá de nuevo.";
}

const contar = (filas, clave) => {
  const cuenta = new Map();
  for (const f of filas) cuenta.set(f[clave], (cuenta.get(f[clave]) ?? 0) + 1);
  return cuenta;
};

// Ubicaciones con sus lugares (también los inactivos), lo que tiene cada una (equipos activos y
// líneas de stock con cantidad) y si ya emitió remitos (entonces su código no se puede cambiar).
export async function leerUbicaciones() {
  const [ubicaciones, lugares, equipos, stock, remitos] = await Promise.all([
    leerTodo("inv_ubicaciones", "id, codigo, nombre, tipo, activo, actualizado_en"),
    leerTodo("inv_lugares", "id, ubicacion_id, nombre, activo, actualizado_en"),
    leerTodo("inv_equipos", "id, ubicacion_id, lugar_id", (c) => c.eq("activo", true)),
    leerTodo("inv_stock", "id, ubicacion_id, lugar_id, cantidad", (c) => c.gt("cantidad", 0)),
    leerTodo("inv_remitos", "id, origen_id"),
  ]);
  const equiposUbi = contar(equipos, "ubicacion_id");
  const stockUbi = contar(stock, "ubicacion_id");
  const equiposLugar = contar(equipos.filter((e) => e.lugar_id), "lugar_id");
  const stockLugar = contar(stock.filter((s) => s.lugar_id), "lugar_id");
  const conRemitos = new Set(remitos.map((r) => r.origen_id));
  const porNombre = (a, b) => a.nombre.localeCompare(b.nombre, "es");

  return ubicaciones.sort(porNombre).map((u) => ({
    ...u,
    equipos: equiposUbi.get(u.id) ?? 0,
    lineas: stockUbi.get(u.id) ?? 0,
    tieneRemitos: conRemitos.has(u.id),
    lugares: lugares
      .filter((l) => l.ubicacion_id === u.id)
      .sort(porNombre)
      .map((l) => ({ ...l, equipos: equiposLugar.get(l.id) ?? 0, lineas: stockLugar.get(l.id) ?? 0 })),
  }));
}

// id vacío (null) = alta. `cambios` lleva solo los campos que se cargan o cambian.
export async function guardarUbicacion(id, cambios) {
  const { data, error } = await supabase.rpc("inv_admin_ubicacion_guardar", { p_id: id, p_cambios: cambios });
  if (error) throw error;
  return data;
}

export async function guardarLugar(id, cambios) {
  const { data, error } = await supabase.rpc("inv_admin_lugar_guardar", { p_id: id, p_cambios: cambios });
  if (error) throw error;
  return data;
}
