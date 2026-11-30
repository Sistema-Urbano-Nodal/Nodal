// The initial flag controls billing links on pages that use the course navigation.
export function preparePageHtml(html, { pilotMode = true } = {}) {
  return html.replace(/(<html\b[^>]*?\sdata-pilot)(?:="[^"]*")?(?=[\s>])/i, (_, attribute) =>
    `${attribute}="${Boolean(pilotMode)}"`);
}
