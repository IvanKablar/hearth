import { describe, expect, it } from 'vitest';
import type { EvmCallFrame, EvmStep } from '../../core/index.ts';
import { dispatchTargets, instructionsOf, parseSourceMap, SourceLines, stepsByFrame } from './source-lines.ts';

// PUSH4 a9059cbb · EQ · PUSH1 0a · JUMPI · STOP · JUMPDEST (pc 10) · REVERT (pc 11)
const CODE = '0x63a9059cbb14600a57005bfd';
const SOURCE = '// Grüße\ncontract A {\n  function transfer() external {\n    revert();\n  }\n}\n';
const at = (text: string) => Buffer.from(SOURCE).indexOf(text);
// The dispatcher is the compiler's own code (-1); the jump target is the function, the last step its revert.
const MAP = `0:1:-1;;;;;${at('function')}:${at('}\n}') + 1 - at('function')}:0;${at('revert();')}:9`;
const lines = new SourceLines(CODE, MAP, { 0: 'src/A.sol' }, [{ path: 'src/A.sol', content: SOURCE }]);

const step = (pc: number, op = 'PUSH1', depth = 1): EvmStep => ({ pc, op, depth });
const frame = (calls: EvmCallFrame[] = [], error: string | null = null): EvmCallFrame => ({
  type: 'CALL', from: '0x01', to: '0x02', value: 0n, gasUsed: 1n, input: '0x', output: null, error, calls
});

describe('source maps', () => {
  it('repeats the fields an entry leaves out', () => {
    expect(parseSourceMap('1:2:0;;:5;7::-1')).toEqual([
      { start: 1, length: 2, file: 0 },
      { start: 1, length: 2, file: 0 },
      { start: 1, length: 5, file: 0 },
      { start: 7, length: 5, file: -1 }
    ]);
  });

  it('counts instructions with their push data, link placeholders included', () => {
    expect([...instructionsOf(CODE)]).toEqual([[0, 0], [5, 1], [6, 2], [8, 3], [9, 4], [10, 5], [11, 6]]);
    expect([...instructionsOf(`0x73__$${'a'.repeat(34)}$__5b`)]).toEqual([[0, 0], [21, 1]]);
  });

  it('finds where the dispatcher jumps for each selector', () => {
    expect([...dispatchTargets(CODE)]).toEqual([['0xa9059cbb', 10]]);
  });
});

describe('SourceLines', () => {
  it('gives the line of an instruction, counted in bytes, and none for code the compiler added', () => {
    expect(lines.at(11)).toEqual({ path: 'src/A.sol', line: 4 });
    expect(lines.at(0)).toBeNull();
    expect(lines.at(1)).toBeNull();
  });

  it('gives the line a function is defined at, only where its name stands', () => {
    expect(lines.ofFunction('0xA9059CBB', 'transfer')).toEqual({ path: 'src/A.sol', line: 3 });
    expect(lines.ofFunction('0xa9059cbb', 'approve')).toBeNull();
    expect(lines.ofFunction('0x095ea7b3', 'approve')).toBeNull();
  });

  it('takes the last step of a failed run that came from a file', () => {
    expect(lines.lastLineOf([step(0), step(10), step(11, 'REVERT')])).toEqual({ path: 'src/A.sol', line: 4 });
    expect(lines.lastLineOf([step(10), step(0)])).toEqual({ path: 'src/A.sol', line: 3 });
    expect(lines.lastLineOf([step(0)])).toBeNull();
  });
});

describe('stepsByFrame', () => {
  it('gives each frame its own steps, past a call that ran no code', () => {
    const inner = frame([], 'execution reverted');
    const trace = frame([frame(), inner], 'execution reverted');
    const steps = [step(0), step(2, 'CALL'), step(5, 'CALL'), step(0, 'PUSH1', 2), step(3, 'REVERT', 2), step(6, 'REVERT')];

    const byFrame = stepsByFrame(trace, steps);

    expect(byFrame.get(trace)).toEqual([step(0), step(2, 'CALL'), step(5, 'CALL'), step(6, 'REVERT')]);
    expect(byFrame.get(inner)).toEqual([step(0, 'PUSH1', 2), step(3, 'REVERT', 2)]);
    expect(byFrame.has(trace.calls[0]!)).toBe(false);
  });

  it('leaves the frames below out where the calls do not fit the steps', () => {
    const trace = frame([frame()]);
    const byFrame = stepsByFrame(trace, [step(2, 'CALL'), step(5, 'CALL'), step(0, 'STOP', 2)]);

    expect([...byFrame.keys()]).toEqual([trace]);
    expect(stepsByFrame(trace, []).size).toBe(0);
  });
});
