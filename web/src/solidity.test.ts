import { describe, expect, it } from 'vitest';
import { highlight } from './solidity.ts';

describe('highlight', () => {
  it('tells keywords, types, numbers, strings and comments apart', () => {
    expect(highlight('uint256 constant LIMIT = 1e18; // most\nstring public name = "Vault";')).toEqual([
      [
        { kind: 'type', text: 'uint256' },
        { kind: 'plain', text: ' ' },
        { kind: 'keyword', text: 'constant' },
        { kind: 'plain', text: ' LIMIT = ' },
        { kind: 'number', text: '1e18' },
        { kind: 'plain', text: '; ' },
        { kind: 'comment', text: '// most' }
      ],
      [
        { kind: 'type', text: 'string' },
        { kind: 'plain', text: ' ' },
        { kind: 'keyword', text: 'public' },
        { kind: 'plain', text: ' name = ' },
        { kind: 'string', text: '"Vault"' },
        { kind: 'plain', text: ';' }
      ]
    ]);
  });

  it('splits a comment over several lines at the line ends and keeps empty lines', () => {
    expect(highlight('/** one\n\n two */\nx;\n')).toEqual([
      [{ kind: 'comment', text: '/** one' }],
      [],
      [{ kind: 'comment', text: ' two */' }],
      [{ kind: 'plain', text: 'x;' }]
    ]);
  });

  it('leaves words that only contain a keyword or type alone', () => {
    expect(highlight('uint256x returnsValue 0x1f')).toEqual([
      [
        { kind: 'plain', text: 'uint256x returnsValue ' },
        { kind: 'number', text: '0x1f' }
      ]
    ]);
  });
});
