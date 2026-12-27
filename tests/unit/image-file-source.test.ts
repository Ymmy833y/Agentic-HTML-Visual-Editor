// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { IMAGE_FILE_REFUSAL, createLocalizer } from '../../common/index';
import englishMessages from '../../messages/messages.en.json';
import { ErrorReporter } from '../../src/diagnostics/error-reporter';
import {
  IMAGE_FILE_EXTENSIONS,
  canLocatePickedFile,
  isImageFilePath,
  pickImageFileSource,
  toImageFileSource,
} from '../../src/link/image-file-source';
import type { FileLocation, ImageFilePickPorts } from '../../src/link/image-file-source';

interface UriComponents {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
}

/** A value with only the Uri members the code under test uses. Real VS Code URIs are covered in integration. */
function uri(changes: Partial<UriComponents> = {}): vscode.Uri {
  const value: UriComponents = {
    scheme: 'file', authority: '', path: '/ws/docs/a.html', query: '', fragment: '', ...changes,
  };
  return {
    ...value,
    with: (next: Partial<UriComponents>) => uri({ ...value, ...next }),
    toString: () => `${value.scheme}://${value.authority}${value.path}`,
  } as unknown as vscode.Uri;
}

// The document `/ws/docs/a.html` in the workspace folder `/ws`.
const DOCUMENT = uri();
const WORKSPACE_DEPTH = 1;

function createReporter(): ErrorReporter {
  return new ErrorReporter(
    { appendLine: (): void => undefined, show: (): void => undefined },
    {
      showMessage: (): PromiseLike<string | undefined> => Promise.resolve(undefined),
      showInformation: (): PromiseLike<string | undefined> => Promise.resolve(undefined),
    },
    createLocalizer(englishMessages),
    true,
  );
}

describe('the image file check', () => {
  it('takes the nine extensions in any letter case as images, and not a name that only contains one or has no dot before it', () => {
    const images = ['png', 'JPG', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'].map((extension) => (
      isImageFilePath(`/ws/a.${extension}`)
    ));
    const others = ['/ws/a.html', '/ws/a.png.txt', '/ws/png'].map(isImageFilePath);

    expect([IMAGE_FILE_EXTENSIONS.length, images, others]).toEqual([
      9,
      [true, true, true, true, true, true, true, true, true],
      [false, false, false],
    ]);
  });
});

describe('the image file source of one file', () => {
  it('gives an image under the scope root its relative path, and refuses an image outside it, on another file system, and a file that is not an image', () => {
    const decide = (file: FileLocation): unknown => toImageFileSource(file, DOCUMENT, WORKSPACE_DEPTH);

    expect([
      decide(uri({ path: '/ws/img/p.png' })),
      decide(uri({ path: '/other/p.png' })),
      decide(uri({ scheme: 'vscode-remote', path: '/ws/img/p.png' })),
      decide(uri({ authority: 'server', path: '/ws/img/p.png' })),
      decide(uri({ path: '/ws/img/p.txt' })),
    ]).toEqual([
      { source: '../img/p.png', refusal: null },
      { source: null, refusal: IMAGE_FILE_REFUSAL.outsideScope },
      { source: null, refusal: IMAGE_FILE_REFUSAL.outsideScope },
      { source: null, refusal: IMAGE_FILE_REFUSAL.outsideScope },
      { source: null, refusal: IMAGE_FILE_REFUSAL.notImage },
    ]);
  });
});

describe('whether the location of a picked file is known', () => {
  it('is known for every document but a file on the browser\'s machine, whose scheme depends on where the extension runs', () => {
    const decide = (isWeb: boolean, isExtensionRemote: boolean, scheme: string): boolean => (
      canLocatePickedFile(uri({ scheme }), { isWeb, isExtensionRemote })
    );

    expect({
      desktop: decide(false, false, 'file'),
      desktopRemote: decide(false, true, 'file'),
      desktopRemoteLocalFile: decide(false, true, 'vscode-local'),
      webServerFile: decide(true, true, 'file'),
      webServerFileFromBrowser: decide(true, false, 'vscode-remote'),
      webVirtualWorkspace: decide(true, false, 'vscode-vfs'),
      webBrowserFile: decide(true, false, 'file'),
      webBrowserFileFromServer: decide(true, true, 'vscode-local'),
    }).toEqual({
      desktop: true,
      desktopRemote: true,
      desktopRemoteLocalFile: true,
      webServerFile: true,
      webServerFileFromBrowser: true,
      webVirtualWorkspace: true,
      webBrowserFile: false,
      webBrowserFileFromServer: false,
    });
  });
});

describe('picking an image file', () => {
  /**
   * Creates the ports with a picker that resolves with the given files and records the options it was opened with.
   *
   * @param picked What the picker resolves with, or an error it rejects with.
   */
  function createPorts(picked: readonly FileLocation[] | undefined | Error): {
    readonly ports: ImageFilePickPorts;
    readonly reporter: ErrorReporter;
    readonly openings: vscode.OpenDialogOptions[];
  } {
    const reporter = createReporter();
    const openings: vscode.OpenDialogOptions[] = [];
    return {
      reporter,
      openings,
      ports: {
        showOpenDialog: (options) => {
          openings.push(options);
          return picked instanceof Error ? Promise.reject(picked) : Promise.resolve(picked);
        },
        resolveScopeDepth: () => WORKSPACE_DEPTH,
        errorReporter: reporter,
      },
    };
  }

  it('opens one file at a time in the document folder with the image file extensions in both letter cases, and decides the picked file or nothing for a cancel', async () => {
    const image = createPorts([uri({ path: '/ws/img/p.png' })]);
    const outside = createPorts([uri({ path: '/other/p.png' })]);
    const notImage = createPorts([uri({ path: '/ws/docs/b.html' })]);
    const canceled = createPorts(undefined);

    const decisions = [
      await pickImageFileSource(DOCUMENT, 'Images', image.ports),
      await pickImageFileSource(DOCUMENT, 'Images', outside.ports),
      await pickImageFileSource(DOCUMENT, 'Images', notImage.ports),
      await pickImageFileSource(DOCUMENT, 'Images', canceled.ports),
    ];

    const [options] = image.openings;
    expect([
      options?.canSelectFiles,
      options?.canSelectFolders,
      options?.canSelectMany,
      options?.defaultUri?.path,
      options?.filters,
      decisions,
    ]).toEqual([
      true,
      false,
      false,
      '/ws/docs',
      {
        Images: [
          'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico',
          'PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'SVG', 'AVIF', 'BMP', 'ICO',
        ],
      },
      [
        { source: '../img/p.png', refusal: null },
        { source: null, refusal: IMAGE_FILE_REFUSAL.outsideScope },
        { source: null, refusal: IMAGE_FILE_REFUSAL.notImage },
        undefined,
      ],
    ]);
  });

  it('answers nothing picked and records one line when the picker fails', async () => {
    const failing = createPorts(new Error('The dialog service is unavailable'));

    const decision = await pickImageFileSource(DOCUMENT, 'Images', failing.ports);

    const inspection = failing.reporter.readInspection();
    expect([decision, inspection.notifications, inspection.logLines.length]).toEqual([undefined, [], 1]);
  });
});
