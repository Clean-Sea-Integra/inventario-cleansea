-- =====================================================================
-- Poner una contraseña temporal a una cuenta
-- Sirve para una cuenta nueva o para alguien que se olvidó la suya.
--
-- Cómo se usa (SQL Editor de Supabase, en el proyecto de esa cuenta):
--   1. Cambiá el mail de la línea marcada y corré todo.
--   2. El resultado muestra la contraseña UNA sola vez. Pasásela a la
--      persona en privado y no la guardes en ningún lado.
--   3. Al entrar, la app la obliga a elegir una propia.
-- Si el mail no existe, no cambia nada y lo dice. Si se corre de nuevo,
-- genera otra contraseña y la anterior deja de andar.
--
-- Qué cambia: la contraseña y la marca `clave_temporal` de esa cuenta, y
-- cierra sus sesiones (una ya abierta puede tardar hasta 1 hora en caer).
-- No toca su perfil ni su rol. Nunca escribir una contraseña en este archivo.
-- =====================================================================
with pedido as (
  select lower(trim('PONER-EL-MAIL-ACA')) as email   -- <<< cambiar solo esto
),
-- 12 caracteres al azar, sin los que se confunden (I, O, 0, 1), de a 4.
letras as materialized (
  select extensions.gen_random_bytes(12) as azar
),
nueva as materialized (
  select string_agg(
           case when n in (4, 8) then '-' else '' end
           || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', get_byte(azar, n) % 32 + 1, 1),
           '' order by n) as clave
    from letras cross join generate_series(0, 11) as n
),
cambio as (
  update auth.users u
     set encrypted_password = extensions.crypt(nueva.clave, extensions.gen_salt('bf', 10)),
         raw_user_meta_data = coalesce(u.raw_user_meta_data, '{}'::jsonb) || '{"clave_temporal": true}'::jsonb,
         updated_at = now()
    from pedido, nueva
   where lower(u.email) = pedido.email and not u.is_sso_user and u.deleted_at is null
  returning u.id, u.email
),
cierre as (
  delete from auth.sessions s using cambio where s.user_id = cambio.id
  returning s.id
)
select pedido.email as cuenta,
       case when cambio.id is null then 'No existe esa cuenta: no se cambió nada.'
            else nueva.clave end as contrasena_temporal,
       (select count(*) from cierre) as sesiones_cerradas
  from pedido cross join nueva left join cambio on true;
