import { useMemo, useState } from 'react';
import type { ContractSources } from './api.ts';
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

function FolderList({ folder, selected, main, onSelect }: { folder: Folder; selected: string; main: string; onSelect: (path: string) => void }) {
  return (
    <ul className={styles['tree']}>
      {folder.folders.map((sub) => (
        <li key={sub.path}>
          {/* Opened at first only on the way to the contract's own file; afterwards as the reader leaves it. */}
          <details open={main.startsWith(`${sub.path}/`) || undefined}>
            <summary>{sub.name}</summary>
            <FolderList folder={sub} selected={selected} main={main} onSelect={onSelect} />
          </details>
        </li>
      ))}
      {folder.files.map((path) => (
        <li key={path}>
          <button type="button" className={styles['file']} aria-current={path === selected ? 'true' : undefined} onClick={() => onSelect(path)}>
            <span>{path.split('/').at(-1)}</span>
            {path === main && <span className="tag">contract</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The sources of a verified contract: the files as a tree, the chosen one with line numbers and colours. */
export function SourceView({ sources }: { sources: ContractSources }) {
  const { files, main, missing } = sources;
  const [selected, setSelected] = useState(files.some((file) => file.path === main) ? main : (files[0]?.path ?? ''));
  const tree = useMemo(() => treeOf(files.map((file) => file.path)), [files]);
  const file = files.find((candidate) => candidate.path === selected);
  const lines = useMemo(() => (file ? highlight(file.content) : []), [file]);

  return (
    <>
      {file ? (
        <div className={styles['view']}>
          <nav className={styles['files']} aria-label="Source files">
            <FolderList folder={tree} selected={selected} main={main} onSelect={setSelected} />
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
                  <span key={index} id={`L${index + 1}`} className={styles['line']}>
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
