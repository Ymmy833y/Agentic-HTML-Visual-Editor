import { VIEW_TO_HOST_MESSAGE_TYPE, isPastedImageType } from '../../common/index';
import type {
  PastedImageInsertFailedMessage,
  PastedImageSaveRequestedMessage,
  PastedImageSaveResponseMessage,
  PastedImageType,
} from '../../common/index';
import type { EditingSession } from './editing-session';
import { insertImage } from './image-insert';
import type { ImageInsertPorts } from './image-insert';
import { isFormattingExcluded } from './inline-format';
import type { InputRule } from './input-dispatcher';

/** An image file a paste carries, with its type narrowed to the types that can be saved. */
export interface PastedImage {
  /** The image file. */
  readonly file: Blob;
  /** The MIME type of the file. */
  readonly imageType: PastedImageType;
}

/** The ports through which image paste reaches the host and leaves diagnostics. */
export interface ImagePastePorts {
  /**
   * Sends a pasted image save request to the host.
   *
   * @param message The request.
   */
  sendRequest(message: PastedImageSaveRequestedMessage): void;

  /**
   * Tells the host that a saved image could not be inserted, so that the host tells the user.
   *
   * @param message The insert failure.
   */
  sendInsertFailure(message: PastedImageInsertFailedMessage): void;

  /** Leaves one diagnostic line for maintainers. Not used to notify the user. */
  reportDiagnostic(detail: string): void;
}

/**
 * Finds the image to paste among the files a paste carries.
 *
 * Only the first image of a type that can be saved is taken: one paste inserts one image.
 *
 * @param files The files the paste carries.
 * @returns The first image of a type that can be saved, or `undefined` when there is none.
 */
export function findPastedImage(files: ArrayLike<File>): PastedImage | undefined {
  for (const file of Array.from(files)) {
    const imageType = file.type;
    if (isPastedImageType(imageType)) {
      return { file, imageType };
    }
  }
  return undefined;
}

/**
 * Image paste: has the host save pasted images next to the document and inserts them when it answers.
 *
 * One serves the whole view, the comment fields included, because the response comes through the one host channel of
 * the view. Each request remembers the insertion ports of the editing area it was pasted into.
 */
export class ImagePaste {
  // The insertion ports of each request waiting for its response, by request ID.
  private readonly pending = new Map<string, ImageInsertPorts>();

  private nextRequestNumber = 1;

  /**
   * @param ports The ports to the host and to the diagnostics.
   */
  constructor(private readonly ports: ImagePastePorts) {}

  /**
   * Reads a pasted image and asks the host to save it.
   *
   * Input is not stopped while the image is read and saved: the image goes in where the selection is when the
   * response arrives, as a plain text paste goes in where the selection is when the clipboard has been read.
   *
   * @param image The image to save.
   * @param insertPorts The insertion ports of the editing area the image was pasted into.
   */
  request(image: PastedImage, insertPorts: ImageInsertPorts): void {
    const requestId = `pastedImage-${String(this.nextRequestNumber)}`;
    this.nextRequestNumber += 1;
    readBase64(image.file).then(
      (data) => {
        this.pending.set(requestId, insertPorts);
        try {
          this.ports.sendRequest({
            type: VIEW_TO_HOST_MESSAGE_TYPE.pastedImageSaveRequested,
            requestId,
            imageType: image.imageType,
            data,
          });
        } catch (error) {
          this.pending.delete(requestId);
          this.ports.reportDiagnostic(`Could not send the pasted image to be saved: ${describeError(error)}`);
        }
      },
      (error: unknown) => {
        this.ports.reportDiagnostic(`Could not read the pasted image, so it was not saved: ${describeError(error)}`);
      },
    );
  }

  /**
   * Inserts the saved image where the selection of its editing area is now.
   *
   * @param message The response from the host.
   */
  handleResponse(message: PastedImageSaveResponseMessage): void {
    const insertPorts = this.pending.get(message.requestId);
    if (insertPorts === undefined) {
      this.ports.reportDiagnostic(
        `Discarded a pasted image save response with no pending request: ${message.requestId}`,
      );
      return;
    }
    this.pending.delete(message.requestId);
    if (message.source === null) {
      // The host has already told the user that the image could not be saved.
      return;
    }
    if (insertImage(insertPorts, { source: message.source, alt: '', width: '', height: '' })) {
      return;
    }
    // The file stays even when the image cannot go in, for example while a save or a composition is in progress or
    // after the comment field was closed. Removing it could remove a file the user has already referred to elsewhere.
    // Nothing appeared for the paste even though the user may have made no mistake, so the host tells the user and
    // names the file.
    try {
      this.ports.sendInsertFailure({ type: VIEW_TO_HOST_MESSAGE_TYPE.pastedImageInsertFailed, source: message.source });
    } catch (error) {
      this.ports.reportDiagnostic(
        `Could not report that the saved pasted image was not inserted: ${message.source}: ${describeError(error)}`,
      );
    }
  }
}

/**
 * Creates the image paste rule for the paste input type.
 *
 * Takes the input only when the paste carries an image and neither an HTML form nor a text form, such as a screen
 * capture. A paste with either form keeps pasting it as before. Nothing is saved for a position where no image may go,
 * such as inside code; the built-in paste then finds no text and inserts nothing.
 *
 * @param imagePaste The image paste of the view.
 * @param insertPorts The insertion ports of the editing area the rule is registered for.
 * @returns The rule for the paste input type.
 */
export function createImagePasteRule(imagePaste: ImagePaste, insertPorts: ImageInsertPorts): InputRule {
  return ({ event, root, range }) => {
    const transfer = event.dataTransfer;
    if (transfer === null || transfer.getData('text/html') !== '' || transfer.getData('text/plain') !== '') {
      return 'pass';
    }
    const image = findPastedImage(transfer.files);
    if (image === undefined || isFormattingExcluded(range.startContainer, root)) {
      return 'pass';
    }
    imagePaste.request(image, insertPorts);
    // The tree does not change until the host answers, and then the insertion is an edit of its own.
    return 'consumed';
  };
}

/**
 * Adds the image paste rule to the paste input type of an editing session.
 *
 * Register it after the HTML paste rule. The rule is lost with the editing session on document replacement, so call
 * this on every mount.
 *
 * @param session The editing session.
 * @param imagePaste The image paste of the view.
 * @param insertPorts The insertion ports of the editing area of the session.
 */
export function registerImagePasteRule(
  session: Pick<EditingSession, 'registerRule'>,
  imagePaste: ImagePaste,
  insertPorts: ImageInsertPorts,
): void {
  session.registerRule('insertFromPaste', createImagePasteRule(imagePaste, insertPorts));
}

/**
 * Reads a file as base64.
 *
 * @param file The file to read.
 * @returns The bytes of the file as base64. Rejects when the file cannot be read.
 */
function readBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('The file was not read as a data URL.'));
        return;
      }
      // A data URL puts the base64 bytes after the first comma.
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('The file could not be read.'));
    };
    reader.readAsDataURL(file);
  });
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
