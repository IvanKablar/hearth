import type { EvmCallFrame, EvmSourceLine, EvmStep } from '../../core/index.ts';

/** Where solc says an instruction came from: a byte range in a source file, -1 for code it added itself. */
export interface SourceRange {
  readonly start: number;
  readonly length: number;
  readonly file: number;
}

/**
 * solc's source map: one `start:length:file:jump:modifier` entry per instruction, separated by `;`.
 * An empty field repeats the one before.
 */
export function parseSourceMap(map: string): SourceRange[] {
  const ranges: SourceRange[] = [];
  let last: SourceRange = { start: 0, length: 0, file: -1 };
  for (const entry of map.split(';')) {
    const [start, length, file] = entry.split(':');
    last = {
      start: start ? Number(start) : last.start,
      length: length ? Number(length) : last.length,
      file: file ? Number(file) : last.file
    };
    ranges.push(last);
  }
  return ranges;
}

/** The code's bytes; link placeholders (`__$…$__`) read as zeros, they only ever stand in push data. */
function bytesOf(code: string): Uint8Array {
  const hex = (code.startsWith('0x') ? code.slice(2) : code).replace(/[^0-9a-fA-F]/g, '0');
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

/** Width of an instruction: PUSH1 to PUSH32 carry 1 to 32 bytes of data. */
const widthOf = (op: number) => 1 + (op >= 0x60 && op <= 0x7f ? op - 0x5f : 0);

/** The index of each instruction by its position in the code, as the source map counts them. */
export function instructionsOf(code: string): Map<number, number> {
  const bytes = bytesOf(code);
  const indexes = new Map<number, number>();
  for (let pc = 0, index = 0; pc < bytes.length; pc += widthOf(bytes[pc]!), index++) indexes.set(pc, index);
  return indexes;
}

/**
 * Where the dispatcher jumps for each function, by selector: it compares the selector of the call with
 * each of its own in `PUSH4 <selector> EQ PUSH <target> JUMPI`.
 */
export function dispatchTargets(code: string): Map<string, number> {
  const bytes = bytesOf(code);
  const steps: { op: number; data: string }[] = [];
  for (let pc = 0; pc < bytes.length; pc += widthOf(bytes[pc]!)) {
    const op = bytes[pc]!;
    const data = Array.from(bytes.subarray(pc + 1, pc + widthOf(op)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    steps.push({ op, data });
  }
  const targets = new Map<string, number>();
  for (let i = 0; i + 3 < steps.length; i++) {
    const [push, eq, target, jump] = [steps[i]!, steps[i + 1]!, steps[i + 2]!, steps[i + 3]!];
    if (push.op !== 0x63 || eq.op !== 0x14 || target.op < 0x60 || target.op > 0x7f || jump.op !== 0x57) continue;
    const selector = `0x${push.data}`;
    if (!targets.has(selector)) targets.set(selector, parseInt(target.data, 16));
  }
  return targets;
}

/** Lines of a file by byte offset, as source maps count: in UTF-8 bytes, not characters. */
class LineIndex {
  private readonly starts: number[] = [0];
  readonly bytes: Buffer;

  constructor(content: string) {
    this.bytes = Buffer.from(content, 'utf8');
    for (let i = 0; i < this.bytes.length; i++) if (this.bytes[i] === 0x0a) this.starts.push(i + 1);
  }

  lineAt(offset: number): number {
    let [low, high] = [0, this.starts.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.starts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }
}

/** The source lines of a contract's deployed code, from its source map and the files it was built from. */
export class SourceLines {
  private readonly ranges: SourceRange[];
  private readonly instructions: Map<number, number>;
  private readonly targets: Map<string, number>;
  private readonly paths: Readonly<Record<number, string>>;
  private readonly files = new Map<string, LineIndex>();

  constructor(code: string, sourceMap: string, paths: Readonly<Record<number, string>>, files: readonly { path: string; content: string }[]) {
    this.ranges = parseSourceMap(sourceMap);
    this.instructions = instructionsOf(code);
    this.targets = dispatchTargets(code);
    this.paths = paths;
    for (const file of files) this.files.set(file.path, new LineIndex(file.content));
  }

  /** The range of the instruction at `pc` in a file at hand; null for code the compiler added. */
  private rangeAt(pc: number): { path: string; file: LineIndex; range: SourceRange } | null {
    const index = this.instructions.get(pc);
    const range = index === undefined ? undefined : this.ranges[index];
    const path = range ? this.paths[range.file] : undefined;
    const file = path ? this.files.get(path) : undefined;
    return range && path && file && range.start + range.length <= file.bytes.length ? { path, file, range } : null;
  }

  /** The line the instruction at `pc` was compiled from. */
  at(pc: number): EvmSourceLine | null {
    const found = this.rangeAt(pc);
    return found ? { path: found.path, line: found.file.lineAt(found.range.start) } : null;
  }

  /**
   * Where a function is defined: the dispatcher's target maps to the function, or to the public variable
   * whose getter it is. The name must appear there; otherwise the source map does not belong to these files.
   */
  ofFunction(selector: string, name: string): EvmSourceLine | null {
    const target = this.targets.get(selector.toLowerCase());
    const found = target === undefined ? null : this.rangeAt(target);
    if (!found) return null;
    const { start, length } = found.range;
    const text = found.file.bytes.subarray(start, start + length).toString('utf8');
    const word = new RegExp(`(^|[^\\w$])${name.replace(/[$]/g, '\\$')}($|[^\\w$])`);
    return word.test(text) ? { path: found.path, line: found.file.lineAt(start) } : null;
  }

  /** The line a failed run of this code stopped at: its last step that came from a file at hand. */
  lastLineOf(steps: readonly EvmStep[]): EvmSourceLine | null {
    for (let i = steps.length - 1; i >= 0; i--) {
      const line = this.at(steps[i]!.pc);
      if (line) return line;
    }
    return null;
  }
}

const CALLS = new Set(['CALL', 'CALLCODE', 'DELEGATECALL', 'STATICCALL', 'CREATE', 'CREATE2']);

interface StepFrame {
  /** The steps at this frame's own depth. */
  readonly steps: EvmStep[];
  readonly children: StepFrame[];
  /** Index of the parent's step that called this frame. */
  readonly calledAt: number;
}

function stepTree(steps: readonly EvmStep[]): StepFrame {
  const root: StepFrame = { steps: [], children: [], calledAt: -1 };
  const open = [root];
  const base = steps[0]?.depth ?? 1;
  for (const step of steps) {
    const depth = step.depth - base + 1;
    while (open.length > depth) open.pop();
    while (open.length < depth) {
      const parent = open.at(-1)!;
      const child: StepFrame = { steps: [], children: [], calledAt: parent.steps.length - 1 };
      parent.children.push(child);
      open.push(child);
    }
    open.at(-1)!.steps.push(step);
  }
  return root;
}

/**
 * The opcode steps of each frame of a call tree, its own steps only. A frame's calls follow its call
 * instructions in order; a call that ran no code (to an account without code) has no steps. Where the
 * number of calls differs from the call instructions, e.g. when the steps come from another run, the
 * frames below are left out.
 */
export function stepsByFrame(trace: EvmCallFrame, steps: readonly EvmStep[]): Map<EvmCallFrame, readonly EvmStep[]> {
  const byFrame = new Map<EvmCallFrame, readonly EvmStep[]>();
  const match = (frame: EvmCallFrame, stepFrame: StepFrame) => {
    byFrame.set(frame, stepFrame.steps);
    const callSteps = stepFrame.steps.flatMap((step, index) => (CALLS.has(step.op) ? [index] : []));
    if (callSteps.length !== frame.calls.length) return;
    let next = 0;
    callSteps.forEach((index, i) => {
      const child = stepFrame.children[next];
      if (child?.calledAt !== index) return;
      next++;
      match(frame.calls[i]!, child);
    });
  };
  if (steps.length > 0) match(trace, stepTree(steps));
  return byFrame;
}
