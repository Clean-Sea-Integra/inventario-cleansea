import { supabase } from "../lib/supabase";

// Clave única de un formulario abierto. Viaja con el guardado: si se repite, la base no lo carga otra vez.
export const claveNueva = () => crypto.randomUUID();

// Claves con un intento sin respuesta: no se sabe si se guardó.
const dudosas = new Set();

async function yaGuardado(clave) {
  const { data } = await supabase.from("inv_movimientos").select("id").eq("operacion", clave).limit(1);
  return Boolean(data?.length);
}

// Llama a una operación de la base y devuelve lo que responde. Sin `clave` no hay freno a repetidos.
export async function guardar(funcion, argumentos, clave) {
  const pedido = supabase.rpc(funcion, argumentos);
  if (clave) pedido.setHeader("x-inv-operacion", clave);
  const { data, error } = await pedido;
  if (!error) return data;

  if (clave) {
    // P0001 y 42501 son rechazos de la base; cualquier otro error deja la duda.
    if (!["P0001", "42501"].includes(error.code)) dudosas.add(clave);
    // Al repetir, otra regla puede saltar antes ("ya está en tránsito"): lo que importa es que se guardó.
    else if (error.hint === "operacion_repetida" || (dudosas.has(clave) && await yaGuardado(clave))) {
      error.message = "Esto ya se había guardado: no se cargó de nuevo. Cerrá este cuadro para ver cómo quedó.";
    }
  }
  throw error;
}
