import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ToastProvider } from "./ui";
import "./fonts.css";
import "./styles.css";

const CHUNK_RELOAD_KEY = "glitchroute:chunk-reload";

function isChunkError(message: string): boolean {
  // The asset layer answers a missing hashed chunk with the SPA shell, so Chrome reports a MIME
  // mismatch rather than a 404. Both shapes mean the same thing: this tab predates a deploy.
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to load module script|MIME type of "text\/html"/i.test(
    message,
  );
}

// A deploy can replace hashed chunks under an already-open tab; reload once so the fresh manifest wins.
function recoverFromStaleChunk(message: string) {
  if (!isChunkError(message)) return;
  if (sessionStorage.getItem(CHUNK_RELOAD_KEY)) return;
  sessionStorage.setItem(CHUNK_RELOAD_KEY, "1");
  location.reload();
}

window.addEventListener("error", (event) => recoverFromStaleChunk(String(event.message ?? "")));
window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason as { message?: string } | string | undefined;
  recoverFromStaleChunk(typeof reason === "string" ? reason : String(reason?.message ?? ""));
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);

window.setTimeout(() => sessionStorage.removeItem(CHUNK_RELOAD_KEY), 10_000);
