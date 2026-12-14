import { useState } from "react";
import { ingresar } from "../../api/sesion";
import "./login.css";

// `vencida`: la sesión se cerró sin que la persona lo pidiera en esta pestaña.
export default function Login({ vencida }) {
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function enviar(e) {
    e.preventDefault();
    setEnviando(true);
    setError("");
    const mensaje = await ingresar(email.trim(), pass);
    // Si entró, App cambia de pantalla sola.
    if (mensaje) {
      setError(mensaje);
      setEnviando(false);
    }
  }

  return (
    <div className="lw">
      <div className="ll" />
      <div className="lo" />
      <div className="ls">
        <div className="lleft">
          <div className="lintegraWrap">
            <img src="/integralogo.png" alt="INTEGRA" className="lintegraImg" />
          </div>
          <div className="ldivider" />
          <div className="lcompany">
            <img src="/CS.png" alt="Clean Sea" className="lcompanyLogo" />
            <div className="lcompanyName">Clean Sea | Inventario</div>
          </div>
          <div className="lline" />
          <div className="lsub">
            Control de stock, movimientos y remitos de equipamiento de respuesta a derrames.
          </div>
        </div>
        <div className="lright">
          <form className="lcard" onSubmit={enviar}>
            <div className="lct">Acceso al sistema</div>
            <div className="lcs">Solo personal autorizado</div>
            {vencida && !error && (
              <div className="lerr" role="status">Tu sesión venció o se cerró. Ingresá de nuevo para seguir.</div>
            )}
            {error && <div className="lerr" role="alert">{error}</div>}
            <div className="lfg">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" autoComplete="username" value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="usuario@cleansea.com.ar" autoFocus />
            </div>
            <div className="lfg">
              <label htmlFor="password">Contraseña</label>
              <input id="password" type="password" autoComplete="current-password" value={pass}
                onChange={(e) => setPass(e.target.value)} placeholder="••••••••" />
            </div>
            <button type="submit" className="lbtn" disabled={enviando || !email || !pass}>
              {enviando ? "Ingresando..." : "Ingresar →"}
            </button>
            <div className="lfoot">Clean Sea · Inventario · Confidencial</div>
          </form>
        </div>
      </div>
    </div>
  );
}
