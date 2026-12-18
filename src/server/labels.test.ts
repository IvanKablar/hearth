import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LabelFiles, nameOfKey, parseLabels } from './labels.ts';

const A = `0x${'A'.repeat(40)}`;
const B = `0x${'b'.repeat(40)}`;

describe('nameOfKey', () => {
  it('turns env keys into names and drops a trailing _ADDRESS', () => {
    expect(nameOfKey('PRICE_FEED')).toBe('Price feed');
    expect(nameOfKey('OWNER_ADDRESS')).toBe('Owner');
    expect(nameOfKey('STAKING_POOL')).toBe('Staking pool');
  });
});

describe('parseLabels', () => {
  it('reads KEY=0x… lines and ignores everything else', () => {
    const env = ['# deployment', `PRICE_FEED=${A}`, 'START_BLOCK=12', 'CHAIN_ID=31337', `export ALICE_ADDRESS="${B}"`, ''].join('\n');

    expect([...parseLabels(env, 'deploy-output.env')]).toEqual([[A.toLowerCase(), 'Price feed'], [B, 'Alice']]);
  });

  it('reads a JSON object of address → name and joins two names of one address', () => {
    expect(Object.fromEntries(parseLabels(JSON.stringify({ [A]: 'Treasury', [B]: ' ', nope: 'x' }), 'names.json'))).toEqual({
      [A.toLowerCase()]: 'Treasury'
    });
    expect([...parseLabels(`POOL=${B}\nSTAKING_POOL=${B}\nPOOL=${B}`, 'x.env')]).toEqual([[B, 'Pool / Staking pool']]);
    expect(() => parseLabels('[]', 'names.json')).toThrow('expected an object');
  });
});

describe('LabelFiles', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('merges the files, reads them again after a change and waits for a missing one', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hearth-labels-'));
    const env = join(dir, 'deployment.env');
    const json = join(dir, 'names.json');
    await writeFile(env, `OWNER_ADDRESS=${A}\n`);
    const files = new LabelFiles([env, json]);

    expect(await files.current()).toEqual({ [A.toLowerCase()]: 'Owner' });
    await writeFile(json, JSON.stringify({ [B]: 'Bob' }));
    expect(await files.current()).toEqual({ [A.toLowerCase()]: 'Owner', [B]: 'Bob' });
    await writeFile(env, `ALICE_ADDRESS=${A}\nX=1\n`);
    expect(await files.current()).toEqual({ [A.toLowerCase()]: 'Alice', [B]: 'Bob' });
  });
});
