import * as assert from 'node:assert';
import * as vscode from 'vscode';

import { customTabMatchesSource, waitForEditorEntryToClose } from '../helpers/editor-tabs';

const EXTENSION_ID = 'YuyaMiyamoto.agentic-html-visual-editor';
const HTML_EDITOR_VIEW_TYPE = 'ahve.editor';

// Maximum wait for view loading and tab state changes.
const STATE_TIMEOUT_MS = 20000;
const POLLING_INTERVAL_MS = 100;

// Saving modifies the disk, so the cases that save do not use a fixture checked into the repository.
const SCRATCH_FILE_NAME = 'add-file-to-chat-scratch.html';
const INITIAL_TEXT = ['<!DOCTYPE html>', '<html>', '<body>', '<p>first</p>', '<p>second</p>', '</body>', '</html>', '']
  .join('\n');
const VIEW_EDITED_TEXT = INITIAL_TEXT.replace('<p>second</p>', '<p>SECOND</p>');

// The answers of the save prompt before adding to chat, as the message keys of their labels.
const SAVE_AND_ADD = 'addFileToChat.saveAndAdd';
const ADD_WITHOUT_SAVING = 'addFileToChat.addWithoutSaving';

// These must be spelled the same as the declarations in package.json and the extension's registration. If they
// disagree, neither the button nor the palette can run the command.
const ADD_FILE_TO_CHAT = 'ahve.addFileToChat';
const CHAT_ATTACH_FILE = 'workbench.action.chat.attachFile';

// VS Code evaluates the display condition from the declaration and the context keys, without the extension's code.
// The declaration itself is what is verified.
const ADD_FILE_TO_CHAT_WHEN =
  'activeCustomEditorId == ahve.documentEditor && resourceFilename =~ /\\.html$/i'
  + ' && resourceScheme =~ /^(file|vscode-remote)$/ && chatIsEnabled && ahve.supportsChatFileAttach';

// Every line the command writes when it attaches nothing starts with this.
const NOT_ADDED_LOG_PREFIX = 'Did not add a file to chat';

interface AddFileToChatTestResult {
  readonly asked: readonly string[];
  readonly attached: readonly string[];
}

interface ExtensionApi {
  readWebviewInspection(documentUri: string): {
    readonly messages: readonly { readonly direction: 'fromView' | 'toView'; readonly message: unknown }[];
  } | undefined;
  readDiagnosticInspection(): {
    readonly notifications: readonly string[];
    readonly logLines: readonly string[];
  };
  clearDiagnosticInspection(): void;
  injectViewMessage(documentUri: string, message: unknown): Promise<boolean>;
  replaceViewContentForTest(documentUri: string, text: string): Promise<boolean>;
  addFileToChatForTest(argument: unknown, answer?: string): Promise<AddFileToChatTestResult>;
}

function findExtension(): vscode.Extension<ExtensionApi> {
  const extension = vscode.extensions.getExtension<ExtensionApi>(EXTENSION_ID);
  assert.ok(extension, `Extension ${EXTENSION_ID} is not loaded in VS Code`);
  return extension;
}

async function api(): Promise<ExtensionApi> {
  return findExtension().activate();
}

function fixtureUri(fileName: string): vscode.Uri {
  return vscode.Uri.joinPath(findExtension().extensionUri, 'tests', 'integration', 'fixtures', fileName);
}

// packageJSON is exposed as an untyped value, so check its shape right before reading it.
function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    assert.fail(`${label} is not an object`);
  }
  // The check just above established that this is an object, so reading it by key is safe.
  return value as Record<string, unknown>;
}

function readContributes(): Record<string, unknown> {
  return asRecord(asRecord(findExtension().packageJSON, 'package.json')['contributes'], 'contributes');
}

function findMenuItem(menuId: string, command: string): Record<string, unknown> | undefined {
  const menu = asRecord(readContributes()['menus'], 'contributes.menus')[menuId];
  assert.ok(Array.isArray(menu), `contributes.menus.${menuId} is not an array`);
  return menu
    .map((item: unknown) => asRecord(item, `contributes.menus.${menuId}[]`))
    .find((item) => item['command'] === command);
}

function findCommand(command: string): Record<string, unknown> {
  const commands = readContributes()['commands'];
  assert.ok(Array.isArray(commands), 'contributes.commands is not an array');
  const found: unknown = commands.find((entry: unknown) => asRecord(entry, 'command')['command'] === command);
  return asRecord(found, command);
}

async function notAddedLogLines(): Promise<readonly string[]> {
  return (await api()).readDiagnosticInspection().logLines.filter((line) => line.includes(NOT_ADDED_LOG_PREFIX));
}

function openTabs(): readonly vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap((group) => group.tabs);
}

function findCustomTab(uri: vscode.Uri): vscode.Tab | undefined {
  return openTabs().find((tab) => customTabMatchesSource(tab, uri));
}

function findTextTab(uri: vscode.Uri): vscode.Tab | undefined {
  return openTabs().find(
    (tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString(),
  );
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

// Write back to disk and wait for the open buffer to follow that content. Otherwise a case would start from the
// buffer of the previous case.
async function resetScratch(): Promise<vscode.Uri> {
  const uri = fixtureUri(SCRATCH_FILE_NAME);
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(INITIAL_TEXT));

  const document = await vscode.workspace.openTextDocument(uri);
  await waitUntil(() => document.getText() === INITIAL_TEXT, 'the buffer followed the initial content');
  return uri;
}

async function readRecordedMessages(uri: vscode.Uri): Promise<readonly { direction: string; message: unknown }[]> {
  return (await api()).readWebviewInspection(uri.toString())?.messages ?? [];
}

function readMessageText(message: unknown): string | undefined {
  if (typeof message !== 'object' || message === null) {
    return undefined;
  }
  const value: unknown = Object.getOwnPropertyDescriptor(message, 'text')?.value;
  return typeof value === 'string' ? value : undefined;
}

async function openWysiwyg(uri: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand('vscode.openWith', uri, HTML_EDITOR_VIEW_TYPE);
  // If the next step runs before the entry closes, the actual editor that the entry opens late takes the front.
  await waitForEditorEntryToClose(uri);
  // View loading has no completion signal, so wait until the startup round trip finishes.
  await waitUntil(
    async () => (await readRecordedMessages(uri)).length >= 2,
    'the view exchanged its startup messages',
  );
}

// Sequence number for injected edit units. Reusing an id would make it count as the previous unit's terminator.
let injectedEditUnits = 0;

// The extension host cannot generate webview keystrokes, so the signal sequence a real view sends for one edit is
// injected in the same order. The after text is the full text the view currently holds.
async function makeViewDirty(uri: vscode.Uri): Promise<void> {
  const texts = (await readRecordedMessages(uri))
    .filter((recorded) => recorded.direction === 'toView')
    .flatMap((recorded) => {
      const text = readMessageText(recorded.message);
      return text === undefined ? [] : [text];
    });
  assert.ok(texts.length > 0, 'the view has not been given any document text yet');
  const after = { text: texts[texts.length - 1], selection: null };
  const before = { text: `${after.text}<!-- before -->`, selection: null };
  injectedEditUnits += 1;
  const unitId = `add-file-to-chat-${injectedEditUnits}`;

  for (const message of [
    { type: 'viewEdited' },
    { type: 'editUnitStart', unitId, start: before },
    { type: 'editTransaction', transaction: { unitId, before, after } },
  ]) {
    assert.ok(await (await api()).injectViewMessage(uri.toString(), message), 'no session received the message');
  }

  await waitUntil(() => findCustomTab(uri)?.isDirty === true, 'the WYSIWYG tab became dirty');
}

// Replace the live view tree so that the view's next output, and so a save, returns this text.
async function replaceViewContent(uri: vscode.Uri, text: string): Promise<void> {
  assert.ok(await (await api()).replaceViewContentForTest(uri.toString(), text), 'the view did not take the text');
}

// Discard text-tab edits and close every group, waiting until they are gone, so that the next case starts clean.
async function resetEditors(): Promise<void> {
  for (const tab of openTabs()) {
    if (tab.input instanceof vscode.TabInputText && tab.isDirty) {
      await vscode.window.showTextDocument(tab.input.uri);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  }
  await vscode.commands.executeCommand('workbench.action.closeAllGroups');
  await waitUntil(
    () => vscode.window.tabGroups.all.length === 1 && openTabs().length === 0,
    'every editor group closed',
  );
}

describe('display conditions of "Add File to Chat"', () => {
  it('places the button right of "Open in HTML", shown for an .html file in the actual editor when chat can take it', () => {
    const item = findMenuItem('editor/title', ADD_FILE_TO_CHAT);

    assert.deepStrictEqual(item, { command: ADD_FILE_TO_CHAT, group: 'navigation@1', when: ADD_FILE_TO_CHAT_WHEN });
  });

  it('gives the palette item the same condition as the button', () => {
    assert.strictEqual(findMenuItem('commandPalette', ADD_FILE_TO_CHAT)?.['when'], ADD_FILE_TO_CHAT_WHEN);
  });

  it('resolves the title and the category from the message resources instead of leaving them as keys', () => {
    const declaration = findCommand(ADD_FILE_TO_CHAT);

    assert.deepStrictEqual([declaration['title'], declaration['category']], ['Add File to Chat', 'Visual Editor']);
  });
});

describe('running "Add File to Chat"', () => {
  beforeEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
    (await api()).clearDiagnosticInspection();
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
  });

  // Handing a file to the chat opens the chat view and moves focus there, so these two run the command's path with
  // the save prompt before adding to chat and the attach port swapped for ones that record what they are given.
  it('hands the source file of the active WYSIWYG to the chat without asking when run without an argument', async () => {
    const uri = fixtureUri('sample.html');
    await openWysiwyg(uri);

    const result = await (await api()).addFileToChatForTest(undefined);

    assert.deepStrictEqual(result, { asked: [], attached: [uri.toString()] });
  });

  it('hands the source file to the chat without asking when run with the WYSIWYG tab\'s editor resource URI', async () => {
    const uri = fixtureUri('sample.html');
    await openWysiwyg(uri);
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputCustom);

    const result = await (await api()).addFileToChatForTest(input.uri);

    assert.deepStrictEqual(result, { asked: [], attached: [uri.toString()] });
  });

  it('attaches nothing, writes one line to the diagnostic log, and shows no notification when given a value that is not a URI', async () => {
    await vscode.commands.executeCommand(ADD_FILE_TO_CHAT, fixtureUri('sample.html').toString());

    assert.deepStrictEqual(
      {
        logLines: (await notAddedLogLines()).length,
        notifications: (await api()).readDiagnosticInspection().notifications,
      },
      { logLines: 1, notifications: [] },
    );
  });

  it('attaches nothing, writes one line to the diagnostic log, and shows no notification when run without an argument while no WYSIWYG is active', async () => {
    await vscode.window.showTextDocument(fixtureUri('sample.html'), { preview: false });

    await vscode.commands.executeCommand(ADD_FILE_TO_CHAT);

    assert.deepStrictEqual(
      {
        logLines: (await notAddedLogLines()).length,
        notifications: (await api()).readDiagnosticInspection().notifications,
      },
      { logLines: 1, notifications: [] },
    );
  });
});

// The save prompt before adding to chat is a modal dialog that a test cannot answer, so these run the command's path
// with the prompt answered by the test hook. The dirty mark and the save are the production ones.
describe('unsaved edits when running "Add File to Chat"', () => {
  beforeEach(async () => {
    await resetEditors();
    await resetScratch();
    (await api()).clearDiagnosticInspection();
  });

  after(async () => {
    await resetEditors();
    try {
      await vscode.workspace.fs.delete(fixtureUri(SCRATCH_FILE_NAME));
    } catch {
      // The cleanup only attempted to delete a file that was never created.
    }
  });

  it('attaches nothing and leaves the file and the dirty mark when the save prompt before adding to chat is cancelled', async () => {
    const uri = fixtureUri(SCRATCH_FILE_NAME);
    await openWysiwyg(uri);
    await replaceViewContent(uri, VIEW_EDITED_TEXT);
    await makeViewDirty(uri);

    const result = await (await api()).addFileToChatForTest(uri, undefined);

    assert.deepStrictEqual(
      { result, file: await readFileText(uri), dirty: findCustomTab(uri)?.isDirty, logLines: await notAddedLogLines() },
      { result: { asked: [uri.toString()], attached: [] }, file: INITIAL_TEXT, dirty: true, logLines: [] },
    );
  });

  it('attaches the file and leaves the file and the dirty mark when adding without saving', async () => {
    const uri = fixtureUri(SCRATCH_FILE_NAME);
    await openWysiwyg(uri);
    await replaceViewContent(uri, VIEW_EDITED_TEXT);
    await makeViewDirty(uri);

    const result = await (await api()).addFileToChatForTest(uri, ADD_WITHOUT_SAVING);

    assert.deepStrictEqual(
      { result, file: await readFileText(uri), dirty: findCustomTab(uri)?.isDirty },
      { result: { asked: [uri.toString()], attached: [uri.toString()] }, file: INITIAL_TEXT, dirty: true },
    );
  });

  it('writes the view to the file and clears the dirty mark before attaching when saving and adding', async () => {
    const uri = fixtureUri(SCRATCH_FILE_NAME);
    await openWysiwyg(uri);
    await replaceViewContent(uri, VIEW_EDITED_TEXT);
    await makeViewDirty(uri);

    const result = await (await api()).addFileToChatForTest(uri, SAVE_AND_ADD);

    // Read without waiting: the file is attached only after the save has finished.
    assert.deepStrictEqual(
      { result, file: await readFileText(uri), dirty: findCustomTab(uri)?.isDirty },
      { result: { asked: [uri.toString()], attached: [uri.toString()] }, file: VIEW_EDITED_TEXT, dirty: false },
    );
  });

  it('saves the view, not the text editor in front, before attaching when saving and adding', async () => {
    const uri = fixtureUri(SCRATCH_FILE_NAME);
    await openWysiwyg(uri);
    await replaceViewContent(uri, VIEW_EDITED_TEXT);
    await makeViewDirty(uri);
    const input = findCustomTab(uri)?.input;
    assert.ok(input instanceof vscode.TabInputCustom);
    // A save named by URI would go to this text editor instead of the view.
    await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.Beside, preview: false });
    await waitUntil(
      () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputText,
      'the text tab came to the front',
    );

    const result = await (await api()).addFileToChatForTest(input.uri, SAVE_AND_ADD);

    assert.deepStrictEqual(
      { result, file: await readFileText(uri), dirty: findCustomTab(uri)?.isDirty },
      { result: { asked: [uri.toString()], attached: [uri.toString()] }, file: VIEW_EDITED_TEXT, dirty: false },
    );
  });

  it('attaches nothing, leaves the file and the dirty mark, and writes one line to the diagnostic log when the view cannot be saved', async () => {
    const uri = fixtureUri(SCRATCH_FILE_NAME);
    await vscode.commands.executeCommand('vscode.open', uri);
    // The text buffer is made dirty before the view opens. An open view would take the first edit of a clean buffer as
    // an external change, and the save would then not stop on the dirty text buffer.
    const edit = new vscode.WorkspaceEdit();
    edit.insert(uri, new vscode.Position(3, 0), 'Z');
    assert.ok(await vscode.workspace.applyEdit(edit), 'the edit to the text buffer was not applied');
    await waitUntil(() => findTextTab(uri)?.isDirty === true, 'the text tab became dirty');
    await openWysiwyg(uri);
    await makeViewDirty(uri);

    const result = await (await api()).addFileToChatForTest(uri, SAVE_AND_ADD);

    assert.deepStrictEqual(
      {
        result,
        file: await readFileText(uri),
        dirty: findCustomTab(uri)?.isDirty,
        logLines: (await notAddedLogLines()).length,
      },
      { result: { asked: [uri.toString()], attached: [] }, file: INITIAL_TEXT, dirty: true, logLines: 1 },
    );
  });
});

describe('the VS Code command that "Add File to Chat" hands the file to', () => {
  it('is registered in the VS Code under test', async () => {
    const commands = await vscode.commands.getCommands(true);

    assert.ok(commands.includes(CHAT_ATTACH_FILE), `${CHAT_ATTACH_FILE} is not registered in this VS Code`);
  });
});
