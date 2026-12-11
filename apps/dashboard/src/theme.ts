export type Theme = "light" | "dark";

const STORAGE_KEY = "gr-theme";
const PARAM = "ui";

const CANVAS: Record<Theme, string> = { light: "#f5f2e9", dark: "#0b0b09" };

/** `?ui=dark` or `?ui=light` pins the theme for that visit. Anything else is ignored. */
export function themeFromUrl(search = window.location.search): Theme | null {
  const value = new URLSearchParams(search).get(PARAM)?.toLowerCase();
  return value === "light" || value === "dark" ? value : null;
}

export function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function systemTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function initialTheme(): Theme {
  return themeFromUrl() ?? storedTheme() ?? systemTheme();
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = CANVAS[theme];
  document.querySelectorAll('meta[name="theme-color"]').forEach((node) => node.remove());
  document.head.appendChild(meta);
}

export function persistTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage can be blocked; the theme still applies for this session.
  }
}

/** A pinned theme follows the toggle, so the URL never disagrees with the page. */
export function pinThemeInUrl(theme: Theme) {
  const url = new URL(window.location.href);
  url.searchParams.set(PARAM, theme);
  window.history.replaceState(window.history.state, "", url);
}
