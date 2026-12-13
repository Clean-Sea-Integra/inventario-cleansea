// Lectura y escritura de Excel. Las librerías se cargan recién cuando se usan
// (importar / exportar), para que no pesen en el resto de la app.
// No importar 'read-excel-file' ni 'write-excel-file' desde ningún otro lado.

export async function leerHoja(archivo, hoja) {
  const { readSheet } = await import("read-excel-file/browser");
  return hoja ? readSheet(archivo, hoja) : readSheet(archivo);
}

export async function escribirExcel(datosHojas, opciones) {
  const { default: writeExcelFile } = await import("write-excel-file/browser");
  return writeExcelFile(datosHojas, opciones);
}

// Una celda leída, como el texto que espera la importación de la base.
// Una fecha de Excel pasa a AAAA-MM-DD (la librería la entrega a las 00:00 UTC);
// un texto como "31/12/2026" queda igual, y la base acepta las dos formas.
export function textoDeCelda(valor) {
  if (valor === null || valor === undefined) return "";
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? "" : valor.toISOString().slice(0, 10);
  return String(valor).trim();
}
