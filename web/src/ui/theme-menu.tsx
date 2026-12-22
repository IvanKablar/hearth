import { useTheme } from '../theme.ts';
import { THEMES, type ThemeChoice, type ThemeId } from '../themes.ts';
import { ThemeIcon } from './icons.tsx';
import styles from './theme-menu.module.css';

function Sample({ themes }: { themes: readonly ThemeId[] }) {
  return (
    <span className={styles['sample']} aria-hidden="true">
      {themes.flatMap((theme) =>
        (themes.length > 1 ? ['ground', 'hot'] : ['ground', 'hot', 'cold']).map((part) => (
          <span key={theme + part} data-theme={theme} className={styles[part]} />
        ))
      )}
    </span>
  );
}

const CHOICES: readonly { id: ThemeChoice; name: string; note: string; themes: readonly ThemeId[] }[] = [
  { id: 'system', name: 'Like the system', note: '', themes: THEMES.slice(0, 2).map((theme) => theme.id) },
  ...THEMES.map(({ id, name, scheme }) => ({ id, name, note: scheme, themes: [id] }))
];

/** Chooses the theme; each one is shown in its own colours. */
export function ThemeMenu() {
  const [choice, choose] = useTheme();
  return (
    <>
      <button type="button" className={styles['open']} popoverTarget="theme-menu" title="Theme">
        <ThemeIcon size={18} />
        <span className="unseen">Theme</span>
      </button>
      <div id="theme-menu" popover="auto" className={styles['menu']} role="radiogroup" aria-label="Theme">
        {CHOICES.map(({ id, name, note, themes }) => (
          <label key={id} className={styles['choice']}>
            <input type="radio" name="theme" checked={choice === id} onChange={() => choose(id)} />
            <Sample themes={themes} />
            {name}
            {note && <span className="muted">{note}</span>}
          </label>
        ))}
      </div>
    </>
  );
}
