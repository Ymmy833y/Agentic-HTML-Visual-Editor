import * as vscode from 'vscode';

import type { Localizer } from '../../common/index';
import type { ErrorReporter } from '../diagnostics/error-reporter';
import { readWysiwygTabDirty } from '../editor/dirty-state-notifier';
import { createEditorResource, HTML_EDITOR_VIEW_TYPE } from '../editor/editor-resource';
import { findTargetTab } from '../editor/editor-switch-host';
import type { SessionRegistry } from '../session/session-registry';
import { addFileToChat, supportsChatFileAttach } from './add-file-to-chat';
import type { AddFileToChatPorts, SavePromptAction } from './add-file-to-chat';

// This layer has no DOM types, and setTimeout is global in both extension hosts.
declare const setTimeout: (handler: () => void, timeoutMs: number) => unknown;

/**
 * Command id of "Add File to Chat". The declaration and the registration use the same spelling.
 *
 * If it disagrees with `contributes.commands` in package.json, neither the button nor the palette can run the command.
 */
export const ADD_FILE_TO_CHAT_COMMAND_ID = 'ahve.addFileToChat';

/**
 * VS Code's own "Add File to Chat". The stable API offers a custom editor no way to give its file to the chat as the
 * current file, so the file is handed to this command instead when the user asks for it.
 */
export const CHAT_ATTACH_FILE_COMMAND_ID = 'workbench.action.chat.attachFile';

/** Context key the display condition reads: whether this VS Code attaches a file passed to that command. */
export const SUPPORTS_CHAT_FILE_ATTACH_CONTEXT_KEY = 'ahve.supportsChatFileAttach';

// The actions of the save prompt before adding to chat, in the order the dialog shows them.
const SAVE_PROMPT_ACTIONS: readonly SavePromptAction[] = ['addFileToChat.saveAndAdd', 'addFileToChat.addWithoutSaving'];

// The save command returns once the save has finished, but the tab's dirty mark reaches the extension host a little
// later. The wait is bounded, so a save that failed or was cancelled, and so leaves the mark, does not hold the
// command.
const DIRTY_MARK_CLEAR_TIMEOUT_MS = 1000;
const DIRTY_MARK_POLL_MS = 50;

/**
 * Connects the ports to VS Code: the attach port to VS Code's own "Add File to Chat", the dirty mark to the WYSIWYG
 * tab, the question to a modal dialog, and the save to the view's tab.
 *
 * @param errorReporter Outlet for failure notifications and for logging their causes.
 * @param localizer Localizer that resolves the dialog's message and action labels.
 * @returns The ports.
 */
export function createAddFileToChatPorts(errorReporter: ErrorReporter, localizer: Localizer): AddFileToChatPorts {
  return {
    attachFile: (sourceUri) => vscode.commands.executeCommand(CHAT_ATTACH_FILE_COMMAND_ID, sourceUri),
    isDirty: (sourceUri) => readWysiwygTabDirty(sourceUri) === true,
    askToSave: async (sourceUri) => {
      const labels = SAVE_PROMPT_ACTIONS.map((action) => localizer.getMessage(action));
      // Modal, as VS Code asks when a tab with unsaved edits is closed: a notification can be hidden, which would leave
      // the command waiting without the user noticing. VS Code adds the Cancel button itself.
      const selected = await vscode.window.showWarningMessage(
        localizer.getMessage('addFileToChat.unsavedEdits.message', { name: vscode.workspace.asRelativePath(sourceUri) }),
        { modal: true, detail: localizer.getMessage('addFileToChat.unsavedEdits.detail') },
        ...labels,
      );
      const index = selected === undefined ? -1 : labels.indexOf(selected);
      return index < 0 ? undefined : SAVE_PROMPT_ACTIONS[index];
    },
    saveView: async (sourceUri) => {
      const tab = findTargetTab(sourceUri, 'wysiwyg');
      if (tab === undefined) {
        return false;
      }
      // A save named by URI goes to the text editor whenever one is open for the file, so the view's tab is brought to
      // the front in its own group and the save command runs on it.
      await vscode.commands.executeCommand('vscode.openWith', createEditorResource(sourceUri), HTML_EDITOR_VIEW_TYPE, {
        viewColumn: tab.group.viewColumn,
        preview: false,
      });
      await vscode.commands.executeCommand('workbench.action.files.save');
      return waitForDirtyMarkToClear(sourceUri);
    },
    errorReporter,
  };
}

/**
 * Waits for the dirty mark of the file's WYSIWYG tab to clear after a save.
 *
 * @param sourceUri The source URI of the file.
 * @returns Whether the tab was found without the mark before the time ran out.
 */
async function waitForDirtyMarkToClear(sourceUri: vscode.Uri): Promise<boolean> {
  for (let waited = 0; waited < DIRTY_MARK_CLEAR_TIMEOUT_MS; waited += DIRTY_MARK_POLL_MS) {
    if (readWysiwygTabDirty(sourceUri) === false) {
      return true;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, DIRTY_MARK_POLL_MS);
    });
  }
  return readWysiwygTabDirty(sourceUri) === false;
}

/**
 * Runs one invocation of "Add File to Chat": takes the document from the argument or the active session, and attaches
 * its source file.
 *
 * The second argument (the editor group context passed from the title bar) is not read: the first argument already
 * names the clicked tab's document.
 *
 * @param argument The command's first argument: the URI of the clicked tab when invoked from the title bar, or
 *   `undefined` when invoked from the palette.
 * @param sessionRegistry Session registry used to look up the active session when there is no argument.
 * @param ports Ports for asking, saving, attaching and reporting.
 * @returns Resolves once the file has been handed to the chat, once the user cancelled, or once the reason it was not
 *   handed over has been reported.
 */
export function runAddFileToChat(
  argument: unknown,
  sessionRegistry: SessionRegistry,
  ports: AddFileToChatPorts,
): Promise<void> {
  if (argument instanceof vscode.Uri) {
    return addFileToChat(argument, ports);
  }
  if (argument === undefined) {
    return addFileToChat(sessionRegistry.getActiveSession()?.documentUri, ports);
  }
  // Guessing that a value from another extension or a key binding's args is a URI could attach an unintended file.
  ports.errorReporter.reportInternalError('Did not add a file to chat: the argument is not a URI');
  return Promise.resolve();
}

/**
 * Registers "Add File to Chat" and sets the context key its display condition reads.
 *
 * The built-in context keys cannot tell VS Code versions apart, so the extension sets this one. Setting it during
 * activation is early enough, because the button is shown only on a WYSIWYG tab, which needs the extension active.
 *
 * @param sessionRegistry Session registry used to look up the active session when invoked without arguments.
 * @param ports Ports for asking, saving, attaching and reporting.
 * @returns A `Disposable` that unregisters the command.
 */
export function registerAddFileToChatCommand(
  sessionRegistry: SessionRegistry,
  ports: AddFileToChatPorts,
): vscode.Disposable {
  void vscode.commands.executeCommand(
    'setContext',
    SUPPORTS_CHAT_FILE_ATTACH_CONTEXT_KEY,
    supportsChatFileAttach(vscode.version),
  ).then(undefined, (error: unknown) => {
    ports.errorReporter.reportInternalError(
      `Could not set ${SUPPORTS_CHAT_FILE_ATTACH_CONTEXT_KEY}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  return vscode.commands.registerCommand(
    ADD_FILE_TO_CHAT_COMMAND_ID,
    (argument: unknown) => runAddFileToChat(argument, sessionRegistry, ports),
  );
}
