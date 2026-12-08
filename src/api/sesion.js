import { supabase } from "../lib/supabase";

// Devuelve null si entró, o el mensaje de error para mostrar.
export async function ingresar(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (!error) return null;
  if (error.code === "invalid_credentials") {
    return "Credenciales incorrectas. Verificá tu email y contraseña.";
  }
  if (error.code === "email_not_confirmed") {
    return "La cuenta todavía no está confirmada. Avisale al administrador.";
  }
  return "No se pudo ingresar. Verificá tu red e intentá nuevamente.";
}

// Cierra la sesión solo en este navegador.
export function salir() {
  return supabase.auth.signOut({ scope: "local" });
}

// Perfil del usuario logueado. Devuelve null si no tiene.
export async function leerPerfil(userId) {
  const { data, error } = await supabase
    .from("inv_perfiles")
    .select("nombre, rol")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}
