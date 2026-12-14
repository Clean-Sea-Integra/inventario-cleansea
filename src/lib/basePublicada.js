// Base que usa siempre la app publicada, sin mirar las variables del servidor donde se arma.
// La clave publicable no es secreta: viaja en la app y la puede ver cualquiera. Los datos los
// protegen los permisos de la base (RLS). Acá nunca va la clave de servicio (sb_secret_ o service_role).
export const BASE_PUBLICADA = {
  url: "https://qrqplyjjxusrvlcqytta.supabase.co",
  clave: "sb_publishable_vZjC6M1v-BrPBU3153TTCw_3tcxGEkT",
};
