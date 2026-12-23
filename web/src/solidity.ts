/** What a piece of Solidity source is, as the source view colours it. */
export type TokenKind = 'plain' | 'comment' | 'string' | 'number' | 'keyword' | 'type';

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
}

const KEYWORDS = new Set(
  (
    'pragma solidity import from as contract interface library abstract is function modifier event error struct enum ' +
    'mapping returns return if else for while do break continue new delete emit revert require assert using public ' +
    'private internal external view pure payable constant immutable override virtual memory storage calldata transient ' +
    'indexed anonymous unchecked try catch assembly let constructor fallback receive type this super true false ' +
    'wei gwei ether seconds minutes hours days weeks'
  ).split(' ')
);

const TYPE = /^(?:u?int\d*|bytes\d*|address|bool|string|byte|u?fixed[\dx]*)$/;

// Block comments, line comments, strings, numbers, words; everything between them is plain text.
const PIECES = /(\/\*[\s\S]*?(?:\*\/|$))|(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(\b0x[\da-fA-F_]+\b|\b\d[\d_]*(?:\.\d+)?(?:e\d+)?\b)|([A-Za-z_$][\w$]*)/g;

/**
 * The source as lines of coloured pieces. A comment over several lines is split at the line ends,
 * so every line can be shown on its own.
 */
export function highlight(source: string): Token[][] {
  const text = source.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const lines: Token[][] = [[]];
  const add = (kind: TokenKind, piece: string) => {
    piece.split('\n').forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (!part) return;
      const line = lines.at(-1)!;
      const last = line.at(-1);
      if (last && last.kind === kind) line[line.length - 1] = { kind, text: last.text + part };
      else line.push({ kind, text: part });
    });
  };
  let end = 0;
  for (const match of text.matchAll(PIECES)) {
    if (match.index > end) add('plain', text.slice(end, match.index));
    const [piece, block, line, string, number, word] = match;
    const kind: TokenKind =
      block || line ? 'comment' : string ? 'string' : number ? 'number' : word && KEYWORDS.has(word) ? 'keyword' : word && TYPE.test(word) ? 'type' : 'plain';
    add(kind, piece);
    end = match.index + piece.length;
  }
  if (end < text.length) add('plain', text.slice(end));
  return lines;
}
