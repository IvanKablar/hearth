import { useEffect, useState, type ComponentProps, type MouseEvent } from 'react';

/** A part of the current address; follows links, back and forward. */
function useLocation(part: 'pathname' | 'search'): string {
  const [value, setValue] = useState(window.location[part]);
  useEffect(() => {
    const update = () => setValue(window.location[part]);
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, [part]);
  return value;
}

export const usePath = () => useLocation('pathname');

/** What follows the `?`, e.g. the filter of a page. */
export const useQuery = () => new URLSearchParams(useLocation('search'));

export function navigate(path: string): void {
  window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

/** A link inside the app: changes the page without reloading; Ctrl/Cmd-click still opens a new tab. */
export function Link({ to, ...rest }: { to: string } & Omit<ComponentProps<'a'>, 'href' | 'onClick'>) {
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a {...rest} href={to} onClick={follow} />;
}
