import * as assert from 'node:assert';
import * as vscode from 'vscode';

import { customTabMatchesSource } from '../helpers/editor-tabs';

const EXTENSION_ID = 'YuyaMiyamoto.agentic-html-visual-editor';
const HTML_EDITOR_VIEW_TYPE = 'ahve.editor';

const STATE_TIMEOUT_MS = 20000;
const POLLING_INTERVAL_MS = 100;

// Renaming moves files on disk, so each case works on files of its own instead of the fixtures in the repository.
const SCRATCH_PREFIX = 'source-move-';

const INITIAL_TEXT = '<!DOCTYPE html>\n<html>\n<body>\n<p>ab</p>\n</body>\n</html>\n';
const SAVED_TEXT = INITIAL_TEXT.replace('<p>ab</p>', '<p>abX</p>');
const EDITED_TEXT = INITIAL_TEXT.replace('<p>ab</p>', '<p>abXY</p>');

interface RecordedMessage {
  readonly direction: 'fromView' | 'toView';
  readonly message: unknown;
}

interface ExtensionApi {
  readWebviewInspection(documentUri: string): { readonly messages: readonly RecordedMessage[] } | undefined;
  readSessionInspection(): { readonly documentUris: readonly string[] };
  readDiagnosticInspection(): { readonly notifications: readonly string[]; readonly logLines: readonly string[] };
  clearDiagnosticInspection(): void;
  getMessage(key: string): string;
  injectViewMessage(documentUri: string, message: unknown): Promise<boolean>;
  replaceViewContentForTest(documentUri: string, text: string): Promise<boolean>;
}

function findExtension(): vscode.Extension<ExtensionApi> {
  const extension = vscode.extensions.getExtension<ExtensionApi>(EXTENSION_ID);
  assert.ok(extension, `Extension ${EXTENSION_ID} is not loaded in VS Code`);
  return extension;
}

async function api(): Promise<ExtensionApi> {
  return findExtension().activate();
}

function fixtureUri(...segments: string[]): vscode.Uri {
  return vscode.Uri.joinPath(findExtension().extensionUri, 'tests', 'integration', 'fixtures', ...segments);
}

function openTabs(): readonly vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap((group) => group.tabs);
}

function findCustomTab(uri: vscode.Uri): vscode.Tab | undefined {
  return openTabs().find((tab) => customTabMatchesSource(tab, uri));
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

async function readFileText(uri: vscode.Uri): Promise<string> {
  return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** Writes a scratch file and waits until an open text buffer of it holds the same content. */
async function createScratch(uri: vscode.Uri, text: string): Promise<vscode.Uri> {
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
  const buffer = await vscode.workspace.openTextDocument(uri);
  await waitUntil(() => buffer.getText() === text, 'the buffer followed the scratch file');
  return uri;
}

async function readRecordedMessages(uri: vscode.Uri): Promise<readonly RecordedMessage[]> {
  return (await api()).readWebviewInspection(uri.toString())?.messages ?? [];
}

function readMessageField(message: unknown, field: string): unknown {
  return typeof message === 'object' && message !== null
    ? Object.getOwnPropertyDescriptor(message, field)?.value
    : undefined;
}

async function readTypesSentToView(uri: vscode.Uri): Promise<unknown[]> {
  return (await readRecordedMessages(uri))
    .filter((recorded) => recorded.direction === 'toView')
    .map((recorded) => readMessageField(recorded.message, 'type'));
}

/** The full document text most recently handed to the view, which the view holds as is. */
async function readViewText(uri: vscode.Uri): Promise<unknown> {
  const texts = (await readRecordedMessages(uri))
    .filter((recorded) => recorded.direction === 'toView')
    .map((recorded) => readMessageField(recorded.message, 'text'))
    .filter((text) => typeof text === 'string');
  return texts[texts.length - 1];
}

async function openWysiwyg(uri: vscode.Uri, viewColumn?: vscode.ViewColumn): Promise<void> {
  await vscode.commands.executeCommand('vscode.openWith', uri, HTML_EDITOR_VIEW_TYPE, viewColumn);
  await waitUntil(
    async () => (await readTypesSentToView(uri)).includes('initialize'),
    'the view received its document',
  );
}

async function inject(uri: vscode.Uri, message: unknown): Promise<void> {
  assert.ok(await (await api()).injectViewMessage(uri.toString(), message), 'no session received the message');
}

// Sequence number for injected edit units. Reusing an id would make it count as the previous unit's terminator.
let injectedEditUnits = 0;

/**
 * Loads the after text into the view and injects, in the order a real view sends them, the signals of one edit.
 *
 * The extension host cannot send key input to the webview.
 */
async function injectEditFrom(uri: vscode.Uri, beforeText: string, afterText: string): Promise<void> {
  assert.ok(
    await (await api()).replaceViewContentForTest(uri.toString(), afterText),
    'the view did not accept the test document replacement',
  );
  injectedEditUnits += 1;
  const unitId = `source-move-${injectedEditUnits}`;
  const before = { text: beforeText, selection: null };
  const after = { text: afterText, selection: null };

  await inject(uri, { type: 'viewEdited' });
  await inject(uri, { type: 'editUnitStart', unitId, start: before });
  await inject(uri, { type: 'editTransaction', transaction: { unitId, before, after } });
  await waitUntil(() => findCustomTab(uri)?.isDirty === true, 'the WYSIWYG tab became dirty');
}

/** Saves the active WYSIWYG tab and waits until the file and its text buffer hold the saved text. */
async function saveActive(uri: vscode.Uri, text: string): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.files.save');
  await waitUntil(async () => await readFileText(uri) === text, 'the save was written');
  await waitUntil(() => findCustomTab(uri)?.isDirty === false, 'the tab reached the save point');
  const buffer = await vscode.workspace.openTextDocument(uri);
  await waitUntil(() => buffer.getText() === text, 'the buffer followed the save');
}

/** The standard command returns before the application round trip completes, so this waits for the release. */
async function runHistoryCommand(uri: vscode.Uri, command: 'ahve.undo' | 'ahve.redo'): Promise<void> {
  const releases = async (): Promise<number> =>
    (await readTypesSentToView(uri)).filter((type) => type === 'saveReleased').length;
  const before = await releases();
  await vscode.commands.executeCommand(command);
  await waitUntil(async () => await releases() > before, 'the history application round trip completed');
}

async function rename(oldUri: vscode.Uri, newUri: vscode.Uri, overwrite = false): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.renameFile(oldUri, newUri, { overwrite });
  assert.ok(await vscode.workspace.applyEdit(edit), 'VS Code did not rename the file');
}

/** Waits until the tab of the new file has taken over and the tab of the old file has closed. */
async function waitForFollow(oldUri: vscode.Uri, newUri: vscode.Uri): Promise<void> {
  try {
    await waitUntil(
      () => findCustomTab(newUri) !== undefined && findCustomTab(oldUri) === undefined,
      'the WYSIWYG tab followed the rename',
    );
  } catch (error) {
    const { logLines } = (await api()).readDiagnosticInspection();
    throw new Error([
      `Old tab open: ${findCustomTab(oldUri) !== undefined}`,
      `New tab open: ${findCustomTab(newUri) !== undefined}`,
      ...logLines,
    ].join('\n'), { cause: error });
  }
}

async function revertDirtyTextEditors(): Promise<void> {
  for (const tab of openTabs()) {
    if (tab.input instanceof vscode.TabInputText && tab.isDirty) {
      await vscode.window.showTextDocument(tab.input.uri);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  }
}

async function deleteScratchFiles(): Promise<void> {
  for (const [name] of await vscode.workspace.fs.readDirectory(fixtureUri())) {
    if (name.startsWith(SCRATCH_PREFIX)) {
      await vscode.workspace.fs.delete(fixtureUri(name), { recursive: true });
    }
  }
}

describe('following a file renamed or moved while open in the visual editor', () => {
  beforeEach(async () => {
    await revertDirtyTextEditors();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await deleteScratchFiles();
    (await api()).clearDiagnosticInspection();
  });

  after(async () => {
    await revertDirtyTextEditors();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await deleteScratchFiles();
  });

  it('opens the new file in the same group with the edited text and the dirty state, and closes the old tab', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}edited.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}edited-renamed.html`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, EDITED_TEXT);
    const viewColumn = findCustomTab(oldUri)?.group.viewColumn;

    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);

    assert.deepStrictEqual(
      {
        viewColumn: findCustomTab(newUri)?.group.viewColumn,
        dirty: findCustomTab(newUri)?.isDirty,
        viewText: await readViewText(newUri),
        sessions: (await api()).readSessionInspection().documentUris,
      },
      { viewColumn, dirty: true, viewText: EDITED_TEXT, sessions: [newUri.toString()] },
    );
  });

  it('tells the user nothing when an edited file is renamed', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}quiet.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}quiet-renamed.html`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, EDITED_TEXT);
    (await api()).clearDiagnosticInspection();

    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);
    // Give the file watchers time to report the old file gone.
    await delay(1000);

    assert.deepStrictEqual((await api()).readDiagnosticInspection().notifications, []);
  });

  it('writes the edits to the new file on a save after the rename, without creating the old file again', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}save.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}save-renamed.html`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, EDITED_TEXT);
    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);

    await saveActive(newUri, EDITED_TEXT);

    assert.deepStrictEqual(
      { file: await readFileText(newUri), oldFileExists: await exists(oldUri) },
      { file: EDITED_TEXT, oldFileExists: false },
    );
  });

  it('returns to the text before an unsaved edit and clears the dirty state on undo after the rename', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}undo.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}undo-renamed.html`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, EDITED_TEXT);
    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);

    await runHistoryCommand(newUri, 'ahve.undo');

    await waitUntil(() => findCustomTab(newUri)?.isDirty === false, 'undo returned to the save point');
    assert.strictEqual(await readViewText(newUri), INITIAL_TEXT);
  });

  it('keeps the save point across the rename, and undo past it brings back the text before the save', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}save-point.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}save-point-renamed.html`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, SAVED_TEXT);
    await saveActive(oldUri, SAVED_TEXT);
    await injectEditFrom(oldUri, SAVED_TEXT, EDITED_TEXT);
    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);

    await runHistoryCommand(newUri, 'ahve.undo');
    await waitUntil(() => findCustomTab(newUri)?.isDirty === false, 'undo returned to the save point');
    const atSavePoint = await readViewText(newUri);
    await runHistoryCommand(newUri, 'ahve.undo');
    await waitUntil(() => findCustomTab(newUri)?.isDirty === true, 'undo left the save point');

    assert.deepStrictEqual([atSavePoint, await readViewText(newUri)], [SAVED_TEXT, INITIAL_TEXT]);
  });

  it('keeps the dirty state when the save point was on the redo side, and undo returns to the saved text', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}redo-side.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}redo-side-renamed.html`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, SAVED_TEXT);
    await saveActive(oldUri, SAVED_TEXT);
    await runHistoryCommand(oldUri, 'ahve.undo');
    await waitUntil(() => findCustomTab(oldUri)?.isDirty === true, 'undo left the save point');
    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);
    const dirtyAfterRename = findCustomTab(newUri)?.isDirty;

    await runHistoryCommand(newUri, 'ahve.undo');
    await waitUntil(() => findCustomTab(newUri)?.isDirty === false, 'undo returned to the saved text');

    assert.deepStrictEqual([dirtyAfterRename, await readViewText(newUri)], [true, SAVED_TEXT]);
  });

  it('follows a rename of the parent folder', async () => {
    const oldFolder = fixtureUri(`${SCRATCH_PREFIX}folder`);
    const newFolder = fixtureUri(`${SCRATCH_PREFIX}folder-renamed`);
    await vscode.workspace.fs.createDirectory(oldFolder);
    const oldUri = await createScratch(vscode.Uri.joinPath(oldFolder, 'a.html'), INITIAL_TEXT);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, EDITED_TEXT);

    await rename(oldFolder, newFolder);

    await waitForFollow(oldUri, vscode.Uri.joinPath(newFolder, 'a.html'));
  });

  it('follows a rename to a name that does not end with .html', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}other.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}other.htm`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, EDITED_TEXT);

    await rename(oldUri, newUri);

    await waitForFollow(oldUri, newUri);
  });

  it('opens the new file without the dirty state when it was saved after its edits, and undo returns to the text before them', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}saved.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}saved-renamed.html`);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, SAVED_TEXT);
    await saveActive(oldUri, SAVED_TEXT);

    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);
    await waitUntil(() => findCustomTab(newUri)?.isDirty === false, 'the new tab reached the carried save point');
    await runHistoryCommand(newUri, 'ahve.undo');
    await waitUntil(() => findCustomTab(newUri)?.isDirty === true, 'undo left the save point');

    assert.deepStrictEqual(
      {
        viewText: await readViewText(newUri),
        file: await readFileText(newUri),
        notifications: (await api()).readDiagnosticInspection().notifications,
      },
      { viewText: INITIAL_TEXT, file: SAVED_TEXT, notifications: [] },
    );
  });

  it('opens the new file without the dirty state when the renamed file has no edits', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}clean.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}clean-renamed.html`);
    await openWysiwyg(oldUri);

    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);

    assert.strictEqual(findCustomTab(newUri)?.isDirty, false);
  });

  it('places the save point without writing the edits of a text tab of the same file', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}text-tab.html`), INITIAL_TEXT);
    const newUri = fixtureUri(`${SCRATCH_PREFIX}text-tab-renamed.html`);
    await vscode.window.showTextDocument(oldUri, { viewColumn: vscode.ViewColumn.Two, preview: false });
    await openWysiwyg(oldUri, vscode.ViewColumn.One);
    await injectEditFrom(oldUri, INITIAL_TEXT, SAVED_TEXT);
    await saveActive(oldUri, SAVED_TEXT);
    const textEditor = vscode.window.visibleTextEditors.find((editor) => editor.document.uri.toString() === oldUri.toString());
    assert.ok(textEditor, 'the text tab is not visible');
    assert.ok(await textEditor.edit((builder) => builder.insert(new vscode.Position(0, 0), '<!-- text -->\n')));
    await injectEditFrom(oldUri, SAVED_TEXT, EDITED_TEXT);

    await rename(oldUri, newUri);
    await waitForFollow(oldUri, newUri);
    await runHistoryCommand(newUri, 'ahve.undo');
    await waitUntil(() => findCustomTab(newUri)?.isDirty === false, 'undo returned to the save point');

    const textDocument = await vscode.workspace.openTextDocument(newUri);
    assert.deepStrictEqual(
      { file: await readFileText(newUri), textDirty: textDocument.isDirty },
      { file: SAVED_TEXT, textDirty: true },
    );
  });

  it('leaves the old tab and tells the user when the file is moved over a file open in the visual editor', async () => {
    const targetUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}target.html`), SAVED_TEXT);
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}overwrite.html`), INITIAL_TEXT);
    await openWysiwyg(targetUri);
    await openWysiwyg(oldUri);
    await injectEditFrom(oldUri, INITIAL_TEXT, EDITED_TEXT);
    (await api()).clearDiagnosticInspection();
    const message = (await api()).getMessage('sourceMove.notFollowed.message');

    await rename(oldUri, targetUri, true);
    await waitUntil(
      async () => (await api()).readDiagnosticInspection().notifications.includes(message),
      'the user was told the move was not followed',
    );

    assert.ok(findCustomTab(oldUri), 'the old tab was closed');
  });

  it('opens the new file and closes the old tab when an empty file is renamed', async () => {
    const oldUri = await createScratch(fixtureUri(`${SCRATCH_PREFIX}empty.html`), '');
    const newUri = fixtureUri(`${SCRATCH_PREFIX}empty-renamed.html`);
    await openWysiwyg(oldUri);

    await rename(oldUri, newUri);

    await waitForFollow(oldUri, newUri);
  });
});
