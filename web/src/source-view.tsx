import { useEffect, useMemo, useState } from 'react';
import type { ContractSources, SourceLine } from './api.ts';
import { highlight } from './solidity.ts';
import styles from './source-view.module.css';
import { Copy } from './ui/copy.tsx';

interface Folder {
  readonly path: string;
  readonly name: string;
  readonly folders: Folder[];
  readonly files: string[];
}

/** Folders that hold nothing but one folder are shown as one, e.g. `npm/@openzeppelin/contracts@5.0.2`. */
function compact(folder: Folder): Folder {
  let shown = folder;
  while (shown.path && shown.files.length === 0 && shown.folders.length === 1) {
    const only = shown.folders[0]!;
    shown = { ...only, name: `${shown.name}/${only.name}` };
  }
  return { ...shown, folders: shown.folders.map(compact) };
}

function treeOf(paths: readonly string[]): Folder {
  const root: Folder = { path: '', name: '', folders: [], files: [] };
  for (const path of paths) {
    let folder = root;
    for (const part of path.split('/').slice(0, -1)) {
      const sub = folder.path ? `${folder.path}/${part}` : part;
      let next = folder.folders.find((candidate) => candidate.path === sub);
      if (!next) {
        next = { path: sub, name: part, folders: [], files: [] };
        folder.folders.push(next);
      }
      folder = next;
    }
    folder.files.push(path);
  }
  return compact(root);
}

function FolderList({ folder, selected, opened, onSelect }: { folder: Folder; selected: string; opened: string[]; onSelect: (path: string) => void }) {
  return (
    <ul className={styles['tree']}>
      {folder.folders.map((sub) => (
        <li key={sub.path}>
          {/* Opened at first only on the way to the files shown; afterwards as the reader leaves it. */}
          <details open={opened.some((path) => path.startsWith(`${sub.path}/`)) || undefined}>
            <summary>{sub.name}</summary>
            <FolderList folder={sub} selected={selected} opened={opened} onSelect={onSelect} />
          </details>
        </li>
      ))}
      {folder.files.map((path) => (
        <li key={path}>
          <button type="button" className={styles['file']} aria-current={path === selected ? 'true' : undefined} onClick={() => onSelect(path)}>
            <span>{path.split('/').at(-1)}</span>
            {path === opened[0] && <span className="tag">contract</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The sources of a verified contract: the files as a tree, the chosen one with line numbers and colours.
 * `focus` opens a file at a line and marks it, e.g. where a function is defined or a call reverted.
 */
export function SourceView({ sources, focus }: { sources: ContractSources; focus?: SourceLine | null }) {
  const { files, main, missing } = sources;
  const has = (path: string | undefined) => files.some((file) => file.path === path);
  const [selected, setSelected] = useState(has(focus?.path) ? focus!.path : has(main) ? main : (files[0]?.path ?? ''));
  const tree = useMemo(() => treeOf(files.map((file) => file.path)), [files]);
  const file = files.find((candidate) => candidate.path === selected);
  const lines = useMemo(() => (file ? highlight(file.content) : []), [file]);
  const marked = focus && focus.path === selected ? focus.line : null;

  useEffect(() => {
    if (focus && files.some((candidate) => candidate.path === focus.path)) setSelected(focus.path);
  }, [focus, files]);
  useEffect(() => {
    if (marked) document.getElementById(`L${marked}`)?.scrollIntoView({ block: 'center' });
  }, [marked, selected]);

  return (
    <>
      {file ? (
        <div className={styles['view']}>
          <nav className={styles['files']} aria-label="Source files">
            <FolderList folder={tree} selected={selected} opened={[main, ...(focus ? [focus.path] : [])]} onSelect={setSelected} />
          </nav>
          <div className={styles['code']}>
            <div className={styles['head']}>
              <span className="mono">{file.path}</span>
              <span className="muted">{lines.length} lines</span>
              <Copy text={file.content} what="file" />
            </div>
            <pre className={styles['lines']}>
              <code>
                {lines.map((tokens, index) => (
                  <span key={index} id={`L${index + 1}`} className={index + 1 === marked ? `${styles['line']} ${styles['marked']}` : styles['line']}>
                    <span className={styles['gutter']} aria-hidden="true">
                      {index + 1}
                    </span>
                    {tokens.map((token, at) => (token.kind === 'plain' ? token.text : <span key={at} className={styles[token.kind]}>{token.text}</span>))}
                  </span>
                ))}
              </code>
            </pre>
          </div>
        </div>
      ) : (
        <p className="muted">The build left no sources to show.</p>
      )}
      {missing.length > 0 && (
        <div className={styles['missing']}>
          <p className="muted">Not shown:</p>
          <ul>
            {missing.map((item) => (
              <li key={item.path}>
                <span className="mono">{item.path}</span> <span className="muted">({item.reason})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
