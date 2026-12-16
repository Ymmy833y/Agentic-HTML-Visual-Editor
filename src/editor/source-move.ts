import type * as vscode from 'vscode';

import type { SourceHandoverOutcome } from '../backup/restore-coordinator';

// setTimeout and clearTimeout are globals in both extension hosts, but this layer has no DOM types.
declare const setTimeout: (handler: () => void, timeoutMs: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;

/** One file or folder that VS Code renamed or moved, as its rename events report it. */
export interface SourceMove {
  readonly oldUri: vscode.Uri;
  readonly newUri: vscode.Uri;
}

/**
 * Finds where a source file went in a set of renames.
 *
 * A rename of the file itself moves it to the new URI. A rename of a folder moves every file inside it, which keeps its
 * path relative to that folder. As VS Code does for the text editor, the query and the fragment must match too, and a
 * folder only contains the paths that continue past a `/`.
 *
 * @param sourceUri The source file of an open document.
 * @param moves The renames VS Code reported, in its order.
 * @returns The new URI of the source file, or `undefined` if none of the renames moved it.
 */
export function resolveMovedSource(sourceUri: vscode.Uri, moves: readonly SourceMove[]): vscode.Uri | undefined {
  for (const { oldUri, newUri } of moves) {
    if (
      oldUri.scheme !== sourceUri.scheme
      || oldUri.authority !== sourceUri.authority
      || oldUri.query !== sourceUri.query
      || oldUri.fragment !== sourceUri.fragment
    ) {
      continue;
    }
    if (oldUri.path === sourceUri.path) {
      return newUri;
    }
    const folderPath = oldUri.path.endsWith('/') ? oldUri.path : `${oldUri.path}/`;
    if (sourceUri.path.startsWith(folderPath)) {
      const newFolderPath = newUri.path.endsWith('/') ? newUri.path : `${newUri.path}/`;
      return newUri.with({ path: newFolderPath + sourceUri.path.slice(folderPath.length) });
    }
  }
  return undefined;
}

/**
 * Waits until the document that opens the moved file takes the handover, and then until it settles the handover.
 *
 * Only the taking is limited, so that a new view that never asks for its document does not keep the old tab stopped.
 * The new document limits its own display and settles once the history is attached; a limit here would cut that short
 * and close the new tab while it is still attaching.
 *
 * @param taken Resolves once the new document has taken the handover.
 * @param settled Resolves with how the new document ended the handover.
 * @param takeLimitMs How long to wait for the handover to be taken.
 * @returns How the handover ended, or not shown when nobody took it in time.
 */
export async function waitForHandover(
  taken: Promise<void>,
  settled: Promise<SourceHandoverOutcome>,
  takeLimitMs: number,
): Promise<SourceHandoverOutcome> {
  let handle: unknown;
  const expired = new Promise<'expired'>((resolve) => {
    handle = setTimeout(() => resolve('expired'), takeLimitMs);
  });
  try {
    if ((await Promise.race([taken.then(() => 'taken' as const), expired])) === 'expired') {
      return 'notShown';
    }
  } finally {
    clearTimeout(handle);
  }
  return settled;
}
