# Inventario Clean Sea

Módulo de inventario de equipos de respuesta a derrames de Clean Sea, parte de la plataforma Integra.
Controla equipos (con código CS-XXX-NNNN), stock, remitos entre ubicaciones, mantenimiento e historial de movimientos.

Hecho con React + Vite, Supabase (base, login y permisos) y Vercel (publicación).

## Cómo correrlo

```
npm install
npm run dev        # contra la base de pruebas (usa .env.local)
npm run dev:real   # contra la base real (usa .env.real.local)
npm run build      # genera la carpeta dist, siempre contra la base publicada
npm run lint
```

Requiere Node 26 (`engines` en `package.json`).

## Variables de entorno

Solo para la computadora de desarrollo. Van en `.env.local` / `.env.real.local`, que no se suben al repositorio:

- `VITE_SUPABASE_URL`: dirección del proyecto de Supabase.
- `VITE_SUPABASE_ANON_KEY`: clave pública (anon) del proyecto. Nunca la de servicio.
- `VITE_ENTORNO`: `pruebas` o `real`; muestra una franja de aviso.

La app publicada no usa estas variables: su base está escrita en `src/lib/basePublicada.js`.

## Base de datos

Todos los cambios están como archivos numerados en `supabase/migrations/`, con comentarios en castellano.
La app no escribe directo en las tablas: llama a funciones del servidor que validan permisos y registran el movimiento.

## Enlaces del sistema anterior

Los enlaces `/confirmar/<token>` de la versión anterior ya no funcionan; la app muestra un aviso que lleva al inventario.
