import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Locator, Page } from '@playwright/test';

import { VIEW_TO_HOST_MESSAGE_TYPE } from '../../../common/index';
import type { PastedImageInsertFailedMessage, PastedImageSaveRequestedMessage } from '../../../common/index';
import { getOutboundMessages } from './page';

/** A file a paste carries: its name, its MIME type and its bytes as base64. */
export interface PastedFile {
  readonly name: string;
  readonly type: string;
  readonly base64: string;
}

/** The 50×50 PNG in the fixture directory, as a screen capture on the clipboard would carry it. */
export const SAMPLE_PNG: PastedFile = {
  name: 'image.png',
  type: 'image/png',
  // Playwright loads test code as CommonJS, so __dirname is available.
  base64: readFileSync(path.resolve(__dirname, '../fixtures/sample.png')).toString('base64'),
};

/**
 * Dispatches an input that carries files, and string forms if given, to an editing area.
 *
 * The event is dispatched without going through the clipboard, so that files of any type reach the rules.
 *
 * @param target The editing area.
 * @param files The files the input carries.
 * @param data The content per string form.
 * @param inputType The input type: a paste unless given.
 * @returns Whether the default action was stopped.
 */
export async function dispatchFileInput(
  target: Locator,
  files: readonly PastedFile[],
  data: Record<string, string> = {},
  inputType = 'insertFromPaste',
): Promise<boolean> {
  return target.evaluate((element, argument) => {
    const transfer = new DataTransfer();
    for (const file of argument.files) {
      const bytes = Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0));
      transfer.items.add(new File([bytes], file.name, { type: file.type }));
    }
    for (const [type, value] of Object.entries(argument.data)) {
      transfer.setData(type, value);
    }
    const event = new InputEvent('beforeinput', {
      inputType: argument.inputType,
      dataTransfer: transfer,
      cancelable: true,
      bubbles: true,
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }, { files, data, inputType });
}

/**
 * Reads the pasted image save requests the view sent to the host.
 *
 * @param page The page to operate on.
 * @returns The requests, in the order sent.
 */
export async function readPastedImageRequests(page: Page): Promise<PastedImageSaveRequestedMessage[]> {
  return (await getOutboundMessages(page)).filter((message): message is PastedImageSaveRequestedMessage => (
    typeof message === 'object'
    && message !== null
    && Reflect.get(message, 'type') === VIEW_TO_HOST_MESSAGE_TYPE.pastedImageSaveRequested
  ));
}

/**
 * Reads the pasted image insert failures the view sent to the host.
 *
 * @param page The page to operate on.
 * @returns The insert failures, in the order sent.
 */
export async function readPastedImageInsertFailures(page: Page): Promise<PastedImageInsertFailedMessage[]> {
  return (await getOutboundMessages(page)).filter((message): message is PastedImageInsertFailedMessage => (
    typeof message === 'object'
    && message !== null
    && Reflect.get(message, 'type') === VIEW_TO_HOST_MESSAGE_TYPE.pastedImageInsertFailed
  ));
}
