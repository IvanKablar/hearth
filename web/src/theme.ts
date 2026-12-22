import { useEffect, useState } from 'react';
import { isTheme, themeFor, type ThemeChoice } from './themes.ts';

const KEY = 'hearth-theme';

const prefersDark = () => window.matchMedia('(prefers-color-scheme: dark)');

export function savedChoice(): ThemeChoice {
  const saved = window.localStorage.getItem(KEY);
  return isTheme(saved) ? saved : 'system';
}

export function applyTheme(): void {
  document.documentElement.dataset['theme'] = themeFor(savedChoice(), prefersDark().matches);
}

/** The chosen theme and a way to change it. Follows the system and the other tabs. */
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [choice, setChoice] = useState(savedChoice);
  useEffect(() => {
    const update = () => {
      setChoice(savedChoice());
      applyTheme();
    };
    const system = prefersDark();
    system.addEventListener('change', update);
    window.addEventListener('storage', update);
    return () => {
      system.removeEventListener('change', update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return [
    choice,
    (next) => {
      if (next === 'system') window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, next);
      setChoice(next);
      applyTheme();
    }
  ];
}
