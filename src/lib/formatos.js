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
