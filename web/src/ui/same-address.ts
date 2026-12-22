import { useEffect } from 'react';

const ATTRIBUTE = 'data-lit';

/** While the pointer or the focus is on an address, marks every other place on the page that shows it. */
export function useSameAddress(): void {
  useEffect(() => {
    let lit: Element[] = [];
    const mark = (event: Event) => {
      const address = event.target instanceof Element ? event.target.closest('[data-address]')?.getAttribute('data-address') : null;
      for (const element of lit) element.removeAttribute(ATTRIBUTE);
      const same = address ? [...document.querySelectorAll(`[data-address="${address}"]`)] : [];
      lit = same.length > 1 ? same : [];
      for (const element of lit) element.setAttribute(ATTRIBUTE, '');
    };
    document.addEventListener('pointerover', mark);
    document.addEventListener('focusin', mark);
    return () => {
      document.removeEventListener('pointerover', mark);
      document.removeEventListener('focusin', mark);
    };
  }, []);
}
