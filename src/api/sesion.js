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

// El mismo que exige Supabase. Los otros módulos de Integra no tienen un mínimo propio.
export const LARGO_MINIMO_CLAVE = 6;

// La marca la pone docs/clave-temporal.sql y la borra cambiarClave.
export function tieneClaveTemporal(sesion) {
  return sesion?.user.user_metadata?.clave_temporal === true;
}

// Devuelve null si la cambió, o el mensaje de error para mostrar.
export async function cambiarClave(email, actual, nueva) {
  // Comprueba la contraseña actual volviendo a iniciar sesión. Así, además, la sesión es reciente
  // y Supabase no pide un código por mail ("Secure password change").
  const { error: errorActual } = await supabase.auth.signInWithPassword({ email, password: actual });
  if (errorActual) {
    if (errorActual.code === "invalid_credentials") return "La contraseña actual no es correcta.";
    return mensajeDeClave(errorActual);
  }
  // En un solo pedido: cambia la contraseña y borra la marca de temporal. Supabase cierra las otras sesiones.
  const { error } = await supabase.auth.updateUser({
    password: nueva,
    current_password: actual,
    data: { clave_temporal: null },
  });
  return error ? mensajeDeClave(error) : null;
}

function mensajeDeClave(error) {
  switch (error.code) {
    case "same_password":
      return "La contraseña nueva tiene que ser distinta de la actual.";
    case "weak_password":
      return error.reasons?.includes("pwned")
        ? "Esa contraseña apareció en filtraciones conocidas. Elegí otra."
        : "La contraseña nueva es muy débil. Probá con una más larga o con letras, números y símbolos.";
    case "over_request_rate_limit":
      return "Demasiados intentos seguidos. Esperá unos minutos y probá de nuevo.";
    default:
      return "No se pudo cambiar la contraseña. Verificá tu red e intentá nuevamente.";
  }
}

// Cierra la sesión solo en este navegador.
export function salir() {
  return supabase.auth.signOut({ scope: "local" });
}

// Nombre y rol con el que entra el usuario logueado. Devuelve null si no tiene acceso.
export async function leerPerfil() {
  const { data, error } = await supabase.rpc("inv_mi_perfil").maybeSingle();
  if (error) throw error;
  return data;
}
