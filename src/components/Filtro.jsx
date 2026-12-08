// Desplegable de filtro. La primera opción ("todos") deja el filtro vacío.
export default function Filtro({ todos, valor, opciones, onChange, disabled }) {
  return (
    <select className="filtro" aria-label={todos} value={valor} disabled={disabled}
      onChange={(e) => onChange(e.target.value)}>
      <option value="">{todos}</option>
      {opciones.map((o) => (
        <option key={o.valor} value={o.valor}>{o.texto}</option>
      ))}
    </select>
  );
}
