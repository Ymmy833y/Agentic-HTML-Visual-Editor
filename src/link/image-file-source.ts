import type * as vscode from 'vscode';

import { IMAGE_FILE_REFUSAL, isRelativeFileHref } from '../../common/index';
import type { ImageFileRefusal } from '../../common/index';
import type { InternalErrorSink } from '../diagnostics/error-reporter';
import { isPathWithinScope, normalizeFilePath, toPathSegments, toRelativeFileHref } from './link-path';

/**
 * The extensions of image files, in lower case and without the dot: every format the view displays.
 *
 * The file picker offers files by this list, and the picked file is checked against the same one, so a file the picker
 * offers is never refused as not being an image.
 */
export const IMAGE_FILE_EXTENSIONS: readonly string[] = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'avif',
  'bmp',
  'ico',
];

/** The parts of a URI that name a file. A `vscode.Uri` has them, so this module needs no VS Code at runtime. */
export interface FileLocation {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
}

/** The image file source of a file, or the single reason the file has none. */
export type ImageFileDecision =
  | { readonly source: string; readonly refusal: null }
  | { readonly source: null; readonly refusal: ImageFileRefusal };

/** Where the window and the extension run. */
export interface PickEnvironment {
  /** Whether the window runs in a browser. */
  readonly isWeb: boolean;

  /** Whether the extension runs on a remote server rather than where the window runs. */
  readonly isExtensionRemote: boolean;
}

/** Ports for opening the file picker and finding the scope root of a document. */
export interface ImageFilePickPorts {
  /**
   * Opens the file picker.
   *
   * @param options What the picker offers and where it opens.
   * @returns Resolves with the picked files, or `undefined` when the user canceled; rejects when it cannot be opened.
   */
  showOpenDialog(options: vscode.OpenDialogOptions): PromiseLike<readonly FileLocation[] | undefined>;

  /**
   * Returns the depth of the scope root of a document. Resolved for every request, as workspace folders can change.
   *
   * @param documentUri The document.
   * @returns The depth of the scope root.
   */
  resolveScopeDepth(documentUri: vscode.Uri): number;

  /** Outlet for logging failures of the picker. */
  readonly errorReporter: InternalErrorSink;
}

/**
 * Tells whether a path names an image file, by its extension in any letter case.
 *
 * @param path A URI path.
 * @returns Whether the last segment ends in one of the image file extensions.
 */
export function isImageFilePath(path: string): boolean {
  const segments = toPathSegments(path);
  const name = segments[segments.length - 1] ?? '';
  const dot = name.lastIndexOf('.');
  // A name whose only dot comes first (`.png`) has no extension, as with other hidden files.
  return dot > 0 && IMAGE_FILE_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase());
}

/**
 * Tells whether the location of a file picked for a document is known.
 *
 * The picker shows the file system the document is on. For a file on the browser's machine, the browser opens its own
 * picker, which gives the name of the picked file without the folder it lies in, so any path made from it is a guess.
 *
 * @param document The document the image goes into.
 * @param environment Where the window and the extension run.
 * @returns `false` if the document is a file on the browser's machine.
 */
export function canLocatePickedFile(document: FileLocation, environment: PickEnvironment): boolean {
  // VS Code renames the scheme of these files for an extension on a server, where `file` means the server's own files.
  const browserMachineScheme = environment.isExtensionRemote ? 'vscode-local' : 'file';
  return !environment.isWeb || document.scheme !== browserMachineScheme;
}

/**
 * Decides the image file source of one file for a document.
 *
 * The file must be an image and lie under the scope root of the document, on the same file system, so that the view
 * can display it and the path relative to the document reaches it. Whether the file exists is not checked.
 *
 * @param file The file.
 * @param document The document the image goes into.
 * @param scopeDepth The depth of the scope root of the document.
 * @returns The path of the file relative to the document, or the reason it has none. Not an image is reported before
 *   outside the scope root.
 */
export function toImageFileSource(
  file: FileLocation,
  document: FileLocation,
  scopeDepth: number,
): ImageFileDecision {
  const targetPath = normalizeFilePath(file.path, document.path);
  // A path that holds the NUL character names no file, so it names no image either.
  if (targetPath === undefined || !isImageFilePath(targetPath)) {
    return refuse(IMAGE_FILE_REFUSAL.notImage);
  }
  // A path relative to the document cannot reach another file system or another machine. Both parts are compared
  // without regard to letter case, as URIs define them.
  if (
    file.scheme.toLowerCase() !== document.scheme.toLowerCase()
    || file.authority.toLowerCase() !== document.authority.toLowerCase()
    || !isPathWithinScope(targetPath, document.path, scopeDepth)
  ) {
    return refuse(IMAGE_FILE_REFUSAL.outsideScope);
  }
  const source = toRelativeFileHref(targetPath, document.path);
  // Checked with the rule the view and the link opener use, so nothing but a relative path is ever handed out.
  return isRelativeFileHref(source) ? { source, refusal: null } : refuse(IMAGE_FILE_REFUSAL.outsideScope);
}

/**
 * Lets the user pick one image file for a document and decides its image file source.
 *
 * The picker opens in the folder of the document and offers files with the image file extensions. Never rejects: a
 * picker that fails is logged and answered as nothing picked, since the user can simply press the button again.
 *
 * @param documentUri The document the image goes into.
 * @param filterName The name the picker shows for the image file filter.
 * @param ports The ports for the picker, the scope root and logging.
 * @returns The decision for the picked file, or `undefined` when nothing was picked.
 */
export async function pickImageFileSource(
  documentUri: vscode.Uri,
  filterName: string,
  ports: ImageFilePickPorts,
): Promise<ImageFileDecision | undefined> {
  try {
    const picked = await ports.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      defaultUri: documentUri.with({ path: toFolderPath(documentUri.path) }),
      // The picker VS Code draws itself, as for remote files, matches extensions case-sensitively. Without the
      // upper-case spellings it would hide the files most cameras write, such as `IMG_0001.JPG`.
      filters: {
        [filterName]: [
          ...IMAGE_FILE_EXTENSIONS,
          ...IMAGE_FILE_EXTENSIONS.map((extension) => extension.toUpperCase()),
        ],
      },
    });
    const [file] = picked ?? [];
    return file === undefined ? undefined : toImageFileSource(file, documentUri, ports.resolveScopeDepth(documentUri));
  } catch (error) {
    ports.errorReporter.reportInternalError(
      `Could not pick an image file for ${documentUri.toString()}: ${String(error)}`,
    );
    return undefined;
  }
}

/**
 * Returns the path of the folder that holds a document.
 *
 * @param documentPath The document URI path.
 * @returns The path without its last segment, or `/` for a document at the root.
 */
function toFolderPath(documentPath: string): string {
  const slash = documentPath.lastIndexOf('/');
  return slash <= 0 ? '/' : documentPath.slice(0, slash);
}

/**
 * Builds the decision for a file that has no image file source.
 *
 * @param refusal The reason.
 * @returns The decision.
 */
function refuse(refusal: ImageFileRefusal): ImageFileDecision {
  return { source: null, refusal };
}
