import { createClient } from '@supabase/supabase-js'
import { BASE_PUBLICADA } from './basePublicada'

// La app publicada usa siempre su base; en la computadora de desarrollo la eligen los archivos .env.
const PUBLICADA = import.meta.env.PROD
const SUPABASE_URL = PUBLICADA ? BASE_PUBLICADA.url : import.meta.env.VITE_SUPABASE_URL
const SUPABASE_ANON_KEY = PUBLICADA ? BASE_PUBLICADA.clave : import.meta.env.VITE_SUPABASE_ANON_KEY

// Se avisa cuando la base rechaza algo por permisos: puede que el rol haya cambiado con la app abierta.
export const SIN_PERMISO = 'inv:sin-permiso'
async function pedir(url, opciones) {
  const respuesta = await fetch(url, opciones)
  if (respuesta.status === 403 && String(url).includes('/rest/v1/')) window.dispatchEvent(new Event(SIN_PERMISO))
  return respuesta
}

// Sin los datos de conexión no hay cliente: main.jsx muestra un aviso en vez de la app.
export const supabase = SUPABASE_URL && SUPABASE_ANON_KEY
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { fetch: pedir } })
  : null

// 'pruebas' o 'real' en la computadora de desarrollo; vacío en la app publicada.
export const ENTORNO = PUBLICADA ? '' : import.meta.env.VITE_ENTORNO
