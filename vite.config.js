import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BASE_PUBLICADA } from './src/lib/basePublicada.js'

// Freno para que la franja "Base de pruebas" o "Base real" diga siempre la verdad:
// compara la base elegida con la de .env.real.local. En Vercel no hay esos archivos.
function controlarEntorno(mode) {
  const elegida = loadEnv(mode, import.meta.dirname)
  if (mode === 'real' && elegida.VITE_ENTORNO !== 'real') {
    throw new Error('Falta .env.real.local, o no tiene VITE_ENTORNO=real.')
  }
  const real = loadEnv('real', import.meta.dirname)
  const misma = (a, b) => a && b && new URL(a).host === new URL(b).host
  if (elegida.VITE_ENTORNO !== 'real' && real.VITE_ENTORNO === 'real'
      && misma(elegida.VITE_SUPABASE_URL, real.VITE_SUPABASE_URL)) {
    throw new Error('.env.local apunta a la base REAL. Tiene que llevar los datos de inventario-pruebas.')
  }
}

// La app publicada lleva su base escrita en src/lib/basePublicada.js. Donde exista .env.real.local,
// se controla que las dos digan lo mismo antes de armarla.
function controlarPublicada() {
  if (!existsSync(join(import.meta.dirname, '.env.real.local'))) return
  const real = loadEnv('real', import.meta.dirname)
  if (real.VITE_SUPABASE_URL && new URL(real.VITE_SUPABASE_URL).host !== new URL(BASE_PUBLICADA.url).host) {
    throw new Error('La base de src/lib/basePublicada.js no es la de .env.real.local.')
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode, command }) => {
  if (command === 'build') controlarPublicada()
  else controlarEntorno(mode)
  return { plugins: [react()] }
})
