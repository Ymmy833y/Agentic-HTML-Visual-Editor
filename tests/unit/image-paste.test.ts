import { afterEach, describe, expect, it, vi } from 'vitest';

import { HOST_TO_VIEW_MESSAGE_TYPE, VIEW_TO_HOST_MESSAGE_TYPE } from '../../common/index';
import type { PastedImageInsertFailedMessage, PastedImageSaveRequestedMessage } from '../../common/index';
import { IMAGE_INSERT_EDIT_KIND } from '../../webview/editing/image-insert';
import type { ImageInsertPorts } from '../../webview/editing/image-insert';
import { ImagePaste, findPastedImage } from '../../webview/editing/image-paste';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

interface Harness {
  readonly imagePaste: ImagePaste;
  readonly insertPorts: ImageInsertPorts;
  readonly root: HTMLElement;
  /** The requests sent to the host, in the order sent. */
  readonly sent: PastedImageSaveRequestedMessage[];
  /** The insert failures sent to the host, in the order sent. */
  readonly failures: PastedImageInsertFailedMessage[];
  /** The diagnostic lines, in the order left. */
  readonly diagnostics: string[];
  /** The kinds of the edits the insertion ran, in the order run. */
  readonly edits: string[];
}

/**
 * Creates an image paste over an editing area with the caret after "a" in its one paragraph.
 *
 * @param failInsertFailure Whether sending an insert failure throws, as when no document is mounted.
 */
function createHarness(failInsertFailure = false): Harness {
  const sent: PastedImageSaveRequestedMessage[] = [];
  const failures: PastedImageInsertFailedMessage[] = [];
  const diagnostics: string[] = [];
  const edits: string[] = [];
  const root = document.createElement('div');
  root.innerHTML = '<p>ab</p>';
  document.body.append(root);
  const paragraph = root.querySelector('p');
  const text = paragraph?.firstChild;
  if (paragraph === null || text === null || text === undefined) {
    throw new Error('The editing area has no text to place the caret in.');
  }
  document.getSelection()?.collapse(text, 1);
  const insertPorts: ImageInsertPorts = {
    readEditorRoot: () => root,
    isComposing: () => false,
    isInputStopped: () => false,
    runCommandEdit: (kind, command) => {
      edits.push(kind);
      return command();
    },
    // The caret is collapsed in a paragraph, so there is nothing to delete and the paragraph is the target block.
    deleteRange: () => paragraph,
    reportDiagnostic: (detail) => diagnostics.push(detail),
    documentUri: '',
    resourceRootUri: '',
  };
  const imagePaste = new ImagePaste({
    sendRequest: (message) => sent.push(message),
    sendInsertFailure: (message) => {
      if (failInsertFailure) {
        throw new Error('No document is mounted.');
      }
      failures.push(message);
    },
    reportDiagnostic: (detail) => diagnostics.push(detail),
  });
  return { imagePaste, insertPorts, root, sent, failures, diagnostics, edits };
}

/**
 * Requests to save a PNG with insertion ports that report a composition in progress, and answers the request with
 * image.png once it is sent.
 *
 * @param harness The harness to request and answer through.
 */
async function answerWhileComposing(harness: Harness): Promise<void> {
  harness.imagePaste.request(
    { file: createPngFile(), imageType: 'image/png' },
    { ...harness.insertPorts, isComposing: () => true },
  );
  await vi.waitFor(() => {
    expect(harness.sent).toHaveLength(1);
  });
  harness.imagePaste.handleResponse({
    type: HOST_TO_VIEW_MESSAGE_TYPE.pastedImageSaveResponse,
    requestId: harness.sent[0]?.requestId ?? '',
    source: 'image.png',
  });
}

/** Creates a PNG file holding the eight bytes every PNG file starts with. */
function createPngFile(): File {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'image.png', { type: 'image/png' });
}

describe('finding the image to paste', () => {
  it('picks the PNG from files that are a BMP, a PNG and a JPEG in that order', () => {
    const bitmap = new File(['b'], 'a.bmp', { type: 'image/bmp' });
    const png = createPngFile();
    const jpeg = new File(['j'], 'a.jpg', { type: 'image/jpeg' });

    const image = findPastedImage([bitmap, png, jpeg]);

    expect([image?.file === png, image?.imageType]).toEqual([true, 'image/png']);
  });
});

describe('answering a pasted image save request', () => {
  it('inserts nothing and leaves one diagnostic line for a response with no pending request and for a second response', async () => {
    const harness = createHarness();
    harness.imagePaste.request({ file: createPngFile(), imageType: 'image/png' }, harness.insertPorts);
    await vi.waitFor(() => {
      expect(harness.sent).toHaveLength(1);
    });
    const requestId = harness.sent[0]?.requestId ?? '';
    const response = { type: HOST_TO_VIEW_MESSAGE_TYPE.pastedImageSaveResponse, requestId, source: 'image.png' } as const;

    harness.imagePaste.handleResponse({ ...response, requestId: `${requestId}-unknown` });
    const afterUnknown = { html: harness.root.innerHTML, diagnostics: harness.diagnostics.length };
    harness.imagePaste.handleResponse(response);
    harness.imagePaste.handleResponse(response);

    expect({
      afterUnknown,
      html: harness.root.innerHTML,
      edits: harness.edits,
      diagnostics: harness.diagnostics,
    }).toEqual({
      afterUnknown: { html: '<p>ab</p>', diagnostics: 1 },
      html: '<p>a<img src="image.png">b</p>',
      edits: [IMAGE_INSERT_EDIT_KIND],
      diagnostics: [expect.stringContaining(`${requestId}-unknown`), expect.stringContaining(requestId)],
    });
  });

  it('inserts nothing, sends one insert failure carrying image.png and leaves no diagnostic when composing at the response', async () => {
    const harness = createHarness();

    await answerWhileComposing(harness);

    expect({
      html: harness.root.innerHTML,
      edits: harness.edits,
      failures: harness.failures,
      diagnostics: harness.diagnostics,
    }).toEqual({
      html: '<p>ab</p>',
      edits: [],
      failures: [{ type: VIEW_TO_HOST_MESSAGE_TYPE.pastedImageInsertFailed, source: 'image.png' }],
      diagnostics: [],
    });
  });

  it('leaves one diagnostic line when the insert failure cannot be sent', async () => {
    const harness = createHarness(true);

    await answerWhileComposing(harness);

    expect({ html: harness.root.innerHTML, diagnostics: harness.diagnostics }).toEqual({
      html: '<p>ab</p>',
      diagnostics: [expect.stringContaining('image.png')],
    });
  });
});

describe('reading a pasted image', () => {
  it('sends no request and leaves one diagnostic line when the image file cannot be read', async () => {
    // A file that changed or went away after the copy cannot be read, and the reader reports an error instead.
    class UnreadableFileReader {
      result: string | null = null;
      error: DOMException | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;

      readAsDataURL(): void {
        setTimeout(() => {
          this.error = new DOMException('The file could not be read.', 'NotReadableError');
          this.onerror?.();
        }, 0);
      }
    }
    vi.stubGlobal('FileReader', UnreadableFileReader);
    const harness = createHarness();

    harness.imagePaste.request({ file: createPngFile(), imageType: 'image/png' }, harness.insertPorts);
    await vi.waitFor(() => {
      expect(harness.diagnostics).toHaveLength(1);
    });

    expect({ sent: harness.sent, diagnostics: harness.diagnostics }).toEqual({
      sent: [],
      diagnostics: [expect.stringContaining('The file could not be read.')],
    });
  });
});
