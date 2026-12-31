/**
 * HTML and RCDATA escaping utilities for SSR and DOM operations.
 * Fast-paths strings containing no escapable characters.
 */

const escapeRE = /["&'<>]/;

/** Escapes `&`, `"`, `'`, `<`, and `>` for safe HTML text and attribute output. */
export function escapeHTML(string: unknown): string {
  const str = typeof string === 'string' ? string : String(string);
  if (str.length === 0) return '';
  const first = str.search(escapeRE);
  if (first === -1) return str;

  let html = '';
  let escaped: string;
  let index: number;
  let lastIndex = 0;
  for (index = first; index < str.length; index++) {
    switch (str.charCodeAt(index)) {
      case 34: // "
        escaped = '&quot;';
        break;
      case 38: // &
        escaped = '&amp;';
        break;
      case 39: // '
        escaped = '&#39;';
        break;
      case 60: // <
        escaped = '&lt;';
        break;
      case 62: // >
        escaped = '&gt;';
        break;
      default:
        continue;
    }

    if (lastIndex !== index) {
      html += str.slice(lastIndex, index);
    }
    lastIndex = index + 1;
    html += escaped;
  }

  return lastIndex !== index ? html + str.slice(lastIndex, index) : html;
}

const rcdataRE = /[&<]/;
const rcdataGlobalRE = /[&<]/g;

export function escapeRCDATA(value: string): string {
  if (!value || !rcdataRE.test(value)) return value || '';
  return value.replaceAll(rcdataGlobalRE, (ch) => (ch === '&' ? '&amp;' : '&lt;'));
}

/** Detects style end tags that can terminate HTML RAWTEXT content early. */
export const STYLE_END_TAG = /<\/style(?=[\t\n\f\r />])/i;
