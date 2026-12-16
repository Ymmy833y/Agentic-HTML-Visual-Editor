// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { createLocalizer } from '../../common/index';
import englishMessages from '../../messages/messages.en.json';
import { addFileToChat, supportsChatFileAttach } from '../../src/chat/add-file-to-chat';
import type { AddFileToChatPorts, SavePromptAction } from '../../src/chat/add-file-to-chat';
import { ErrorReporter } from '../../src/diagnostics/error-reporter';
import { createEditorResource } from '../../src/editor/editor-resource';

const FAILED_MESSAGE = englishMessages['addFileToChat.failed.message'];

const SAVE_AND_ADD: SavePromptAction = 'addFileToChat.saveAndAdd';
const ADD_WITHOUT_SAVING: SavePromptAction = 'addFileToChat.addWithoutSaving';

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
    scheme: 'file', authority: '', path: '/notes/a.html', query: '', fragment: '', ...changes,
  };
  return {
    ...value,
    with: (next: Partial<UriComponents>) => uri({ ...value, ...next }),
    toString: () => JSON.stringify(value),
  } as unknown as vscode.Uri;
}

interface HarnessOptions {
  /** Whether the WYSIWYG tab shows the dirty mark. When omitted, it does not. */
  readonly dirty?: boolean;
  /** The answer the save prompt before adding to chat returns. When omitted, the user cancels. */
  readonly ask?: () => Promise<SavePromptAction | undefined>;
  /** The result the save port returns. When omitted, the save clears the dirty mark. */
  readonly save?: () => Promise<boolean>;
  /** The result the attach port returns. When omitted, attaching succeeds. */
  readonly attach?: () => Promise<void>;
}

interface AttachHarness {
  readonly ports: AddFileToChatPorts;
  readonly reporter: ErrorReporter;
  /** URIs passed to the attach port, as strings, in the order passed. */
  readonly attached: string[];
  /** The prompt, save and attach ports called, each with the URI it was given, in call order. */
  readonly calls: string[];
}

/**
 * Creates ports that record what is passed to the prompt, save and attach ports.
 *
 * @param options The dirty mark and the results the ports return.
 */
function createHarness(options: HarnessOptions = {}): AttachHarness {
  const attached: string[] = [];
  const calls: string[] = [];
  const reporter = new ErrorReporter(
    { appendLine: (): void => undefined, show: (): void => undefined },
    {
      showMessage: (): PromiseLike<string | undefined> => Promise.resolve(undefined),
      showInformation: (): PromiseLike<string | undefined> => Promise.resolve(undefined),
    },
    createLocalizer(englishMessages),
    true,
  );
  return {
    ports: {
      attachFile: (sourceUri) => {
        attached.push(sourceUri.toString());
        calls.push(`attachFile ${sourceUri.toString()}`);
        return (options.attach ?? ((): Promise<void> => Promise.resolve()))();
      },
      isDirty: () => options.dirty ?? false,
      askToSave: (sourceUri) => {
        calls.push(`askToSave ${sourceUri.toString()}`);
        return (options.ask ?? ((): Promise<undefined> => Promise.resolve(undefined)))();
      },
      saveView: (sourceUri) => {
        calls.push(`saveView ${sourceUri.toString()}`);
        return (options.save ?? ((): Promise<boolean> => Promise.resolve(true)))();
      },
      errorReporter: reporter,
    },
    reporter,
    attached,
    calls,
  };
}

describe('telling whether VS Code attaches a given file to chat', () => {
  it('accepts 1.96.0 and later versions, including pre-release builds', () => {
    const versions = ['1.96.0', '1.140.2', '1.141.0-insider', '2.0.0'];

    expect(versions.map((version) => supportsChatFileAttach(version))).toEqual([true, true, true, true]);
  });

  it('rejects versions before 1.96 and strings that are not versions', () => {
    const versions = ['1.90.0', '1.95.3', '', 'insider'];

    expect(versions.map((version) => supportsChatFileAttach(version))).toEqual([false, false, false, false]);
  });
});

describe('adding the document file to chat', () => {
  it('hands the source URI to the attach port when given the document URI of a tab', async () => {
    const harness = createHarness();
    const source = uri();

    await addFileToChat(createEditorResource(source), harness.ports);

    expect(harness.attached).toEqual([source.toString()]);
  });

  it('hands a source URI to the attach port unchanged', async () => {
    const harness = createHarness();
    const source = uri({ path: '/docs/bug-log.html' });

    await addFileToChat(source, harness.ports);

    expect(harness.attached).toEqual([source.toString()]);
  });

  it('attaches nothing and only logs one line when there is no URI', async () => {
    const harness = createHarness();

    await addFileToChat(undefined, harness.ports);

    expect({ attached: harness.attached, inspection: harness.reporter.readInspection() }).toEqual({
      attached: [],
      inspection: { notifications: [], logLines: [expect.stringContaining('no visual editor is active')] },
    });
  });

  it('attaches nothing and logs a line for each URI outside the .html files or with broken restore information', async () => {
    const harness = createHarness();
    const brokenEditorResource = uri({ query: 'ahve-editor=not-json' });

    await addFileToChat(uri({ path: '/notes/a.htm' }), harness.ports);
    await addFileToChat(brokenEditorResource, harness.ports);

    expect({ attached: harness.attached, inspection: harness.reporter.readInspection() }).toEqual({
      attached: [],
      inspection: {
        notifications: [],
        logLines: [expect.stringContaining('.html'), expect.stringContaining('Did not add a file to chat')],
      },
    });
  });

  it('notifies the user and logs the cause when the chat does not take the file', async () => {
    const harness = createHarness({ attach: () => Promise.reject(new Error('command not found')) });

    await addFileToChat(uri(), harness.ports);

    expect(harness.reporter.readInspection()).toEqual({
      notifications: [FAILED_MESSAGE],
      logLines: [expect.stringContaining('command not found')],
    });
  });
});

describe('settling unsaved edits before adding the file to chat', () => {
  it('attaches the source URI without asking when the WYSIWYG tab has no dirty mark', async () => {
    const harness = createHarness({ dirty: false, ask: () => Promise.resolve(SAVE_AND_ADD) });
    const source = uri();

    await addFileToChat(source, harness.ports);

    expect(harness.calls).toEqual([`attachFile ${source.toString()}`]);
  });

  it('neither saves nor attaches, and reports nothing, when the user cancels the save prompt before adding to chat', async () => {
    const harness = createHarness({ dirty: true, ask: () => Promise.resolve(undefined) });
    const source = uri();

    await addFileToChat(source, harness.ports);

    expect({ calls: harness.calls, inspection: harness.reporter.readInspection() }).toEqual({
      calls: [`askToSave ${source.toString()}`],
      inspection: { notifications: [], logLines: [] },
    });
  });

  it('attaches without saving when the user chooses to add without saving', async () => {
    const harness = createHarness({ dirty: true, ask: () => Promise.resolve(ADD_WITHOUT_SAVING) });
    const source = uri();

    await addFileToChat(source, harness.ports);

    expect(harness.calls).toEqual([`askToSave ${source.toString()}`, `attachFile ${source.toString()}`]);
  });

  it('saves the view and then attaches when the user chooses to save and add', async () => {
    const harness = createHarness({
      dirty: true,
      ask: () => Promise.resolve(SAVE_AND_ADD),
      save: () => Promise.resolve(true),
    });
    const source = uri();

    await addFileToChat(source, harness.ports);

    expect(harness.calls).toEqual([
      `askToSave ${source.toString()}`,
      `saveView ${source.toString()}`,
      `attachFile ${source.toString()}`,
    ]);
  });

  it('attaches nothing and only logs one line when the view was not saved', async () => {
    const harness = createHarness({
      dirty: true,
      ask: () => Promise.resolve(SAVE_AND_ADD),
      save: () => Promise.resolve(false),
    });

    await addFileToChat(uri(), harness.ports);

    expect({ attached: harness.attached, inspection: harness.reporter.readInspection() }).toEqual({
      attached: [],
      inspection: { notifications: [], logLines: [expect.stringContaining('was not saved')] },
    });
  });

  it('attaches nothing and only logs the cause when the save prompt before adding to chat or the save fails', async () => {
    const promptFails = createHarness({ dirty: true, ask: () => Promise.reject(new Error('dialog failed')) });
    const saveFails = createHarness({
      dirty: true,
      ask: () => Promise.resolve(SAVE_AND_ADD),
      save: () => Promise.reject(new Error('save command failed')),
    });

    await addFileToChat(uri(), promptFails.ports);
    await addFileToChat(uri(), saveFails.ports);

    expect([promptFails, saveFails].map((harness) => ({
      attached: harness.attached,
      inspection: harness.reporter.readInspection(),
    }))).toEqual([
      { attached: [], inspection: { notifications: [], logLines: [expect.stringContaining('dialog failed')] } },
      { attached: [], inspection: { notifications: [], logLines: [expect.stringContaining('save command failed')] } },
    ]);
  });
});
