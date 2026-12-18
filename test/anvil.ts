import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Starts an `anvil` of its own on 127.0.0.1 and waits until it listens. With port 0 Anvil picks a free
 * port itself and reports it, so tests running at the same time never meet on one port.
 */
export function startAnvil(port = 0, timeoutMs = 30000): Promise<{ process: ChildProcess; port: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn('anvil', ['--host', '127.0.0.1', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`anvil did not listen within ${timeoutMs} ms: ${output.slice(-400)}`));
    }, timeoutMs);
    const listening = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/Listening on 127\.0\.0\.1:(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      // Anvil logs every request from now on; keep reading so its pipe never fills up.
      child.stdout.off('data', listening);
      child.stdout.resume();
      resolve({ process: child, port: Number(match[1]) });
    };
    child.stdout.on('data', listening);
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`anvil exited with ${code}: ${output.slice(-400)}`));
    });
  });
}

export async function stopAnvil(anvil: ChildProcess): Promise<void> {
  if (anvil.exitCode !== null || anvil.signalCode !== null) return;
  await new Promise((resolve) => {
    anvil.once('exit', resolve);
    anvil.kill();
  });
}
