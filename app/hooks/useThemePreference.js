"use client";

import { useEffect, useState } from "react";

const THEME_STORAGE_KEY = "portfolio-theme";

export default function useThemePreference() {
  const [theme, setTheme] = useState("dark");
  const [themeReady, setThemeReady] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    let savedTheme;
    try {
      savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    } catch {}
    const initialTheme =
      savedTheme === "dark" || savedTheme === "light"
        ? savedTheme
        : "dark";

    root.dataset.theme = initialTheme;
    setTheme(initialTheme);
    setThemeReady(true);
  }, []);

  useEffect(() => {
    if (!themeReady) return;

    const root = document.documentElement;
    root.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {}
  }, [theme, themeReady]);

  return { theme, setTheme };
}
