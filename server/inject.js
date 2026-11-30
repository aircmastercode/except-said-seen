// Put the recorder into an HTML document as its very first script, so it is installed
// before any of the page's own code runs (it wraps fetch, XHR and console).

const TAG = '<script src="/__expect__/recorder.js" data-expect-recorder></script>';

export function injectRecorder(html, { src = '/__expect__/recorder.js' } = {}) {
  const tag = src === '/__expect__/recorder.js' ? TAG : `<script src="${src}" data-expect-recorder></script>`;
  if (html.includes('data-expect-recorder')) return html;
  // After <head ...> when there is one; otherwise after <html ...> or the doctype; otherwise at the very top.
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return html.slice(0, root.index + root[0].length) + tag + html.slice(root.index + root[0].length);
  const doctype = /<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype.index + doctype[0].length) + tag + html.slice(doctype.index + doctype[0].length);
  return tag + html;
}

export function looksLikeHtml(contentType) {
  return /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(String(contentType || ''));
}
