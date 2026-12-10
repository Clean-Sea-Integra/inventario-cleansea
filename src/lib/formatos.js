// Para buscar sin importar mayúsculas, acentos ni espacios de más.
export function normalizar(texto) {
  return (texto ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// "2026-12-07" → "07/12/2026"
export function fecha(iso) {
  return iso ? iso.split("-").reverse().join("/") : "";
}

const FECHA_HORA = new Intl.DateTimeFormat("es-AR", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

// Fecha y hora de la base (con zona) en hora local.
export function fechaHora(iso) {
  return iso ? FECHA_HORA.format(new Date(iso)) : "";
}

// Fecha de hoy en hora local, como "AAAA-MM-DD".
export function hoy() {
  const d = new Date();
  const dos = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

const NUMERO = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 });

export function numero(n) {
  return n === null || n === undefined ? "" : NUMERO.format(n);
}

// Cantidad de stock escrita → número, o null si no se entiende. Acepta coma o
// punto decimal; no acepta punto de miles ("1.000" se rechaza en vez de leerse
// como 1). En unidades ('u') solo enteros.
export function leerCantidad(texto, unidad) {
  const formato = unidad === "u" ? /^\d+$/ : /^\d+([.,]\d{1,2})?$/;
  const limpio = texto.trim();
  return formato.test(limpio) ? Number(limpio.replace(",", ".")) : null;
}

export const avisoCantidad = (unidad) => (unidad === "u"
  ? "Escribí un número entero, sin puntos."
  : "Escribí un número con hasta 2 decimales, sin punto de miles.");
