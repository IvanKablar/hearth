import { useEffect, useState } from 'react';
import styles from './section-nav.module.css';

export interface PageSection {
  readonly id: string;
  readonly name: string;
}

/** Links to the sections of a long page, always in reach; marks the one being read. */
export function SectionNav({ sections }: { sections: readonly PageSection[] }) {
  const [current, setCurrent] = useState('');
  const ids = sections.map((section) => section.id).join(' ');

  useEffect(() => {
    const update = () => {
      // The last section whose heading has passed the upper third; at the very bottom the last one.
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      const passed = ids.split(' ').filter((id) => {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        return top !== undefined && (atEnd || top < window.innerHeight / 3);
      });
      setCurrent(window.scrollY > 0 ? (passed.at(-1) ?? '') : '');
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, [ids]);

  if (sections.length < 2) return null;
  return (
    <nav className={styles['nav']} aria-label="Sections">
      {sections.map(({ id, name }) => (
        <a key={id} href={`#${id}`} aria-current={current === id ? 'location' : undefined}>
          {name}
        </a>
      ))}
    </nav>
  );
}
