import { trimHref } from '../../common/index';

// Path separators. A `\` remaining in a URI path is interpreted as a separator by Windows file systems, so treat it
// like `/`. Keeping them distinct could open a different location after the scope check succeeds.
const PATH_SEPARATOR_PATTERN = /[/\\]/;

// End of the path portion. Content after the first `?` or `#` does not identify the file.
const PATH_TERMINATOR_PATTERN = /[?#]/;

// The NUL character. It cannot appear in file names, and some implementations treat it as the end of the path, so
// the target checked for scope could differ from the target actually opened. Values containing it are not resolved.
const NUL_CHARACTER = '\u0000';

// A Windows drive letter segment (`C:`). VS Code spells it in either case, so two spellings of one drive can meet.
const DRIVE_LETTER_PATTERN = /^[A-Za-z]:$/;

// The ASCII characters an href keeps as they are in a path segment: the RFC 3986 unreserved characters, the
// sub-delimiters, `:` and `@`. Every other ASCII character is percent-encoded. Characters outside ASCII are kept, as
// authors write them.
const KEPT_ASCII_PATTERN = /^[A-Za-z0-9\-._~!$&'()*+,;=:@]$/;

// The starts of a first segment that need `./` in front. Scheme syntax, as the relative href check reads it, would
// make the href a URL with that scheme. Whitespace outside ASCII, such as a full-width space, is kept in an href, so
// trimming the href would remove it.
const PREFIX_NEEDED_PATTERN = /^(?:[A-Za-z][A-Za-z0-9+\-.]*:|\s)/;

/**
 * Splits a path at separators and returns segments excluding empty strings and `.`.
 *
 * Keeps `..` so it can be resolved after joining. Resolving it here would hide a target outside the base directory
 * and prevent the scope check from catching it.
 *
 * @param path A URI path.
 * @returns Segments excluding empty strings and `.`.
 */
export function toPathSegments(path: string): string[] {
  return path.split(PATH_SEPARATOR_PATTERN).filter((segment) => segment !== '' && segment !== '.');
}

/**
 * Counts the depth of a path.
 *
 * Trailing or consecutive separators do not affect the value, and `/` has depth 0.
 *
 * @param path A URI path.
 * @returns The number of non-empty segments.
 */
export function countPathDepth(path: string): number {
  return toPathSegments(path).length;
}

/**
 * Resolves a relative file href against the base document directory and returns the target path.
 *
 * The order matters. Splitting precedes decoding, so encoded `?` and `#` remain part of a file name. Decoding
 * precedes splitting, so encoded separators and `..` are treated as separators and `..`. Resolving `..` follows
 * joining, so a target outside the base directory remains visible for the scope check to reject.
 *
 * @param href The href received in the request; it may include leading and trailing whitespace.
 * @param documentPath The base document URI path.
 * @returns The target path, or `undefined` for an href that cannot be decoded or whose decoded value contains the NUL
 *   character.
 */
export function resolveTargetPath(href: string, documentPath: string): string | undefined {
  // The base directory is the document path without its final segment.
  const baseSegments = toPathSegments(documentPath);
  baseSegments.pop();
  return resolveAgainstBase(href, baseSegments);
}

/**
 * Resolves a relative file href against the scope root and returns the target path.
 *
 * A link written from the project root (`docs/a.html` in `docs/index.html` meaning `<root>/docs/a.html`) does not
 * point where the document-relative resolution looks. This is the second candidate tried for such links. A
 * root-relative href (`/a.html`) resolves only this way; its leading `/` becomes an empty segment and is dropped. The
 * scope root is taken as the document path's leading segments at the scope depth, the same spelling the scope check
 * compares against.
 *
 * @param href The href received in the request; it may include leading and trailing whitespace.
 * @param documentPath The base document URI path.
 * @param scopeDepth The depth of the scope root.
 * @returns The target path, or `undefined` under the same conditions as {@link resolveTargetPath}.
 */
export function resolveScopeRootTargetPath(
  href: string,
  documentPath: string,
  scopeDepth: number,
): string | undefined {
  return resolveAgainstBase(href, toPathSegments(documentPath).slice(0, scopeDepth));
}

/**
 * Returns the part of an href from its first `?` or `#` onward, as written.
 *
 * It is cut at the same place resolution cuts the path off, so the path and the rest add back up to the href.
 *
 * @param href An href; it may include leading and trailing whitespace.
 * @returns The query and fragment as written, or an empty string when the href has neither.
 */
export function readHrefSuffix(href: string): string {
  const trimmed = trimHref(href);
  const start = trimmed.search(PATH_TERMINATOR_PATTERN);
  return start === -1 ? '' : trimmed.slice(start);
}

/**
 * Resolves a relative file href against base directory segments.
 *
 * @param href The href received in the request; it may include leading and trailing whitespace.
 * @param baseSegments The segments of the base directory.
 * @returns The target path, or `undefined` for an href that cannot be decoded or whose decoded value contains the NUL
 *   character.
 */
function resolveAgainstBase(href: string, baseSegments: readonly string[]): string | undefined {
  // Trim using the same rule used for validation so the checked and resolved values receive identical preprocessing.
  const trimmed = trimHref(href);
  const [pathPart = ''] = trimmed.split(PATH_TERMINATOR_PATTERN, 1);

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    // Invalid percent encoding cannot be resolved. Return it as a reason not to open instead of throwing outward.
    return undefined;
  }

  // Check once, right after decoding. The query and fragment were already cut off and do not determine the target,
  // so a NUL character only there is not rejected. A double-encoded `%2500` becomes the three characters `%00` here,
  // not the NUL character.
  if (decoded.includes(NUL_CHARACTER)) {
    return undefined;
  }

  const resolved: string[] = [];
  for (const segment of [...baseSegments, ...toPathSegments(decoded)]) {
    if (segment === '..') {
      // Do not go above the root.
      resolved.pop();
      continue;
    }
    resolved.push(segment);
  }
  return `/${resolved.join('/')}`;
}

/**
 * Normalizes the path of a file URI that did not come from an href, such as a picked file.
 *
 * Resolves `.` and `..` so that the scope check sees where the path leads, and spells a drive letter the way the
 * document does when the two name the same drive, so that the scope check and the relative path compare equal
 * segments.
 *
 * @param path A URI path, already decoded.
 * @param documentPath The base document URI path.
 * @returns The path with segments joined by `/`, or `undefined` for a path that contains the NUL character.
 */
export function normalizeFilePath(path: string, documentPath: string): string | undefined {
  if (path.includes(NUL_CHARACTER)) {
    return undefined;
  }

  const resolved: string[] = [];
  for (const segment of toPathSegments(path)) {
    if (segment === '..') {
      // Do not go above the root.
      resolved.pop();
      continue;
    }
    resolved.push(segment);
  }

  const [drive] = resolved;
  const [documentDrive] = toPathSegments(documentPath);
  if (
    drive !== undefined
    && documentDrive !== undefined
    && DRIVE_LETTER_PATTERN.test(drive)
    && DRIVE_LETTER_PATTERN.test(documentDrive)
    && drive.toLowerCase() === documentDrive.toLowerCase()
  ) {
    resolved[0] = documentDrive;
  }
  return `/${resolved.join('/')}`;
}

/**
 * Writes the path of a file as an href relative to the base document directory.
 *
 * The href reads back as the same path, even after trimming: every ASCII character outside the RFC 3986 path
 * characters, `%`, `#`, `?` and spaces included, is percent-encoded as UTF-8, and a first segment that would read as a
 * scheme, or that starts with whitespace outside ASCII, is prefixed with `./`. The last segment of the target is always
 * kept, so the href names the file and not its folder.
 *
 * @param targetPath The target path, normalized by {@link normalizeFilePath}. Its segments are separated by `/`, and it
 *   does not end with whitespace.
 * @param documentPath The base document URI path.
 * @returns The relative href, such as `img/a.png` or `../img/a.png`.
 */
export function toRelativeFileHref(targetPath: string, documentPath: string): string {
  const targetSegments = targetPath.split('/').filter((segment) => segment !== '');
  const baseSegments = toPathSegments(documentPath);
  baseSegments.pop();

  let sharedLength = 0;
  while (
    sharedLength < baseSegments.length
    && sharedLength < targetSegments.length - 1
    && baseSegments[sharedLength] === targetSegments[sharedLength]
  ) {
    sharedLength += 1;
  }

  const segments = [
    ...Array.from({ length: baseSegments.length - sharedLength }, () => '..'),
    ...targetSegments.slice(sharedLength).map(encodePathSegment),
  ];
  const [first = ''] = segments;
  if (PREFIX_NEEDED_PATTERN.test(first)) {
    segments.unshift('.');
  }
  return segments.join('/');
}

/**
 * Percent-encodes the characters of one path segment that an href does not keep as they are.
 *
 * @param segment A path segment.
 * @returns The segment for an href.
 */
function encodePathSegment(segment: string): string {
  let encoded = '';
  for (const character of segment) {
    const isAscii = character.charCodeAt(0) < 0x80;
    encoded += isAscii && !KEPT_ASCII_PATTERN.test(character) ? percentEncode(character) : character;
  }
  return encoded;
}

/**
 * Percent-encodes one ASCII character. Its UTF-8 encoding is the single byte of its code.
 *
 * @param character One ASCII character.
 * @returns The character as `%` and two upper-case hexadecimal digits.
 */
function percentEncode(character: string): string {
  return `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
}

/**
 * Determines whether a target path is the scope root itself or lies beneath it.
 *
 * Compare against the portion of the base document path at the scope root's depth, not the spelling of the root.
 * VS Code establishes that the base document belongs to the root. URI spelling differences such as drive-letter case
 * are not normalized here: the path of a link target is derived from the document path, and the path of a picked file
 * comes from {@link normalizeFilePath}, which spells the drive letter the way the document does. Comparison is
 * case-sensitive: a case-insensitive comparison could mistake a differently spelled directory for an in-scope directory
 * on a case-sensitive file system.
 *
 * @param targetPath The target path, with a drive letter spelled the way the document does.
 * @param documentPath The base document URI path.
 * @param scopeDepth The depth of the scope root.
 * @returns `true` if the target is within scope.
 */
export function isPathWithinScope(
  targetPath: string,
  documentPath: string,
  scopeDepth: number,
): boolean {
  const targetSegments = toPathSegments(targetPath);
  // Only targets shallower than the scope root are outside scope. The root itself passes as within scope, and the
  // link target check before opening reveals that it is not a file. This treats every link to a directory with the
  // same reason, whether or not that directory is the scope root.
  if (targetSegments.length < scopeDepth) {
    return false;
  }

  // The root is an ancestor of the base document, so the document always has segments through the root depth.
  const documentSegments = toPathSegments(documentPath);
  for (let index = 0; index < scopeDepth; index += 1) {
    if (targetSegments[index] !== documentSegments[index]) {
      return false;
    }
  }
  return true;
}
