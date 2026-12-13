import { supabase } from "../lib/supabase";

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
