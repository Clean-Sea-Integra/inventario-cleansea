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

// Catálogo completo (también inactivos) con familia, subtipo, alias y lo que tiene cada artículo:
// equipos activos y líneas de stock con cantidad (para mostrar), y si tiene algún equipo o línea de
// stock de cualquier tipo (`conStock`: entonces el control y la unidad no se pueden cambiar).
export async function leerArticulos() {
  const [catalogo, familias, subtipos, alias, equipos, stock] = await Promise.all([
    leerTodo("inv_catalogo", "id, nombre, familia_id, subtipo_id, fabricante, modelo, capacidad, unidad_medida, control, "
      + "lleva_mantenimiento, frecuencia_mant_dias, activo, actualizado_en"),
    leerTodo("inv_familias", "id, nombre, prefijo, activo"),
    leerTodo("inv_subtipos", "id, familia_id, nombre, activo"),
    leerTodo("inv_alias", "id, articulo_id, alias"),
    leerTodo("inv_equipos", "id, articulo_id, activo"),
    leerTodo("inv_stock", "id, articulo_id, cantidad"),
  ]);
  const porNombre = (a, b) => a.nombre.localeCompare(b.nombre, "es");
  const familiaPorId = new Map(familias.map((f) => [f.id, f]));
  const subtipoPorId = new Map(subtipos.map((s) => [s.id, s]));
  const aliasDe = new Map();
  for (const a of alias) aliasDe.set(a.articulo_id, [...(aliasDe.get(a.articulo_id) ?? []), a]);
  const equiposDe = contar(equipos, "articulo_id");
  const equiposActivos = contar(equipos.filter((e) => e.activo), "articulo_id");
  const lineasDe = contar(stock, "articulo_id");
  const lineasConCantidad = contar(stock.filter((s) => s.cantidad > 0), "articulo_id");

  return {
    familias: [...familias].sort(porNombre),
    subtipos: [...subtipos].sort(porNombre),
    articulos: catalogo.sort(porNombre).map((a) => ({
      ...a,
      familia: familiaPorId.get(a.familia_id)?.nombre ?? "",
      subtipo: subtipoPorId.get(a.subtipo_id)?.nombre ?? "",
      alias: (aliasDe.get(a.id) ?? []).sort((x, y) => x.alias.localeCompare(y.alias, "es")),
      equipos: equiposActivos.get(a.id) ?? 0,
      lineas: lineasConCantidad.get(a.id) ?? 0,
      conStock: (equiposDe.get(a.id) ?? 0) + (lineasDe.get(a.id) ?? 0) > 0,
      // Con algún equipo (aunque esté de baja), la familia no se puede cambiar: sus códigos llevan el prefijo.
      conEquipos: (equiposDe.get(a.id) ?? 0) > 0,
      // Todos los equipos del artículo, también los dados de baja (para bloquear el prefijo de la familia).
      equiposTotal: equiposDe.get(a.id) ?? 0,
    })),
  };
}

export async function guardarArticulo(id, cambios) {
  const { data, error } = await supabase.rpc("inv_admin_articulo_guardar", { p_id: id, p_cambios: cambios });
  if (error) throw error;
  return data;
}

export async function agregarAlias(articuloId, alias) {
  const { data, error } = await supabase.rpc("inv_admin_alias_agregar", { p_articulo_id: articuloId, p_alias: alias });
  if (error) throw error;
  return data;
}

export async function quitarAlias(aliasId) {
  const { error } = await supabase.rpc("inv_admin_alias_quitar", { p_alias_id: aliasId });
  if (error) throw error;
}

// id vacío (null) = alta. `cambios` lleva solo los campos que se cargan o cambian.
export async function guardarFamilia(id, cambios) {
  const { data, error } = await supabase.rpc("inv_admin_familia_guardar", { p_id: id, p_cambios: cambios });
  if (error) throw error;
  return data;
}

// En el alta lleva familia_id; después, solo nombre y activo.
export async function guardarSubtipo(id, cambios) {
  const { data, error } = await supabase.rpc("inv_admin_subtipo_guardar", { p_id: id, p_cambios: cambios });
  if (error) throw error;
  return data;
}
