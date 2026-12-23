import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEMES } from '../web/src/themes.ts';

const STYLES = join(import.meta.dirname, '..', 'web', 'src', 'styles');
const filesIn = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesIn(join(directory, entry.name)) : [join(directory, entry.name)]
  );

/** The custom properties a theme file sets, by name. */
const valuesOf = (id: string) =>
  new Map([...readFileSync(join(STYLES, 'themes', `${id}.css`), 'utf8').matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]));

const channel = (hex: string) => {
  const value = parseInt(hex, 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = (color: string) => 0.2126 * channel(color.slice(1, 3)) + 0.7152 * channel(color.slice(3, 5)) + 0.0722 * channel(color.slice(5, 7));
const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
};

/** Text and what it stands on, as the components combine them. */
const READ = {
  '--ink': ['--ground', '--surface', '--surface-raised', '--action-soft', '--bad-soft', '--ok-soft'],
  '--muted': ['--ground', '--header-ground', '--surface', '--surface-raised', '--bad-soft', '--ok-soft'],
  '--link': ['--ground', '--surface', '--surface-raised', '--link-soft'],
  '--action-text': ['--ground', '--surface', '--action-soft'],
  '--on-action': ['--action', '--action-hover'],
  '--ok': ['--ground', '--surface', '--surface-raised', '--ok-soft'],
  '--bad': ['--ground', '--surface', '--surface-raised', '--bad-soft'],
  ...Object.fromEntries(['keyword', 'type', 'string', 'number', 'comment'].map((kind) => [`--code-${kind}`, ['--surface', '--action-soft']]))
};

describe('themes', () => {
  it('has one file per theme to choose from', () => {
    expect(readdirSync(join(STYLES, 'themes')).sort()).toEqual(THEMES.map((theme) => `${theme.id}.css`).sort());
  });

  it('sets the same values in every theme, so each can stand in for the other', () => {
    const [first, ...others] = THEMES.map((theme) => [...valuesOf(theme.id).keys()].sort());
    for (const names of others) expect(names).toEqual(first);
  });

  it.each(THEMES)('keeps text readable in $name', ({ id }) => {
    const values = valuesOf(id);
    const weak = Object.entries(READ).flatMap(([text, grounds]) =>
      grounds.filter((ground) => contrast(values.get(text)!, values.get(ground)!) < 4.5).map((ground) => `${text} on ${ground}`)
    );
    expect(weak).toEqual([]);
  });

  it('writes colours in the theme files only, and uses no value a theme does not set', () => {
    const known = new Set([...valuesOf(THEMES[0].id).keys(), ...readFileSync(join(STYLES, 'tokens.css'), 'utf8').match(/--[\w-]+(?=:)/g)!]);
    for (const file of filesIn(join(STYLES, '..')).filter((path) => path.endsWith('.css') && !path.includes('/themes/'))) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css.match(/#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(/gi), file).toBeNull();
      const own = new Set(css.match(/--[\w-]+(?=:)/g));
      const used = [...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!);
      expect(used.filter((name) => !known.has(name) && !own.has(name) && name !== '--share'), file).toEqual([]);
    }
  });
});
