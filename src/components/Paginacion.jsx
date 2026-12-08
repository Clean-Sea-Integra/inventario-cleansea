export default function Paginacion({ pagina, paginas, onCambiar }) {
  return (
    <div className="paginacion">
      <button className="page-btn" disabled={pagina <= 1} onClick={() => onCambiar(pagina - 1)}>← Anterior</button>
      <span>Página {pagina} de {paginas}</span>
      <button className="page-btn" disabled={pagina >= paginas} onClick={() => onCambiar(pagina + 1)}>Siguiente →</button>
    </div>
  );
}
