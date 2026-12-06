// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

import type { SourceHandoverOutcome } from '../../src/backup/restore-coordinator';
import { resolveMovedSource, waitForHandover } from '../../src/editor/source-move';

const TAKE_LIMIT_MS = 10000;

interface UriComponents {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
}

/** A value with only the Uri components, `with`, and `toString` that the function uses. */
function uri(changes: Partial<UriComponents>): vscode.Uri {
  const value: UriComponents = { scheme: 'file', authority: '', path: '/', query: '', fragment: '', ...changes };
  return {
    ...value,
    with: (next: Partial<UriComponents>) => uri({ ...value, ...next }),
    toString: () => JSON.stringify(value),
  } as unknown as vscode.Uri;
}

describe('finding where a source file went in a set of renames', () => {
  it('gives the new URI for the renamed file itself', () => {
    const moved = resolveMovedSource(uri({ path: '/notes/a.html' }), [
      { oldUri: uri({ path: '/notes/a.html' }), newUri: uri({ path: '/notes/b.html' }) },
    ]);

    expect(moved?.path).toBe('/notes/b.html');
  });

  it('keeps the path relative to a renamed folder for a file inside it', () => {
    const moved = resolveMovedSource(uri({ path: '/notes/drafts/a.html' }), [
      { oldUri: uri({ path: '/notes' }), newUri: uri({ path: '/archive/notes' }) },
    ]);

    expect(moved?.path).toBe('/archive/notes/drafts/a.html');
  });

  it('leaves a file in another folder whose name only starts with the renamed folder name', () => {
    const moved = resolveMovedSource(uri({ path: '/a/bc/x.html' }), [
      { oldUri: uri({ path: '/a/b' }), newUri: uri({ path: '/a/d' }) },
    ]);

    expect(moved).toBeUndefined();
  });

  it('leaves a file whose scheme or authority differs from the renamed one', () => {
    const moves = [{ oldUri: uri({ path: '/notes/a.html' }), newUri: uri({ path: '/notes/b.html' }) }];

    expect([
      resolveMovedSource(uri({ scheme: 'vscode-remote', path: '/notes/a.html' }), moves),
      resolveMovedSource(uri({ authority: 'server', path: '/notes/a.html' }), moves),
    ]).toEqual([undefined, undefined]);
  });
});

describe('waiting for the document of the moved file to settle the handover', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits past the limit for the outcome of a handover taken in time', async () => {
    let settle = (_outcome: SourceHandoverOutcome): void => undefined;
    const settled = new Promise<SourceHandoverOutcome>((resolve) => {
      settle = resolve;
    });
    const outcomes: SourceHandoverOutcome[] = [];
    void waitForHandover(Promise.resolve(), settled, TAKE_LIMIT_MS).then((outcome) => outcomes.push(outcome));

    await vi.advanceTimersByTimeAsync(TAKE_LIMIT_MS * 2);
    const outcomesPastTheLimit = [...outcomes];
    settle('connected');
    await vi.advanceTimersByTimeAsync(0);

    expect([outcomesPastTheLimit, outcomes]).toEqual([[], ['connected']]);
  });

  it('ends as not shown when nobody takes the handover in time', async () => {
    const outcomes: SourceHandoverOutcome[] = [];
    void waitForHandover(new Promise<void>(() => undefined), new Promise<SourceHandoverOutcome>(() => undefined), TAKE_LIMIT_MS)
      .then((outcome) => outcomes.push(outcome));

    await vi.advanceTimersByTimeAsync(TAKE_LIMIT_MS - 1);
    const outcomesBeforeTheLimit = [...outcomes];
    await vi.advanceTimersByTimeAsync(1);

    expect([outcomesBeforeTheLimit, outcomes]).toEqual([[], ['notShown']]);
  });
});
