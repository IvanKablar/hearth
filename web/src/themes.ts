/**
 * The themes to choose from. A new one is a file in styles/themes that sets the same colours for
 * `[data-theme='<id>']`, an import in styles/index.css and an entry here; components stay as they are.
 */
export const THEMES = [
  { id: 'forge', name: 'Forge', scheme: 'dark' },
  { id: 'ash', name: 'Ash', scheme: 'light' }
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];
export type ThemeChoice = ThemeId | 'system';

export const isTheme = (value: string | null): value is ThemeId => THEMES.some((theme) => theme.id === value);

/** The theme to show: the chosen one, or the first that fits what the system prefers. */
export function themeFor(choice: string | null, prefersDark: boolean): ThemeId {
  if (isTheme(choice)) return choice;
  return THEMES.find((theme) => theme.scheme === (prefersDark ? 'dark' : 'light'))!.id;
}
