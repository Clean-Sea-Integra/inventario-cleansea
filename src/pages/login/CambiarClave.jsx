import { useState } from "react";
import { cambiarClave, LARGO_MINIMO_CLAVE, salir } from "../../api/sesion";
import Dialogo from "../../components/Dialogo";

// Con `obligatorio` (entró con una contraseña temporal) ocupa la pantalla y solo se puede cambiar o salir.
export default function CambiarClave({ email, obligatorio = false, onCerrar }) {
  const [actual, setActual] = useState("");
  const [nueva, setNueva] = useState("");
  const [repetida, setRepetida] = useState("");
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [listo, setListo] = useState(false);

  function problema() {
    if (nueva.length < LARGO_MINIMO_CLAVE) {
      return `La contraseña nueva tiene que tener al menos ${LARGO_MINIMO_CLAVE} caracteres.`;
    }
    // Supabase no acepta más de 72 bytes (los acentos ocupan dos).
    if (new TextEncoder().encode(nueva).length > 72) return "La contraseña nueva es demasiado larga.";
    if (nueva !== repetida) return "Las dos contraseñas nuevas no coinciden.";
    if (nueva === actual) return "La contraseña nueva tiene que ser distinta de la actual.";
    return "";
  }

  async function guardar(ev) {
    ev.preventDefault();
    if (guardando) return;
    const aviso = problema();
    setError(aviso);
    if (aviso) return;
    setGuardando(true);
    // En el cambio obligatorio, si sale bien, App cambia de pantalla sola.
    const mensaje = await cambiarClave(email, actual, nueva);
    setGuardando(false);
    if (mensaje) setError(mensaje);
    else setListo(true);
  }

  const formulario = (
    <form className="clave" onSubmit={guardar}>
      {obligatorio && (
        <p className="dialogo-nota">Entraste con una contraseña temporal. Para seguir, elegí una que sepas solo vos.</p>
      )}
      {/* Para que el navegador sepa de qué cuenta es la contraseña que guarda. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <label>
        {obligatorio ? "Contraseña temporal" : "Contraseña actual"}
        <input type="password" autoComplete="current-password" value={actual} required autoFocus
          onChange={(ev) => setActual(ev.target.value)} />
      </label>
      <label>
        Contraseña nueva (al menos {LARGO_MINIMO_CLAVE} caracteres)
        <input type="password" autoComplete="new-password" value={nueva} required
          onChange={(ev) => setNueva(ev.target.value)} />
      </label>
      <label>
        Repetí la contraseña nueva
        <input type="password" autoComplete="new-password" value={repetida} required
          onChange={(ev) => setRepetida(ev.target.value)} />
      </label>
      {error && <p className="dialogo-error" role="alert">{error}</p>}
      <div className="dialogo-botones">
        <button type="button" className="page-btn" onClick={obligatorio ? salir : onCerrar} disabled={guardando}>
          {obligatorio ? "Salir" : "Cancelar"}
        </button>
        <button type="submit" className="btn" disabled={guardando || !actual || !nueva || !repetida}>
          {guardando ? "Cambiando…" : "Cambiar contraseña"}
        </button>
      </div>
    </form>
  );

  if (obligatorio) {
    return (
      <main className="dialogo">
        <h1>Elegí tu contraseña</h1>
        {formulario}
      </main>
    );
  }
  return (
    <Dialogo titulo="Cambiar contraseña" fijo={guardando} onCerrar={onCerrar}>
      {listo ? (
        <>
          <p className="dialogo-nota" role="status">
            Listo, tu contraseña cambió. Si tenías la sesión abierta en otro dispositivo, ahí vas a tener que entrar de nuevo.
          </p>
          <div className="dialogo-botones">
            <button type="button" className="btn" onClick={onCerrar} autoFocus>Cerrar</button>
          </div>
        </>
      ) : formulario}
    </Dialogo>
  );
}
