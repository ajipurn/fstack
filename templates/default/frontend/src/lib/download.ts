import { getFile } from "./api";

/**
 * The file name a response's `Content-Disposition` header gives, else `fallback`.
 * `filename*=UTF-8''…` (RFC 6266/5987, non-ASCII names) wins over `filename="…"`. Any folder
 * part and control characters are dropped, so a name can't point outside Downloads.
 */
export function filenameFrom(disposition: string | null | undefined, fallback: string): string {
  if (!disposition) return fallback;
  let name: string | null = null;
  const extended = /filename\*\s*=\s*([\w!#$%&+.^`|~-]+)'[^']*'([^;]+)/i.exec(disposition);
  if (extended) {
    try {
      name = decodeURIComponent(extended[2].trim().replace(/^"(.*)"$/, "$1"));
    } catch {
      name = null; // malformed percent-encoding: try the plain parameter
    }
  }
  if (name === null) {
    const plain = /filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]+))/i.exec(disposition);
    if (plain) name = plain[1] !== undefined ? plain[1].replace(/\\(.)/g, "$1") : plain[2].trim();
  }
  const base = (name ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\p{Cc}/gu, "")
    .trim();
  return base && base !== "." && base !== ".." ? base : fallback;
}

/** Hands a Blob to the browser as a download named `filename`. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers read the URL after click() returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * Downloads an API file (`/api{path}`, GET, with the session cookie) and saves it under the
 * server's file name, else `fallback`. Rejects with an `ApiError` like `api()` does: show it
 * with `notify.error(errorMessage(e))`.
 */
export async function downloadFile(path: string, fallback: string, signal?: AbortSignal): Promise<string> {
  const { blob, headers } = await getFile(path, signal);
  const filename = filenameFrom(headers.get("Content-Disposition"), fallback);
  saveBlob(blob, filename);
  return filename;
}
