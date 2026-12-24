import { afterEach, describe, expect, it, vi } from 'vitest';
import { getJson, postJson } from './api.ts';

const answer = (body: string, status: number, type: string) => vi.fn(async () => new Response(body, { status, headers: { 'content-type': type } }));

describe('getJson and postJson', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tells an error that is no JSON by its status and text', async () => {
    vi.stubGlobal('fetch', answer('Hearth does not answer to evil.example; see HEARTH_HOSTNAMES', 403, 'text/plain'));
    await expect(getJson('/api/chains')).rejects.toThrow('403: Hearth does not answer to evil.example');

    vi.stubGlobal('fetch', answer('<html><body><h1>502 Bad Gateway</h1></body></html>', 502, 'text/html'));
    await expect(postJson('/api/x', '{}')).rejects.toThrow('502: 502 Bad Gateway');
  });

  it('takes the error of a JSON answer, and the body of a good one', async () => {
    vi.stubGlobal('fetch', answer('{"error":"Block 9 not found"}', 404, 'application/json'));
    await expect(getJson('/api/chains/x/blocks/9')).rejects.toThrow('Block 9 not found');

    vi.stubGlobal('fetch', answer('[1,2]', 200, 'application/json; charset=utf-8'));
    expect(await getJson('/api/x')).toEqual([1, 2]);
  });
});
