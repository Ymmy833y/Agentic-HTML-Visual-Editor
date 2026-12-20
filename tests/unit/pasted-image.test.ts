// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { createLocalizer } from '../../common/index';
import type { PastedImageType } from '../../common/index';
import englishMessages from '../../messages/messages.en.json';
import { PastedImageSaver, isPastedImageName } from '../../src/clipboard/pasted-image';
import type { PastedImagePorts } from '../../src/clipboard/pasted-image';
import { ErrorReporter } from '../../src/diagnostics/error-reporter';

const FAILED_MESSAGE = englishMessages['imagePaste.failed.message'];

// The eight bytes every PNG file starts with, and the same bytes as base64.
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_SIGNATURE_BASE64 = 'iVBORw0KGgo=';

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
  /** The paths of the files that exist before the first save. */
  readonly existing?: readonly string[];
  /** Replaces the existence check. When omitted, it looks at the files of the harness. */
  readonly exists?: () => Promise<boolean>;
  /** Replaces the write. When omitted, it adds the file to the files of the harness. */
  readonly writeFile?: () => Promise<void>;
}

interface Harness {
  readonly saver: PastedImageSaver;
  readonly reporter: ErrorReporter;
  /** The writes, each as the path written and the bytes, in the order written. */
  readonly writes: { path: string; bytes: number[] }[];
}

/**
 * Creates a saver over a folder held in memory.
 *
 * Each check and each write yields to the event loop first, as the file system API does, so that two saves started
 * together would interleave if the saver did not put them in order.
 */
function createHarness(options: HarnessOptions = {}): Harness {
  const files = new Set(options.existing ?? []);
  const writes: { path: string; bytes: number[] }[] = [];
  const reporter = new ErrorReporter(
    { appendLine: (): void => undefined, show: (): void => undefined },
    {
      showMessage: (): PromiseLike<string | undefined> => Promise.resolve(undefined),
      showInformation: (): PromiseLike<string | undefined> => Promise.resolve(undefined),
    },
    createLocalizer(englishMessages),
    true,
  );
  const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  const ports: PastedImagePorts = {
    exists: options.exists ?? (async (target) => {
      await yieldToEventLoop();
      return files.has(target.path);
    }),
    writeFile: options.writeFile ?? (async (target, bytes) => {
      await yieldToEventLoop();
      files.add(target.path);
      writes.push({ path: target.path, bytes: [...bytes] });
    }),
    errorReporter: reporter,
  };
  return { saver: new PastedImageSaver(ports), reporter, writes };
}

describe('saving a pasted image next to the document', () => {
  it('writes the decoded bytes to image.png in the folder of the document and returns that name', async () => {
    const harness = createHarness();

    const source = await harness.saver.save(uri(), 'image/png', PNG_SIGNATURE_BASE64);

    expect({ source, writes: harness.writes, inspection: harness.reporter.readInspection() }).toEqual({
      source: 'image.png',
      writes: [{ path: '/notes/image.png', bytes: PNG_SIGNATURE }],
      inspection: { notifications: [], logLines: [] },
    });
  });

  it('writes to image-2.png when image.png and image-1.png exist, and writes to neither of them', async () => {
    const harness = createHarness({ existing: ['/notes/image.png', '/notes/image-1.png'] });

    const source = await harness.saver.save(uri(), 'image/png', PNG_SIGNATURE_BASE64);

    expect({ source, written: harness.writes.map((write) => write.path) }).toEqual({
      source: 'image-2.png',
      written: ['/notes/image-2.png'],
    });
  });

  it('names JPEG, GIF and WebP images image.jpg, image.gif and image.webp', async () => {
    const harness = createHarness();
    const imageTypes: PastedImageType[] = ['image/jpeg', 'image/gif', 'image/webp'];

    const sources: (string | null)[] = [];
    for (const imageType of imageTypes) {
      sources.push(await harness.saver.save(uri(), imageType, PNG_SIGNATURE_BASE64));
    }

    expect({ sources, written: harness.writes.map((write) => write.path) }).toEqual({
      sources: ['image.jpg', 'image.gif', 'image.webp'],
      written: ['/notes/image.jpg', '/notes/image.gif', '/notes/image.webp'],
    });
  });

  it('writes two saves started together to image.png and image-1.png, one each', async () => {
    const harness = createHarness();

    const sources = await Promise.all([
      harness.saver.save(uri(), 'image/png', PNG_SIGNATURE_BASE64),
      harness.saver.save(uri(), 'image/png', PNG_SIGNATURE_BASE64),
    ]);

    expect({ sources, written: harness.writes.map((write) => write.path) }).toEqual({
      sources: ['image.png', 'image-1.png'],
      written: ['/notes/image.png', '/notes/image-1.png'],
    });
  });

  it('returns null, shows one failure notification and logs the cause when the name check or the write is refused', async () => {
    const refusals: HarnessOptions[] = [
      { exists: () => Promise.reject(new Error('stat refused')) },
      { writeFile: () => Promise.reject(new Error('write refused')) },
    ];

    const outcomes: unknown[] = [];
    for (const refusal of refusals) {
      const harness = createHarness(refusal);
      const source = await harness.saver.save(uri(), 'image/png', PNG_SIGNATURE_BASE64);
      outcomes.push({ source, inspection: harness.reporter.readInspection() });
    }

    expect(outcomes).toEqual([
      { source: null, inspection: { notifications: [FAILED_MESSAGE], logLines: [expect.stringContaining('stat refused')] } },
      { source: null, inspection: { notifications: [FAILED_MESSAGE], logLines: [expect.stringContaining('write refused')] } },
    ]);
  });

  it('writes nothing for data that is not base64, returns null and logs one line without notifying the user', async () => {
    const harness = createHarness();

    const source = await harness.saver.save(uri(), 'image/png', 'not base64!');

    expect({ source, writes: harness.writes, inspection: harness.reporter.readInspection() }).toEqual({
      source: null,
      writes: [],
      inspection: { notifications: [], logLines: [expect.stringContaining('not base64')] },
    });
  });
});

describe('telling a name the saver gives', () => {
  it('accepts only the plain name and the numbered names with the extension of a pasted image type', () => {
    const given = ['image.png', 'image-1.png', 'image-12.webp', 'image.jpg', 'image-3.gif'];
    const notGiven = [
      'image-0.png',
      'image-01.png',
      'image.jpeg',
      'image.bmp',
      'photo.png',
      '../image.png',
      'sub/image.png',
      'image.png\n',
      '[open](command:workbench.action.terminal.new)',
      '',
    ];

    expect({
      rejected: given.filter((name) => !isPastedImageName(name)),
      accepted: notGiven.filter((name) => isPastedImageName(name)),
    }).toEqual({ rejected: [], accepted: [] });
  });
});
