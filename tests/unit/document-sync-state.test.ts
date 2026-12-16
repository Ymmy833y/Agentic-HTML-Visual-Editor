// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DocumentSyncState } from '../../src/save/document-sync-state';

const MOUNTED_TEXT = '<!DOCTYPE html>\n<html>\n<body>\n<p>a</p>\n</body>\n</html>\n';
const SAVED_TEXT = '<!DOCTYPE html>\n<html>\n<body>\n<p>ab</p>\n</body>\n</html>\n';
const EXTERNAL_TEXT = '<!DOCTYPE html>\n<html>\n<body>\n<p>external</p>\n</body>\n</html>\n';

describe('sync base initialization', () => {
  it('does not overwrite the sync base on the second initialization', () => {
    const state = new DocumentSyncState();
    state.initialize(MOUNTED_TEXT);

    state.initialize(EXTERNAL_TEXT);

    expect(state.syncBase).toBe(MOUNTED_TEXT);
  });
});

describe('common ancestor selection', () => {
  it('returns the save retry base instead of the sync base when one exists', () => {
    const state = new DocumentSyncState();
    state.initialize(MOUNTED_TEXT);

    state.beginSaveRetry(EXTERNAL_TEXT);

    expect(state.mergeBase).toBe(EXTERNAL_TEXT);
  });
});

describe('applying a save candidate to the view', () => {
  it('sets only the retry base without advancing the sync base after view application succeeds', () => {
    const state = new DocumentSyncState();
    state.initialize(MOUNTED_TEXT);

    state.beginSaveRetry(EXTERNAL_TEXT);

    expect([state.syncBase, state.saveRetryBase]).toEqual([MOUNTED_TEXT, EXTERNAL_TEXT]);
  });
});

describe('sync completion', () => {
  it('advances the sync base and clears the retry base and replacement-blocked flag', () => {
    const state = new DocumentSyncState();
    state.initialize(MOUNTED_TEXT);
    state.beginSaveRetry(EXTERNAL_TEXT);
    state.blockReplacement();

    state.completeSync(SAVED_TEXT);

    expect([state.syncBase, state.saveRetryBase, state.isReplacementBlocked]).toEqual([
      SAVED_TEXT,
      undefined,
      false,
    ]);
  });

  it('also clears the write reconcile when Revert completes', () => {
    const state = new DocumentSyncState();
    state.initialize(MOUNTED_TEXT);
    state.retainWriteReconcile(SAVED_TEXT, MOUNTED_TEXT);

    state.completeRevert(EXTERNAL_TEXT);

    expect([state.syncBase, state.writeReconcile]).toEqual([EXTERNAL_TEXT, undefined]);
  });
});

describe('writing back for the text buffer to reload', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps both texts, marks the write reconcile written back, and times it at the write-back', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const state = new DocumentSyncState();
    state.initialize(MOUNTED_TEXT);
    state.retainWriteReconcile(SAVED_TEXT, MOUNTED_TEXT);
    vi.setSystemTime(4000);

    state.markWrittenBack();

    expect(state.writeReconcile).toEqual({
      writtenBody: SAVED_TEXT,
      previousSource: MOUNTED_TEXT,
      writtenAt: 4000,
      writtenBack: true,
    });
  });
});

describe('merge base subscription', () => {
  it('notifies the actual mergeBase after each change from initialization, retry start, and sync completion, and does not notify an unchanged value', () => {
    const state = new DocumentSyncState();
    const notified: (string | undefined)[] = [];
    state.subscribeMergeBase((mergeBase) => notified.push(mergeBase));

    state.initialize(MOUNTED_TEXT);
    state.initialize(EXTERNAL_TEXT);
    state.beginSaveRetry(EXTERNAL_TEXT);
    state.beginSaveRetry(EXTERNAL_TEXT);
    state.completeSync(SAVED_TEXT);
    state.completeSync(SAVED_TEXT);

    expect(notified).toEqual([MOUNTED_TEXT, EXTERNAL_TEXT, SAVED_TEXT]);
  });
});

describe('replacement-blocked flag', () => {
  it('returns replacement eligibility to none when unblocked after blocking', () => {
    const state = new DocumentSyncState();
    state.blockReplacement();

    state.unblockReplacement();

    expect(state.isReplacementBlocked).toBe(false);
  });
});

describe('taking over the sync state of a renamed file', () => {
  it('copies the sync base, the write reconcile, the save retry base, and the replacement-blocked flag', () => {
    const source = new DocumentSyncState();
    source.initialize(MOUNTED_TEXT);
    source.retainWriteReconcile(SAVED_TEXT, MOUNTED_TEXT);
    source.beginSaveRetry(EXTERNAL_TEXT);
    source.blockReplacement();
    const state = new DocumentSyncState();

    state.adopt(source);

    expect([state.syncBase, state.writeReconcile, state.saveRetryBase, state.isReplacementBlocked])
      .toEqual([MOUNTED_TEXT, source.writeReconcile, EXTERNAL_TEXT, true]);
  });

  it('changes nothing once initialized', () => {
    const source = new DocumentSyncState();
    source.initialize(EXTERNAL_TEXT);
    source.blockReplacement();
    const state = new DocumentSyncState();
    state.initialize(MOUNTED_TEXT);

    state.adopt(source);

    expect([state.syncBase, state.isReplacementBlocked]).toEqual([MOUNTED_TEXT, false]);
  });
});
