import * as assert from 'node:assert';
import * as vscode from 'vscode';

import { waitForEditorEntryToClose } from '../helpers/editor-tabs';

const EXTENSION_ID = 'YuyaMiyamoto.agentic-html-visual-editor';

// The WYSIWYG tab opens only with the same spelling as the declaration in package.json.
const HTML_EDITOR_VIEW_TYPE = 'ahve.editor';

// Changes to tabs, sessions, and views give no completion signal, so waits have an upper bound.
const STATE_TIMEOUT_MS = 20000;
const POLLING_INTERVAL_MS = 100;

interface RecordedMessage {
  readonly direction: 'fromView' | 'toView';
  readonly message: unknown;
}

interface ExtensionApi {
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

// The extension path passed to the development host is the repository root, and the workspace folder is the fixture
// directory.
function fixtureUri(fileName: string): vscode.Uri {
  return vscode.Uri.joinPath(findExtension().extensionUri, 'tests', 'integration', 'fixtures', fileName);
}

function outsideWorkspaceUri(fileName: string): vscode.Uri {
  return vscode.Uri.joinPath(findExtension().extensionUri, 'tests', 'integration', 'outside-workspace', fileName);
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

// Whether the initialize message sent to the view says that no image file can be picked.
async function readPickUnavailable(uri: vscode.Uri): Promise<unknown> {
  const [initialize] = await readMessagesToView(uri, 'initialize');
  return Reflect.get(Object(initialize) as object, 'imageFilePickUnavailable');
}

// Injects an image file pick request as the view of the document would send it, and waits for the response.
async function requestPick(uri: vscode.Uri, requestId: string): Promise<void> {
  assert.ok(
    await (await api()).injectViewMessage(uri.toString(), { type: 'imageFilePickRequested', requestId }),
    'The request could not be injected because there is no session',
  );
  await waitUntil(
    async () => (await readMessagesToView(uri, 'imageFilePickResponse')).length > 0,
    'the view received an image file pick response',
  );
}

describe('telling the view whether an image file can be picked', () => {
  const documentUri = fixtureUri('sample.html');
  const realUiKind = Object.getOwnPropertyDescriptor(vscode.env, 'uiKind');

  // These tests run in a desktop window, so the kind of the window is replaced to stand for a web window. The extension
  // gets the same API object as the tests, since they are loaded from inside its folder.
  function pretendUiKind(uiKind: vscode.UIKind): void {
    Object.defineProperty(vscode.env, 'uiKind', { configurable: true, enumerable: true, get: () => uiKind });
  }

  beforeEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
  });

  afterEach(() => {
    assert.ok(realUiKind, 'The kind of the window could not be read');
    Object.defineProperty(vscode.env, 'uiKind', realUiKind);
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
  });

  it('says in the initialize message that no image file can be picked when a web window opens a file on the browser\'s machine', async () => {
    pretendUiKind(vscode.UIKind.Web);

    await openWysiwyg(documentUri);

    assert.strictEqual(await readPickUnavailable(documentUri), true);
  });

  it('says nothing about it in the initialize message in a desktop window', async () => {
    await openWysiwyg(documentUri);

    assert.strictEqual(await readPickUnavailable(documentUri), undefined);
  });
});

describe('picking an image file for the image dialog', () => {
  const documentUri = fixtureUri('sample.html');
  const realShowOpenDialog = vscode.window.showOpenDialog;
  let openedOptions: (vscode.OpenDialogOptions | undefined)[] = [];

  // No test can operate the file picker, so a stand-in answers as if the user had picked these files. The extension
  // gets the same API object as the tests, since they are loaded from inside its folder.
  function answerPickerWith(files: vscode.Uri[] | undefined): void {
    const standIn: typeof vscode.window.showOpenDialog = (options) => {
      openedOptions.push(options);
      return Promise.resolve(files);
    };
    assert.ok(Reflect.set(vscode.window, 'showOpenDialog', standIn), 'The file picker could not be replaced');
  }

  beforeEach(async () => {
    openedOptions = [];
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
    await openWysiwyg(documentUri);
    // Clear right before the request so that only the records it makes are seen.
    (await api()).clearDiagnosticInspection();
  });

  afterEach(() => {
    Reflect.set(vscode.window, 'showOpenDialog', realShowOpenDialog);
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
  });

  it('opens the picker once in the folder of the document and sends one response with pdf-export.png to the view for picking the image next to the document', async () => {
    answerPickerWith([fixtureUri('pdf-export.png')]);

    await requestPick(documentUri, 'pick-1');

    assert.deepStrictEqual(
      {
        openedAt: openedOptions.map((options) => options?.defaultUri?.toString()),
        responses: await readMessagesToView(documentUri, 'imageFilePickResponse'),
      },
      {
        openedAt: [vscode.Uri.joinPath(documentUri, '..').toString()],
        responses: [{ type: 'imageFilePickResponse', requestId: 'pick-1', source: 'pdf-export.png', refusal: null }],
      },
    );
  });

  it('sends one response with the outside-the-scope reason and notifies nothing for picking an image outside the workspace folder', async () => {
    answerPickerWith([outsideWorkspaceUri('photo.png')]);

    await requestPick(documentUri, 'pick-2');

    assert.deepStrictEqual(
      {
        responses: await readMessagesToView(documentUri, 'imageFilePickResponse'),
        notifications: (await api()).readDiagnosticInspection().notifications,
      },
      {
        responses: [{ type: 'imageFilePickResponse', requestId: 'pick-2', source: null, refusal: 'outsideScope' }],
        notifications: [],
      },
    );
  });

  it('sends one response with neither a path nor a reason when the picker is canceled', async () => {
    answerPickerWith(undefined);

    await requestPick(documentUri, 'pick-3');

    assert.deepStrictEqual(await readMessagesToView(documentUri, 'imageFilePickResponse'), [
      { type: 'imageFilePickResponse', requestId: 'pick-3', source: null, refusal: null },
    ]);
  });
});
