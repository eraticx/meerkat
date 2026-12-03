/** Local Markdown file destination; line is one-based, null means no source location. */
export interface LocalFileLink {
  readonly path: string;
  readonly line: number | null;
}

const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const WINDOWS_PATH = /^[a-z]:[\\/]/i;
const LINE_SUFFIX = /:(-?\d+)(?::\d+)?$/;

/**
 * Identifies local link candidates before project validation, including malformed file URLs.
 * Web/protocol links, network shares and document-only anchors are left to Markdown.
 */
export function isLocalFileLinkTarget(target: string): boolean {
  const value = target.trim();
  if (!value || value.startsWith("#") || /^[\\/]{2}/.test(value)) return false;
  if (/^file:/i.test(value) || WINDOWS_PATH.test(value)) return true;
  if (!URL_SCHEME.test(value)) return true;

  // A bare filename with an extension and a line suffix resembles a URL scheme.
  // Extensionless names can use ./ to avoid ambiguity with protocols such as tel:116.
  const path = value.split(/[?#]/, 1)[0] ?? "";
  const suffix = LINE_SUFFIX.exec(path);
  return Boolean(suffix && /^[^:/\\]+\.[^.:/\\]+$/.test(path.slice(0, suffix.index)));
}

/**
 * Decodes a local Markdown destination and its :line[:column] or #Lline suffix.
 * Returns null for non-file links, invalid escapes and non-local file URL hosts;
 * project boundaries and invalid numeric line values are checked by their consumers.
 */
export function parseLocalFileLink(target: string): LocalFileLink | null {
  if (!isLocalFileLinkTarget(target)) return null;
  const value = target.trim();
  if (hasControlCharacters(value)) return null;
  let path = value.split(/[?#]/, 1)[0] ?? "";
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && url.hostname !== "localhost") return null;
      path = url.pathname.replace(/^\/([a-z]:\/)/i, "$1");
    } catch {
      return null;
    }
  }
  try {
    path = decodeURIComponent(path).replaceAll("\\", "/");
    if (hasControlCharacters(path)) return null;
  } catch {
    return null;
  }
  const suffix = LINE_SUFFIX.exec(path);
  const fragment = /#L(-?\d+)$/i.exec(value);
  return {
    path: suffix ? path.slice(0, suffix.index) : path,
    line: fragment ? Number(fragment[1]) : suffix ? Number(suffix[1]) : null,
  };
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
