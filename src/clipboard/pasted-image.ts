import type * as vscode from 'vscode';

import { PASTED_IMAGE_EXTENSIONS } from '../../common/index';
import type { PastedImageType } from '../../common/index';
import type { ErrorReporter } from '../diagnostics/error-reporter';

// atob is global in both extension hosts, but this layer has no DOM types. Declare only the part used here, because
// Buffer does not exist in the web extension host.
declare function atob(data: string): string;

/** The name a pasted image file starts from. A number is added to it while the name is taken. */
const PASTED_IMAGE_BASE_NAME = 'image';

// Matches every name the saver gives: the base name, then a number from 1 when the plain name is taken, then the
// extension of a pasted image type. The extensions come from a fixed set and therefore contain no regular-expression
// metacharacters.
const PASTED_IMAGE_NAME_PATTERN = new RegExp(
  `^${PASTED_IMAGE_BASE_NAME}(?:-[1-9][0-9]*)?\\.(?:${Object.values(PASTED_IMAGE_EXTENSIONS).join('|')})$`,
);

/**
 * Ports the pasted image saver uses to look into and write the document's folder.
 *
 * Holds no bindings to the VS Code API, so that taken names and failed writes can be verified without launching VS
 * Code.
 */
export interface PastedImagePorts {
  /**
   * Tells whether anything exists at a location.
   *
   * @param uri The location to look at.
   * @returns Resolves with whether something exists there; rejects when that cannot be told.
   */
  exists(uri: vscode.Uri): PromiseLike<boolean>;

  /**
   * Writes bytes to a file.
   *
   * @param uri The file to write.
   * @param bytes The bytes to write.
   * @returns Resolves when written; rejects when the write fails.
   */
  writeFile(uri: vscode.Uri, bytes: Uint8Array): PromiseLike<void>;

  /** Outlet for failure notifications and for logging their causes. */
  readonly errorReporter: ErrorReporter;
}

/**
 * Pasted image saver: saves images pasted into views as files next to their documents.
 *
 * One serves every view, and it saves one image at a time. Two saves running side by side could both find the same
 * name free, and the later write would overwrite the image the earlier one had just saved.
 */
export class PastedImageSaver {
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * @param ports The ports to look into and write the folders through.
   */
  constructor(private readonly ports: PastedImagePorts) {}

  /**
   * Saves one image in the folder of a document, under the first name that is free.
   *
   * Never rejects. A failure has already been reported when this resolves, so the caller only answers the view.
   *
   * @param documentUri The document the image was pasted into.
   * @param imageType The image type. It decides the extension.
   * @param data The bytes of the image file as base64.
   * @returns The path of the saved file relative to the document, or `null` when it could not be saved.
   */
  save(documentUri: vscode.Uri, imageType: PastedImageType, data: string): Promise<string | null> {
    const saved = this.queue.then(() => this.saveNow(documentUri, imageType, data));
    this.queue = saved;
    return saved;
  }

  /**
   * Saves one image without waiting for others.
   *
   * @param documentUri The document the image was pasted into.
   * @param imageType The image type.
   * @param data The bytes of the image file as base64.
   * @returns The relative path of the saved file, or `null` when it could not be saved.
   */
  private async saveNow(documentUri: vscode.Uri, imageType: PastedImageType, data: string): Promise<string | null> {
    const bytes = decodeBase64(data);
    if (bytes === undefined) {
      // Only a defective view sends data that is not base64, and the user can do nothing about it.
      this.ports.errorReporter.reportInternalError(
        `Discarded a pasted image whose data is not base64: ${documentUri.toString()}`,
      );
      return null;
    }
    try {
      const extension = PASTED_IMAGE_EXTENSIONS[imageType];
      let number = 0;
      let name = formatPastedImageName(extension, number);
      // An existing file is never overwritten: it may be an image the document already shows.
      while (await this.ports.exists(resolveSibling(documentUri, name))) {
        number += 1;
        name = formatPastedImageName(extension, number);
      }
      await this.ports.writeFile(resolveSibling(documentUri, name), bytes);
      return name;
    } catch (error) {
      void this.ports.errorReporter.reportUserError(
        'imagePaste.failed.message',
        `Could not save the pasted image next to ${documentUri.toString()}: ${String(error)}`,
      );
      return null;
    }
  }
}

/**
 * Tells whether a name has the form the pasted image saver gives the files it writes.
 *
 * @param name The name to check.
 * @returns Whether the name is `image.png`, `image-1.png` and so on, with the extension of a pasted image type.
 */
export function isPastedImageName(name: string): boolean {
  return PASTED_IMAGE_NAME_PATTERN.test(name);
}

/**
 * Formats the file name of a pasted image.
 *
 * @param extension The extension of the image type.
 * @param number 0 for the plain name, or the number that makes the name unique.
 * @returns `image.png` for 0, and `image-1.png`, `image-2.png` and so on after it.
 */
function formatPastedImageName(extension: string, number: number): string {
  return number === 0
    ? `${PASTED_IMAGE_BASE_NAME}.${extension}`
    : `${PASTED_IMAGE_BASE_NAME}-${number}.${extension}`;
}

/**
 * Returns the location of a file in the same folder as a document.
 *
 * Only the last segment of the path changes, so the file lands on the same file system as the document.
 *
 * @param documentUri The document.
 * @param name The file name.
 * @returns The location of the file.
 */
function resolveSibling(documentUri: vscode.Uri, name: string): vscode.Uri {
  const folderPath = documentUri.path.slice(0, documentUri.path.lastIndexOf('/') + 1);
  return documentUri.with({ path: `${folderPath}${name}` });
}

/**
 * Decodes base64 into bytes.
 *
 * @param text The base64 text.
 * @returns The bytes, or `undefined` when the text is not base64.
 */
function decodeBase64(text: string): Uint8Array | undefined {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
