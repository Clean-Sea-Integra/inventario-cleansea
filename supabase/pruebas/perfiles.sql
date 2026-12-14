-- =====================================================================
-- Perfiles de las cuentas de la base de pruebas. Solo en inventario-pruebas.
-- Antes hay que crear las 4 cuentas en Authentication → Users → Add user
-- (con "Auto Confirm User"). Se puede correr más de una vez.
-- =====================================================================
do $$
declare
  v_faltan text;
begin
  if to_regprocedure('public.inv_pruebas_resetear(text)') is null then
    raise exception 'Esta NO es la base de pruebas: no se cambió nada.';
  end if;
  select string_agg(x.email, ', ') into v_faltan
    from (values ('admin@inventario.test'), ('operador@inventario.test'),
                 ('receptor@inventario.test'), ('consulta@inventario.test')) as x (email)
   where not exists (select 1 from auth.users c where c.email = x.email);
  if v_faltan is not null then
    raise exception 'Faltan crear estas cuentas: %. No se cambió nada.', v_faltan;
  end if;

  insert into public.inv_perfiles (user_id, nombre, rol)
  select c.id, x.nombre, x.rol
    from (values ('admin@inventario.test',    'Prueba admin',    'admin'),
                 ('operador@inventario.test', 'Prueba operador', 'operador'),
                 ('receptor@inventario.test', 'Prueba receptor', 'receptor'),
                 ('consulta@inventario.test', 'Prueba consulta', 'consulta')) as x (email, nombre, rol)
    join auth.users c on c.email = x.email
  on conflict (user_id) do nothing;
end $$;

select c.email, p.nombre, p.rol, p.activo
  from public.inv_perfiles p join auth.users c on c.id = p.user_id
 order by p.rol;
