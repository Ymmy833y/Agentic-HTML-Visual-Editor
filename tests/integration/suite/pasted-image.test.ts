import * as assert from 'node:assert';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

import { waitForEditorEntryToClose } from '../helpers/editor-tabs';
import { LinkTargetFileSystem } from '../helpers/link-target-file-system';

const EXTENSION_ID = 'YuyaMiyamoto.agentic-html-visual-editor';

// The WYSIWYG tab opens only with the same spelling as the declaration in package.json.
const HTML_EDITOR_VIEW_TYPE = 'ahve.editor';

// Changes to tabs, sessions, and views give no completion signal, so waits have an upper bound.
const STATE_TIMEOUT_MS = 20000;
const POLLING_INTERVAL_MS = 100;

// The eight bytes every PNG file starts with, and the same bytes as base64.
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_SIGNATURE_BASE64 = 'iVBORw0KGgo=';

const DOCUMENT_TEXT = '<!DOCTYPE html>\n<html>\n<body>\n<p>sample</p>\n</body>\n</html>\n';

// A custom-scheme document whose file system refuses every write.
const REFUSING_SCHEME = 'ahve-pasted-image-test';

interface RecordedMessage {
  readonly direction: 'fromView' | 'toView';
  readonly message: unknown;
}

interface ExtensionApi {
  getMessage(key: string, params?: Readonly<Record<string, string>>): string;
  readDiagnosticInspection(): {
    readonly notifications: readonly string[];
    readonly logLines: readonly string[];
  };
  clearDiagnosticInspection(): void;
  readWebviewInspection(documentUri: string): { readonly messages: readonly RecordedMessage[] } | undefined;
  injectViewMessage(documentUri: string, message: unknown): Promise<boolean>;
}

function findExtension(): vscode.Extension<ExtensionApi> {
  const extension = vscode.extensions.getExtension<ExtensionApi>(EXTENSION_ID);
  assert.ok(extension, `Extension ${EXTENSION_ID} is not loaded in VS Code`);
  return extension;
}

async function api(): Promise<ExtensionApi> {
  return findExtension().activate();
}

// The folder the documents of these tests are written to. It lies outside the repository, so an image a failed run
// leaves behind is never committed.
function scratchFolder(): vscode.Uri {
  return vscode.Uri.file(path.join(os.tmpdir(), 'ahve-pasted-image-test'));
}

// Each case writes its document to a folder of its own, so the images of one case are never in the way of another.
async function createDocument(caseName: string): Promise<vscode.Uri> {
  const uri = vscode.Uri.joinPath(scratchFolder(), caseName, 'document.html');
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(DOCUMENT_TEXT));
  return uri;
}

function sibling(uri: vscode.Uri, name: string): vscode.Uri {
  return vscode.Uri.joinPath(uri, '..', name);
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(condition: () => boolean | Promise<boolean>, description: string): Promise<void> {
  const deadline = Date.now() + STATE_TIMEOUT_MS;
  for (;;) {
    if (await condition()) {
      return;
    }
    assert.ok(Date.now() < deadline, `Timed out before ${description}`);
    await delay(POLLING_INTERVAL_MS);
  }
}

// The messages of the type sent to the panel of the document, in the order sent.
async function readMessagesToView(uri: vscode.Uri, type: string): Promise<unknown[]> {
  return ((await api()).readWebviewInspection(uri.toString())?.messages ?? [])
    .filter((recorded) => recorded.direction === 'toView'
      && typeof recorded.message === 'object'
      && recorded.message !== null
      && Reflect.get(recorded.message, 'type') === type)
    .map((recorded) => recorded.message);
}

// Wait for initialization. Without it, the request could reach a session whose view has not mounted yet.
async function openWysiwyg(uri: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand('vscode.openWith', uri, HTML_EDITOR_VIEW_TYPE);
  await waitForEditorEntryToClose(uri);
  await waitUntil(
    async () => (await readMessagesToView(uri, 'initialize')).length > 0,
    'the view received the initialize message',
  );
}

// Injects a PNG save request as the view of the document would send it, and waits for the response.
async function requestSave(uri: vscode.Uri, requestId: string): Promise<void> {
  assert.ok(
    await (await api()).injectViewMessage(uri.toString(), {
      type: 'pastedImageSaveRequested',
      requestId,
      imageType: 'image/png',
      data: PNG_SIGNATURE_BASE64,
    }),
    'The request could not be injected because there is no session',
  );
  await waitUntil(
    async () => (await readMessagesToView(uri, 'pastedImageSaveResponse')).length > 0,
    'the view received a pasted image save response',
  );
}

async function readBytes(uri: vscode.Uri): Promise<number[]> {
  return [...await vscode.workspace.fs.readFile(uri)];
}

describe('saving a pasted image next to the document', () => {
  const refusingDocument = vscode.Uri.from({ scheme: REFUSING_SCHEME, authority: 'workspace', path: '/docs/base.html' });
  const refusingFileSystem = new LinkTargetFileSystem(
    refusingDocument.path,
    DOCUMENT_TEXT,
    new Map([['/docs', vscode.FileType.Directory]]),
  );
  let registration: vscode.Disposable | undefined;

  before(() => {
    registration = vscode.workspace.registerFileSystemProvider(REFUSING_SCHEME, refusingFileSystem, { isCaseSensitive: true });
  });

  beforeEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
    await vscode.workspace.fs.delete(scratchFolder(), { recursive: true }).then(undefined, () => undefined);
    (await api()).clearDiagnosticInspection();
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
    await vscode.workspace.fs.delete(scratchFolder(), { recursive: true }).then(undefined, () => undefined);
    registration?.dispose();
  });

  it('writes the bytes of a PNG save request injected into a WYSIWYG session to image.png in the folder of the document and sends one response with image.png to that view', async () => {
    const uri = await createDocument('first');
    await openWysiwyg(uri);

    await requestSave(uri, 'request-1');

    assert.deepStrictEqual(
      {
        responses: await readMessagesToView(uri, 'pastedImageSaveResponse'),
        bytes: await readBytes(sibling(uri, 'image.png')),
      },
      {
        responses: [{ type: 'pastedImageSaveResponse', requestId: 'request-1', source: 'image.png' }],
        bytes: PNG_SIGNATURE,
      },
    );
  });

  it('writes to image-1.png in a folder that holds image.png and leaves image.png unchanged', async () => {
    const uri = await createDocument('taken');
    await vscode.workspace.fs.writeFile(sibling(uri, 'image.png'), new Uint8Array([1, 2, 3]));
    await openWysiwyg(uri);

    await requestSave(uri, 'request-2');

    assert.deepStrictEqual(
      {
        responses: await readMessagesToView(uri, 'pastedImageSaveResponse'),
        saved: await readBytes(sibling(uri, 'image-1.png')),
        existing: await readBytes(sibling(uri, 'image.png')),
      },
      {
        responses: [{ type: 'pastedImageSaveResponse', requestId: 'request-2', source: 'image-1.png' }],
        saved: PNG_SIGNATURE,
        existing: [1, 2, 3],
      },
    );
  });

  it('shows one failure notification and sends a response with null for a document whose file system refuses the write', async () => {
    const extensionApi = await api();
    await openWysiwyg(refusingDocument);
    // Clear right before the request so that only the records it makes are seen.
    extensionApi.clearDiagnosticInspection();

    await requestSave(refusingDocument, 'request-3');

    assert.deepStrictEqual(
      {
        notifications: extensionApi.readDiagnosticInspection().notifications,
        responses: await readMessagesToView(refusingDocument, 'pastedImageSaveResponse'),
      },
      {
        notifications: [extensionApi.getMessage('imagePaste.failed.message')],
        responses: [{ type: 'pastedImageSaveResponse', requestId: 'request-3', source: null }],
      },
    );
  });

  it('shows one insert failure notification naming image-1.png when an insert failure for image-1.png is injected into a WYSIWYG session', async () => {
    const extensionApi = await api();
    const uri = await createDocument('not-inserted');
    await openWysiwyg(uri);
    // Clear right before the injection so that only the records it makes are seen.
    extensionApi.clearDiagnosticInspection();

    assert.ok(
      await extensionApi.injectViewMessage(uri.toString(), { type: 'pastedImageInsertFailed', source: 'image-1.png' }),
      'The insert failure could not be injected because there is no session',
    );
    await waitUntil(
      () => extensionApi.readDiagnosticInspection().notifications.length > 0,
      'the insert failure was notified',
    );

    assert.deepStrictEqual(extensionApi.readDiagnosticInspection().notifications, [
      extensionApi.getMessage('imagePaste.insertFailed.message', { name: 'image-1.png' }),
    ]);
  });
});
