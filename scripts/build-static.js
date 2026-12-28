import { access, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENROLLMENT_OPEN, enrollmentPage, preparePageHtml } from '../server/page-shell.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const WEB_ROOT = path.join(ROOT, 'web');
const OUTPUT = path.join(ROOT, 'public');
export const STATIC_PAGES = ['opportunities.html', 'privacy.html', 'terminos-fundadores.html', 'fundadores.html'];
// These pages stay on the Node server for authorization, recovery redirects,
// and runtime configuration. Validate them without copying them to the CDN.
export const SERVER_PAGES = ['fiiu.html', 'fiiu-admin.html', 'fiiu-qr.html', 'fiiu-checkin.html', 'fiiu-talk.html', 'fiiu-session.html', 'organisers-only.html', 'community.html', 'resources.html', 'knowledge.html', 'index.html', 'login.html', 'reset-password.html', 'accept-invitation.html', 'dashboard.html', 'messages.html', 'profile.html', 'payments.html', 'admin.html', 'courses.html', 'course.html', 'teaching.html', 'admin-home.html'];
const STATIC_SCRIPTS = [
  'fiiu-ui.js', 'fiiu-live.js', 'fiiu.js', 'fiiu-admin.js', 'fiiu-hubs.js', 'programme-hubs.js', 'fiiu-checkin.js', 'fiiu-qr.js', 'fiiu-talk.js',
  'news-feed.js', 'overview-return.js',
  'buc.js',
  'admin.js',
  'app.js',
  'auth.js',
  'password-recovery.js',
  'recovery-i18n.js',
  'accept-invitation.js',
  'invitation-i18n.js',
  'catalog.js',
  'courses.js',
  'coastline.js',
  'dashboard.js',
  'messages.js',
  'messages-i18n.js',
  'workspace-notifications.js',
  'globe.js',
  'globe-geo.js',
  'i18n.js',
  'i18n-dashboard.js',
  'locale.js',
  'location-i18n.js',
  'location-check.js',
  'nav.js',
  'payments.js',
  'pilot.js',
  'pilot-i18n.js',
  'profile.js',
  'privacy.js',
  'membership-terms.js',
  'fundadores.js',
  'founder-admission.js',
  'script.js',
  'hero-network.js',
  'node-request.js',
  'teaching.js',
  'training.js',
  'training-admin.js',
  'visit.js',
  'admin-nav.js',
  'admin-home.js',
];
const STATIC_STYLES = ['fiiu.css', 'fiiu-talk.css', 'auth.css', 'admin.css', 'catalog.css', 'courses.css', 'training-detail.css', 'dashboard.css', 'messages.css', 'workspace-notifications.css', 'styles.css', 'recovery.css', 'fonts.css', 'locale.css', 'privacy.css', 'terms.css', 'fundadores.css', 'node-request.css', 'admin-nav.css', 'admin-home.css', 'public-pages.css', 'member-workspace.css', 'staff-workspace.css'];
const STATIC_ASSETS = [
  'latam-map.webp',
  'nodal-community.webp',
  'nodal-wordmark.webp',
  'training-city.webp',
  'training-city-684.webp',
  'signin-city.webp',
  'signin-city-1000.webp',
];
// Delivered emails keep using these URLs. Publish revised artwork under a new name.
const STATIC_EMAIL_ASSETS = ['nodal-lockup.png', 'nodal-lockup-dark.png', 'nodal-network-map-v1.png'];
const STATIC_FONTS = [
  'montserrat-v31-latin-normal.woff2',
  'montserrat-v31-latin-ext-normal.woff2',
  'montserrat-v31-latin-italic.woff2',
  'montserrat-v31-latin-ext-italic.woff2',
  'OFL.txt',
];

// Also check HTML rendered by the Node handler. The script and asset
// allowlists cannot prevent accidentally pasting a credential into a file.
const privateSettings = [
  'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
  'FIIU_CHECKIN_SECRET', 'CRON_SECRET', 'EMAIL_SMTP_URL', 'REDIS_URL', 'MERCADOPAGO_LINK_ANNUAL',
  'MERCADOPAGO_LINK_INSTALLMENTS',
];
const credentialPattern = /(?:sb_secret_|[sr]k_live_|whsec_|github_pat_|gh[pousr]_|sbp_)[\w-]{16,}|APP_USR-\d{12,}-|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|eyJ[\w-]{12,}\.eyJ[\w-]{32,}\.[\w-]{24,}|(?:postgres(?:ql)?|smtps?|rediss?):\/\/[^/\s@]+:[^/\s@]+@/;

export function checkBrowserSource(file, source, env = process.env) {
  if (credentialPattern.test(source) || privateSettings.some(key => {
    const value = env[key]?.trim();
    return value?.length >= 12 && source.includes(value);
  })) throw new Error('Private configuration detected in browser source: ' + file);
}

export async function buildStatic({ output = OUTPUT, webRoot = WEB_ROOT, pilotMode = process.env.PILOT_MODE !== 'false', enrollmentOpen = ENROLLMENT_OPEN } = {}) {
  const copies = [
    ...STATIC_SCRIPTS.map(file => [path.join('scripts', file), file]),
    ...STATIC_STYLES.map(file => [path.join('styles', file), file]),
    ...STATIC_ASSETS.map(file => [path.join('assets', 'optimized', file), path.join('assets', file)]),
    ...STATIC_FONTS.map(file => [path.join('assets', 'fonts', file), path.join('assets', 'fonts', file)]),
    ...STATIC_EMAIL_ASSETS.map(file => [path.join('assets', 'email', file), path.join('assets', 'email', file)]),
  ];
  // Fail on a missing source before touching the last build.
  await Promise.all([
    ...SERVER_PAGES.map(file => path.join('pages', file)),
    ...STATIC_PAGES.map(file => path.join('pages', file)),
    ...copies.map(([source]) => source),
  ].map(file => access(path.join(webRoot, file))));
  await Promise.all([
    ...[...SERVER_PAGES, ...STATIC_PAGES].map(file => path.join('pages', file)),
    ...copies.map(([source]) => source).filter(file => /\.(?:js|css)$/.test(file)),
  ].map(async file => checkBrowserSource(file, await readFile(path.join(webRoot, file), 'utf8'))));
  const pages = await Promise.all(STATIC_PAGES.map(async file => [
    file, preparePageHtml(await readFile(path.join(webRoot, 'pages', enrollmentPage('/' + file, enrollmentOpen)), 'utf8'), { pilotMode, enrollmentOpen }),
  ]));

  await mkdir(output, { recursive: true });
  // public/ is generated. Old scripts and HTML must never survive a rebuild:
  // Vercel serves filesystem matches ahead of the authenticated Node routes.
  await Promise.all((await readdir(output)).filter(file => file !== '.gitkeep')
    .map(file => rm(path.join(output, file), { recursive: true, force: true })));
  await mkdir(path.join(output, 'assets', 'fonts'), { recursive: true });
  await mkdir(path.join(output, 'assets', 'email'), { recursive: true });
  await Promise.all([
    ...pages.map(([file, html]) => writeFile(path.join(output, file), html)),
    ...copies.map(([source, destination]) => copyFile(path.join(webRoot, source), path.join(output, destination))),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await buildStatic();
