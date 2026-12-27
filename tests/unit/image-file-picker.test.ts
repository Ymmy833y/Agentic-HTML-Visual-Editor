import { describe, expect, it } from 'vitest';

import { HOST_TO_VIEW_MESSAGE_TYPE } from '../../common/index';
import type { ImageFilePickRequestedMessage, ImageFilePickResponseMessage } from '../../common/index';
import { ImageFilePicker } from '../../webview/ui/image-file-picker';

const PENDING = 'not settled yet';

interface Harness {
  readonly picker: ImageFilePicker;
  /** The requests sent to the host, in the order sent. */
  readonly sent: ImageFilePickRequestedMessage[];
  /** The diagnostic lines, in the order left. */
  readonly diagnostics: string[];
  /** Makes every later request fail to be sent, as when no document is mounted. */
  failSending(): void;
}

/** Creates an image file picker that records its requests and diagnostics. */
function createHarness(): Harness {
  const sent: ImageFilePickRequestedMessage[] = [];
  const diagnostics: string[] = [];
  let failing = false;
  const picker = new ImageFilePicker({
    sendRequest: (message) => {
      if (failing) {
        throw new Error('No document is mounted.');
      }
      sent.push(message);
    },
    reportDiagnostic: (detail) => diagnostics.push(detail),
  });
  return {
    picker,
    sent,
    diagnostics,
    failSending: () => {
      failing = true;
    },
  };
}

/**
 * Builds a response of the host.
 *
 * @param requestId The request ID it answers.
 * @param answer The source and the refusal it carries.
 * @returns The response.
 */
function respond(
  requestId: string,
  answer: Pick<ImageFilePickResponseMessage, 'source' | 'refusal'>,
): ImageFilePickResponseMessage {
  return { type: HOST_TO_VIEW_MESSAGE_TYPE.imageFilePickResponse, requestId, ...answer };
}

/** Confirms that the result has not settled yet by racing it against an already resolved value. */
async function settleOrPending(result: Promise<unknown>): Promise<unknown> {
  return Promise.race([result, Promise.resolve(PENDING)]);
}

describe('picking an image file through the host', () => {
  it('sends one request with its own request ID for each pick and settles only the pick a response names', async () => {
    const harness = createHarness();
    const first = harness.picker.pick();
    const second = harness.picker.pick();

    harness.picker.handleResponse(respond('imageFilePick-2', { source: 'img/b.png', refusal: null }));

    expect([
      harness.sent,
      await second,
      await settleOrPending(first),
      harness.diagnostics,
    ]).toEqual([
      [
        { type: 'imageFilePickRequested', requestId: 'imageFilePick-1' },
        { type: 'imageFilePickRequested', requestId: 'imageFilePick-2' },
      ],
      { source: 'img/b.png', refusal: null },
      PENDING,
      [],
    ]);
  });

  it('drops a response with no pending request and a second response with one diagnostic line each, and settles a pick that cannot be sent as nothing picked with one diagnostic line', async () => {
    const harness = createHarness();
    const pick = harness.picker.pick();
    const response = respond('imageFilePick-1', { source: null, refusal: 'notImage' });

    harness.picker.handleResponse(respond('imageFilePick-9', { source: 'x.png', refusal: null }));
    harness.picker.handleResponse(response);
    harness.picker.handleResponse(response);
    harness.failSending();
    const unsent = await harness.picker.pick();

    expect([await pick, unsent, harness.diagnostics]).toEqual([
      { source: null, refusal: 'notImage' },
      { source: null, refusal: null },
      [
        expect.stringContaining('imageFilePick-9'),
        expect.stringContaining('imageFilePick-1'),
        expect.stringContaining('No document is mounted.'),
      ],
    ]);
  });
});
