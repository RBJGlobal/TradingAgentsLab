// The exported HTML transcript opens in the user's default browser from a
// file:// path. The renderer builds the document with a strict CSP
// (src/lib/transcript-html.tsx), but main does not rely on that: it puts its
// own CSP meta at the very start of the document before writing it, so it is
// the first thing in <head>. Browsers enforce every CSP they find, so a
// document from the renderer can only be made stricter, never looser: no
// script, no remote load, no form posts.

/** Must match TRANSCRIPT_CSP in src/lib/transcript-html.tsx (tested). */
export const TRANSCRIPT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; object-src 'none'";

export function withTranscriptCsp(html: string): string {
  const body = html.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '');
  return `<!DOCTYPE html>\n<meta http-equiv="Content-Security-Policy" content="${TRANSCRIPT_CSP}">\n${body}`;
}
