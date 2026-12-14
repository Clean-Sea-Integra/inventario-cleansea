import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY

// Sin los datos de conexión no hay cliente: main.jsx muestra un aviso en vez de la app.
export const supabase = SUPABASE_URL && SUPABASE_ANON_KEY
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null

// 'pruebas' o 'real' en la computadora de desarrollo; vacío en la app publicada.
export const ENTORNO = import.meta.env.VITE_ENTORNO
