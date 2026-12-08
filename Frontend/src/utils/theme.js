const THEME_KEY = "bgv.theme";

export function getInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* ignore storage errors */
  }
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function applyTheme(theme) {
  const normalized = theme === "dark" ? "dark" : "light";
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = normalized;
    document.documentElement.style.colorScheme = normalized;
  }
  try {
    localStorage.setItem(THEME_KEY, normalized);
  } catch {
    /* ignore */
  }
  return normalized;
}
