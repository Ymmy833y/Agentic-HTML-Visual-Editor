import { VIEW_TO_HOST_MESSAGE_TYPE } from '../../common/index';
import type { ImageFilePickRequestedMessage, ImageFilePickResponseMessage } from '../../common/index';

/**
 * What the host answered to one pick: the image file source, or the reason the picked file cannot be used. Both are
 * `null` when nothing was picked.
 */
export type ImageFilePick = Pick<ImageFilePickResponseMessage, 'source' | 'refusal'>;

/** The ports through which the image file picker reaches the host and leaves diagnostics. */
export interface ImageFilePickerPorts {
  /**
   * Sends an image file pick request to the host.
   *
   * @param message The request. Throws when it cannot be sent.
   */
  sendRequest(message: ImageFilePickRequestedMessage): void;

  /** Leaves one diagnostic line for maintainers. Not used to notify the user. */
  reportDiagnostic(detail: string): void;
}

// The answer for a pick that ends without a file.
const NOTHING_PICKED: ImageFilePick = { source: null, refusal: null };

/**
 * Image file picker: asks the host to let the user pick an image file, and hands the answer to the one who asked.
 *
 * One serves the whole view, the image dialogs opened from comment fields included, because the response comes through
 * the one host channel of the view.
 */
export class ImageFilePicker {
  // How each request waiting for its response is settled, by request ID.
  private readonly pending = new Map<string, (pick: ImageFilePick) => void>();

  private nextRequestNumber = 1;

  /**
   * @param ports The ports to the host and to the diagnostics.
   */
  constructor(private readonly ports: ImageFilePickerPorts) {}

  /**
   * Asks the host to let the user pick an image file.
   *
   * @returns Resolves with the host's answer, or with nothing picked when the request cannot be sent. Never rejects.
   */
  pick(): Promise<ImageFilePick> {
    const requestId = `imageFilePick-${String(this.nextRequestNumber)}`;
    this.nextRequestNumber += 1;
    return new Promise((resolve) => {
      this.pending.set(requestId, resolve);
      try {
        this.ports.sendRequest({ type: VIEW_TO_HOST_MESSAGE_TYPE.imageFilePickRequested, requestId });
      } catch (error) {
        this.pending.delete(requestId);
        this.ports.reportDiagnostic(`Could not ask the host to pick an image file: ${describeError(error)}`);
        resolve(NOTHING_PICKED);
      }
    });
  }

  /**
   * Hands the host's answer to the request it belongs to.
   *
   * @param message The response from the host.
   */
  handleResponse(message: ImageFilePickResponseMessage): void {
    const settle = this.pending.get(message.requestId);
    if (settle === undefined) {
      this.ports.reportDiagnostic(
        `Discarded an image file pick response with no pending request: ${message.requestId}`,
      );
      return;
    }
    this.pending.delete(message.requestId);
    settle({ source: message.source, refusal: message.refusal });
  }
}

/**
 * Formats a thrown value to fit in a one-line diagnostic.
 *
 * @param error The caught value.
 * @returns Text for the diagnostic.
 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
