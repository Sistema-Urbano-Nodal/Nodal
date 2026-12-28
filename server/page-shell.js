// The static build and the HTTP server must agree, including when merchant links are configured.
export const ENROLLMENT_OPEN = process.env.NODAL_ENROLLMENT_OPEN === 'true';

export function enrollmentPage(pathname, enrollmentOpen = ENROLLMENT_OPEN) {
  return !enrollmentOpen && pathname === '/terminos-fundadores.html' ? '/fundadores.html' : pathname;
}

// Select whole, non-nested template blocks before sending HTML. This also covers
// metadata, visitors without JavaScript and the first paint before localization.
export function preparePageHtml(html, { pilotMode = true, enrollmentOpen = ENROLLMENT_OPEN, googleSignIn = false } = {}) {
  const state = enrollmentOpen ? 'open' : 'paused';
  return html
    .replace(/<template data-enrollment="(open|paused)">([\s\S]*?)<\/template>/g,
      (_, when, content) => when === state ? content : '')
    // Sign-in with Google appears only where the server can finish it (createApp's googleLive); everywhere else,
    // the static build included, the block is left out.
    .replace(/<template data-google="on">([\s\S]*?)<\/template>/g, (_, content) => googleSignIn ? content : '')
    .replace(/(<html\b[^>]*?\sdata-enrollment)(?:="[^"]*")?(?=[\s>])/i, `$1="${state}"`)
    .replace(/(<html\b[^>]*?\sdata-pilot)(?:="[^"]*")?(?=[\s>])/i, `$1="${Boolean(pilotMode)}"`);
}
