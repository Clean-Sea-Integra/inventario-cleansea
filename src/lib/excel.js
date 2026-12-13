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
