/**
 * Light or dark, chosen in the app and kept on this device, instead of
 * following the system setting. The choice is stored in localStorage and set
 * as <html data-theme="..."> before the first paint (see THEME_SCRIPT).
 */
export type Theme = "light" | "dark";

const KEY = "recall-theme";
const EVENT = "recall-theme-change";
/** Matches --bg in globals.css, for the phone's status bar. */
const BAR: Record<Theme, string> = { light: "#f2f2f7", dark: "#000000" };

export function currentTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    m.removeAttribute("media");
    m.content = BAR[theme];
  });
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // private mode: the choice lasts until the page is closed
  }
  window.dispatchEvent(new Event(EVENT));
}

export function subscribeTheme(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

/** Stand-in for matchMedia("(prefers-color-scheme: dark)") that follows the app's choice. */
export interface DarkQuery {
  readonly matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
}

export function darkQuery(): DarkQuery {
  return {
    get matches() {
      return currentTheme() === "dark";
    },
    addEventListener: (_type, listener) => window.addEventListener(EVENT, listener),
    removeEventListener: (_type, listener) => window.removeEventListener(EVENT, listener),
  };
}

/** Runs before the page paints. With no saved choice yet, starts from the system setting once. */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(KEY)});if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";var r=document.documentElement;r.dataset.theme=t;r.style.colorScheme=t;var c=t==="dark"?${JSON.stringify(BAR.dark)}:${JSON.stringify(BAR.light)};document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.removeAttribute("media");m.content=c})}catch(e){}})();`;
