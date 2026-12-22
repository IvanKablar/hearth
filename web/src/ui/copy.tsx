import { useEffect, useState } from 'react';
import styles from './copy.module.css';
import { CheckIcon, CopyIcon } from './icons.tsx';

/** Copies `text`. Left out where the browser forbids it: outside localhost it needs HTTPS. */
export function Copy({ text, what }: { text: string; what: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!window.isSecureContext) return null;
  return (
    <button
      type="button"
      className={copied ? `${styles['copy']} ${styles['done']}` : styles['copy']}
      title={copied ? 'Copied' : `Copy ${what}`}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => {})}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span className="unseen" role="status">
        {copied ? 'Copied' : ''}
      </span>
    </button>
  );
}
