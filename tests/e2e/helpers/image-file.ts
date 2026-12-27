import type { Frame, Page } from '@playwright/test';

import { VIEW_TO_HOST_MESSAGE_TYPE } from '../../../common/index';
import type { ImageFilePickRequestedMessage } from '../../../common/index';
import { getOutboundMessages } from './page';

/**
 * Reads the image file pick requests the view sent to the host.
 *
 * @param target The page or frame to operate on.
 * @returns The requests, in the order sent.
 */
export async function readImageFilePickRequests(target: Page | Frame): Promise<ImageFilePickRequestedMessage[]> {
  return (await getOutboundMessages(target)).filter((message): message is ImageFilePickRequestedMessage => (
    typeof message === 'object'
    && message !== null
    && Reflect.get(message, 'type') === VIEW_TO_HOST_MESSAGE_TYPE.imageFilePickRequested
  ));
}
