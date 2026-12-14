import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import ErrorGeneral from "./components/ErrorGeneral";
import { ENTORNO, supabase } from "./lib/supabase";
import "./styles/base.css";
import "./styles/tablas.css";

const FRANJAS = { pruebas: "Base de pruebas", real: "Base real" };

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    {FRANJAS[ENTORNO] && <div className={`franja-entorno ${ENTORNO}`}>{FRANJAS[ENTORNO]}</div>}
    {supabase ? (
      <ErrorGeneral>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ErrorGeneral>
    ) : (
      <main className="aviso">
        <h1>Falta configurar la conexión</h1>
        <p>La app no sabe a qué base conectarse. Avisale al administrador.</p>
        <p>Faltan VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY (en la computadora de desarrollo van en .env.local).</p>
      </main>
    )}
  </React.StrictMode>
);
