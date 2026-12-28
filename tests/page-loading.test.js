import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {staticSourcePath} from '../server/server.js';
import {SERVER_PAGES} from '../scripts/build-static.js';

const ROOT=path.resolve(import.meta.dirname,'..');
const pages=()=>readdirSync(path.join(ROOT,'web/pages')).filter(name=>name.endsWith('.html')).map(name=>[name,readFileSync(path.join(ROOT,'web/pages',name),'utf8')]);

test('credential forms cannot submit a native GET while application scripts are pending',()=>{
  for(const [name,html] of pages().filter(([name])=>['login.html','reset-password.html','accept-invitation.html'].includes(name))){
    for(const form of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)){
      assert.match(form[1],/method="post"/,`${name}: credentials must never fall back to a URL query`);
      if(name!=='accept-invitation.html')assert.match(form[2],/<button\b(?=[^>]*type="submit")(?=[^>]*\bdisabled)[^>]*>/,`${name}: wait for submit handlers before enabling the form`);
    }
  }
});

test('startup scripts are discovered in the head and execute after parsing in dependency order',()=>{
  for(const [name,html] of pages()){
    const headEnd=html.indexOf('</head>');
    const scripts=[...html.matchAll(/<script\b([^>]*\bsrc="([^"]+)"[^>]*)><\/script>/g)];
    for(const script of scripts){
      assert.ok(script.index<headEnd,`${name}: ${script[2]} must be discovered in the head`);
      if(name==='accept-invitation.html'&&script[2].startsWith('accept-invitation.js')){
        assert.doesNotMatch(script[1],/\b(?:defer|async)\b/,'invitation tokens must be removed before other resources');
        assert.ok(script.index<html.indexOf('<link'),'invitation capture must remain before resource links');
      }else if(script[2].startsWith('locale.js?')){
        assert.doesNotMatch(script[1],/\b(?:defer|async)\b/,'the language preference must be read before the body can paint');
      }else{
        assert.match(script[1],/\bdefer\b/,`${name}: ${script[2]} must wait for the parsed DOM`);
        assert.doesNotMatch(script[1],/\basync\b/,`${name}: dependencies require deterministic execution`);
      }
    }
    const files=scripts.map(script=>script[2].split('?')[0]);
    const before=(first,second)=>{if(files.includes(second))assert.ok(files.indexOf(first)>=0&&files.indexOf(first)<files.indexOf(second),`${name}: ${first} must precede ${second}`);};
    before('locale.js','i18n.js');before('locale.js','invitation-i18n.js');
    before('pilot-i18n.js','pilot.js');before('pilot.js','courses.js');before('pilot.js','teaching.js');
    // node-request.js reads nodalI18n.lang for the language it sends and subscribes to its changes.
    for(const file of ['app.js','dashboard.js','globe.js','node-request.js'])before('i18n.js',file);
    before('i18n.js','auth.js');before('recovery-i18n.js','password-recovery.js');
    // The console strings are merged by i18n.js when it runs, so they must already be there.
    if(files.includes('i18n-dashboard.js')){assert.ok(files.includes('i18n.js'),`${name}: i18n-dashboard.js needs i18n.js`);before('i18n-dashboard.js','i18n.js');}
    before('coastline.js','globe.js');before('globe-geo.js','globe.js');
    if(name==='dashboard.html'){
      before('location-check.js','dashboard.js');before('fiiu-ui.js','fiiu-hubs.js');
      // The globe and its 195 KB coastline are not in the head: dashboard.js inserts them as the network band nears
      // (tests/dashboard-console-ui.test.js), so they never hold DOMContentLoaded or the festival block back.
      for(const file of ['coastline.js','globe-geo.js','globe.js'])assert.ok(!files.includes(file),`dashboard.html: ${file} loads on approach, from dashboard.js`);
    }
  }
});

test('dashboard.js inserts the globe scripts in dependency order, with their cache keys',()=>{
  const js=readFileSync(path.join(ROOT,'web/scripts/dashboard.js'),'utf8');
  const list=js.match(/const scripts = \[([^\]]+)\];/)?.[1]||'';
  const files=[...list.matchAll(/'([^'?]+)\?v=[^']+'/g)].map(match=>match[1]);
  assert.deepEqual(files,['coastline.js','globe-geo.js','globe.js'],'globe.js reads window.NODAL_COASTLINE and window.NodalGeo when it starts');
  assert.match(js,/script\.async = false;/,'an inserted script is async by default, which would break that order');
});

test('Montserrat is available locally before first use, with no external font stylesheet',()=>{
  for(const [name,html] of pages()){
    assert.doesNotMatch(html,/fonts\.(?:googleapis|gstatic)\.com/,`${name}: fonts must load from this origin`);
    assert.match(html,/<link\b[^>]*href="fonts\.css(?:\?[^\"]*)?"[^>]*>/,`${name}: local font stylesheet is required`);
    assert.match(html,/<link\b[^>]*rel="preload"[^>]*href="assets\/fonts\/montserrat-v31-latin-normal\.woff2"[^>]*as="font"[^>]*crossorigin/,`${name}: preload must use the same anonymous font request`);
    // Server pages get the policy, font-src included, from the header (tests/page-csp.test.js); a CDN page keeps a meta.
    const meta=html.match(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/)?.[0];
    if(meta)assert.match(meta,/font-src 'self'/,`${name}: page CSP must permit local fonts`);
    else assert.ok(SERVER_PAGES.includes(name),`${name}: a page served from the CDN needs its CSP meta`);
  }
  const css=readFileSync(path.join(ROOT,'web/styles/fonts.css'),'utf8');
  const urls=[...css.matchAll(/url\(['"]?(\/assets\/fonts\/[^)'" ]+)['"]?\)/g)].map(match=>match[1]);
  assert.equal(new Set(urls).size,4,'normal and italic each have Latin and Latin-ext subsets');
  assert.equal((css.match(/font-weight:\s*100 900/g)||[]).length,4,'all faces preserve variable weights including 650');
  assert.equal((css.match(/font-display:\s*swap/g)||[]).length,4);
  assert.match(css,/U\+0*000-00FF/i,'Latin includes Portuguese and Spanish accents');
  assert.match(css,/U\+0100-02BA/i,'extended Latin coverage remains available');
  const build=readFileSync(path.join(ROOT,'scripts/build-static.js'),'utf8');
  const config=JSON.parse(readFileSync(path.join(ROOT,'vercel.json'),'utf8'));
  for(const url of ['/fonts.css',...urls]){
    const file=staticSourcePath(url);
    assert.ok(file,`${url} must be served by the application`);
    const data=readFileSync(file);
    if(url.endsWith('.woff2'))assert.equal(data.subarray(0,4).toString(),'wOF2',`${url} must be a WOFF2 font`);
    assert.ok(build.includes(path.basename(url)),`${url} must be included in the static build`);
    assert.ok(config.headers.some(route=>new RegExp(`^${route.source}$`).test(url)),`${url} must have deployment cache headers`);
    if(url.endsWith('.woff2')){
      // Later Vercel rules override earlier ones, as for the email images. Font files are versioned by name (v31).
      const headers=Object.fromEntries(config.headers.filter(route=>new RegExp(`^${route.source}$`).test(url)).flatMap(route=>route.headers.map(({key,value})=>[key.toLowerCase(),value])));
      assert.match(headers['cache-control'],/max-age=31536000, immutable/,`${url}: fonts never change under the same name`);
      assert.equal(headers['cross-origin-resource-policy'],'same-origin',url);
    }
  }
  assert.match(readFileSync(path.join(ROOT,'web/assets/fonts/OFL.txt'),'utf8'),/SIL OPEN FONT LICENSE/);
});

test('the course prototype notice is absent from every page',()=>{
  for(const [name,html] of pages()) assert.doesNotMatch(html,/data-pilot-banner|class="pilot-notice"/,name);
});

/* The programme's first read is the public, CDN-cached news page. Asked for in the head, it downloads alongside the
   scripts instead of after all of them. Chromium reuses a preload only for the same URL in the same mode: fetch()'s
   default (cors, same-origin credentials) is what crossorigin (anonymous) asks for. The per-member registration
   read is not preloaded: a browser that cannot match a preload asks twice, against that member's rate budget. */
test('the festival page asks for the programme while its scripts download, in the form fiiu.js reuses',()=>{
  const html=readFileSync(path.join(ROOT,'web/pages/fiiu.html'),'utf8');
  const head=html.slice(0,html.indexOf('</head>'));
  const preloads=[...head.matchAll(/<link\b[^>]*\brel="preload"[^>]*\bas="fetch"[^>]*>/g)].map(match=>match[0]);
  assert.deepEqual(preloads,['<link rel="preload" href="/api/fiiu?kind=news" as="fetch" crossorigin>']);
  assert.ok(head.indexOf(preloads[0])<head.indexOf('<script'),'listed before the blocking locale.js');
  assert.match(readFileSync(path.join(ROOT,'web/scripts/fiiu.js'),'utf8'),/\bapi\('\/api\/fiiu\?kind=news'\)/,'fiiu.js reads the same URL');
  const ui=readFileSync(path.join(ROOT,'web/scripts/fiiu-ui.js'),'utf8');
  const call=ui.slice(ui.indexOf('response=await fetch(path,'),ui.indexOf('\n',ui.indexOf('response=await fetch(path,')));
  assert.ok(call,'fiiu-ui.js api() is where the read happens');
  assert.doesNotMatch(call,/\b(?:mode|credentials|cache|integrity)\s*:/,'a GET keeps the defaults the preload was made with');
});

test('every page with the site header shows the node logo beside the wordmark, so the bar is the same height everywhere',()=>{
  const withHeader=pages().filter(([,html])=>/<header\b[^>]*\bclass="navbar"/.test(html));
  assert.ok(withHeader.length>=18,'the site header is on the public, account and organiser pages');
  for(const [name,html] of withHeader){
    // The mark is either drawn by script.js into the empty #net, or delivered as a finished drawing (Founders, opportunities).
    assert.match(html,/<a class="brand"[^>]*>\s*<svg (?:id="net" )?class="brand-mark" viewBox="0 0 120 130" aria-hidden="true">[\s\S]*?<\/svg>\s*<img class="brand-wordmark"/,name+' has the mark before the wordmark');
    if(html.includes('<svg id="net"'))assert.match(html,/<script defer src="script\.js\?v=\d+"><\/script>/,name+' loads the script that draws the mark');
    // A page whose mark script.js draws names itself: without a page name the mark would float as on the home page.
    if(html.includes('<svg id="net"'))assert.match(html,/<body\b[^>]*\bdata-page="[^"]+"/,name+' names itself');
    else assert.match(html,/<svg class="brand-mark"[^>]*>\s*<g\b/,name+' delivers the drawing itself');
  }
  // Sign-in, payments and the public profile once showed the wordmark alone. They name themselves, so the mark is drawn once
  // and then stays still: only the home page keeps it floating.
  const named=Object.fromEntries(withHeader);
  for(const [name,page] of [['login.html','login'],['payments.html','payments'],['profile.html','profile']])assert.match(named[name],new RegExp(`<body class="[^"]+" data-page="${page}">`),name);
  // The password and invitation pages (reached from an email link) show the same brand on their menu-less bar, as a finished
  // drawing: they handle one-time tokens and load no script for it.
  for(const name of ['reset-password.html','accept-invitation.html']){
    const html=readFileSync(path.join(ROOT,'web/pages',name),'utf8');
    assert.match(html,/<a class="recovery-brand"[^>]*><svg class="brand-mark" viewBox="0 0 120 130" aria-hidden="true"><g\b[\s\S]*?<\/svg><img class="brand-wordmark"/,name);
    assert.doesNotMatch(html,/src="script\.js/,name);
  }
  // The wordmark file is white: on these pages' own stylesheet it must be turned dark, or it vanishes on the light bar.
  assert.match(readFileSync(path.join(ROOT,'web/styles/recovery.css'),'utf8'),/\.brand-wordmark\{[^}]*filter:brightness\(0\)/);
  // No page pads the bar to make up for a missing mark.
  assert.doesNotMatch(readFileSync(path.join(ROOT,'web/styles/styles.css'),'utf8'),/\.(?:pay|profile|auth)-page \.navbar/);
});

test('the Knowledge photograph is delivered large enough for sharp screens and carries its credit',()=>{
  const html=readFileSync(path.join(ROOT,'web/pages/knowledge.html'),'utf8');
  const [tag]=html.match(/<img\b[^>]*class="hub-art"[^>]*>/)||[];
  assert.ok(tag,'the page delivers the photograph');
  const candidates=[...(tag.match(/srcset="([^"]+)"/)?.[1]||'').matchAll(/\/assets\/([\w.-]+) (\d+)w/g)].map(([,file,width])=>[file,Number(width)]);
  assert.ok(candidates.length>=2,'a small file for phones and a large one for the band beside the title');
  // The band's photograph is up to 669 points wide and 420 tall, and most screens draw two pixels per point.
  assert.ok(Math.max(...candidates.map(([,width])=>width))>=1300,'the largest file covers the band on a sharp screen');
  assert.match(tag,/\bsizes="[^"]+"/,'the browser is told how wide the photograph is drawn, so it can pick a file');
  // A lossy WebP's frame header holds its pixel size: two 14-bit numbers after the start code.
  const pixels=file=>{const bytes=readFileSync(file);assert.equal(bytes.toString('latin1',12,16),'VP8 ',`${file} is a lossy WebP`);return [bytes.readUInt16LE(26)&0x3fff,bytes.readUInt16LE(28)&0x3fff];};
  for(const [file,width] of candidates){
    const source=path.join(ROOT,'web/assets/optimized',file);
    assert.ok(existsSync(source),`${file} is in the repository`);
    assert.ok(staticSourcePath('/assets/'+file),`${file} is served`);
    assert.equal(pixels(source)[0],width,`${file} is as wide as the page tells the browser`);
  }
  const [largest]=candidates.sort(([,a],[,b])=>b-a)[0],[width,height]=pixels(path.join(ROOT,'web/assets/optimized',largest));
  assert.ok(tag.includes(`src="/assets/${largest}"`)&&tag.includes(`width="${width}" height="${height}"`),'the fallback is the large file, with its own proportions');
  // CC BY-SA 4.0 asks for the author, the licence, the source and a note that the picture was changed, with the picture.
  const credit=html.match(/<p class="hub-art-credit">([\s\S]*?)<\/p>/)?.[1]||'';
  assert.match(credit,/data-fiiu-text="photoCropped"/);
  assert.match(credit,/href="https:\/\/commons\.wikimedia\.org\/wiki\/File:[^"]+"[^>]*>Steffen Schmitz</);
  assert.match(credit,/href="https:\/\/creativecommons\.org\/licenses\/by-sa\/4\.0\/"[^>]*>CC BY-SA 4\.0</);
  assert.match(readFileSync(path.join(ROOT,'web/scripts/fiiu-ui.js'),'utf8'),/photoCropped:\['Photo, cropped','Foto recortada','Foto recortada'\]/);
});

test('the sign-in page stands its forms beside a photograph of a city, and offers only what it can do',()=>{
  const read=file=>readFileSync(path.join(ROOT,file),'utf8');
  const html=read('web/pages/login.html'),strings=read('web/scripts/recovery-i18n.js'),home=read('web/scripts/i18n.js');
  // The picture is decoration (no text alternative), offered at two sizes, and not fetched where the panel is not shown.
  const photo=html.match(/<div class="auth-panel">\s*(<img class="auth-photo"[^>]*>)/)?.[1]||'';
  assert.match(photo,/ srcset="\/assets\/signin-city-1000\.webp 1000w, \/assets\/signin-city\.webp 2000w" sizes="[^"]+"/);
  assert.match(photo,/ loading="lazy" decoding="async" alt="">$/);
  for(const file of ['signin-city.webp','signin-city-1000.webp']){assert.ok(existsSync(path.join(ROOT,'web/assets/optimized',file)),file);assert.ok(staticSourcePath('/assets/'+file),file+' is served');}
  // Its sentence about NODAL is the home page's own, word for word in the three languages: nothing new is claimed here.
  const about=strings.match(/\n\s*about:\['([^']+)','([^']+)','([^']+)'\]/)?.slice(1);
  assert.ok(about,'the about row');
  assert.equal(about[0],read('web/pages/index.html').match(/data-i18n="home\.about1">([^<]+)</)[1]);
  assert.deepEqual(about.slice(1),[...home.matchAll(/'home\.about1': "([^"]+)"/g)].map(([,text])=>text));
  assert.ok(html.includes(`<p data-recovery-text="about">${about[0]}</p>`),'the page delivers the English before the scripts run');
  // Every field has its own label, and each password field its eye: a button that never submits the form.
  for(const id of ['loginEmail','loginPassword','signupName','signupEmail','signupPassword'])assert.match(html,new RegExp(`<label for="${id}" data-i18n="a\\.[a-z]+">[^<]+</label>`),id);
  for(const form of ['login','signup'])assert.ok(html.includes(`<button type="button" class="auth-eye" id="${form}PasswordToggle" aria-controls="${form}Password" aria-pressed="false" aria-label="Show password">`),form);
  for(const key of ['signinLede','signupLede'])assert.match(strings,new RegExp(`\\n\\s*${key}:\\['[^']+','[^']+','[^']+'\\]`),key);
  // "Keep me signed in" does not exist on the server, so it is not offered. Sign-in with Google is offered only by the
  // server, where it can finish it: in the page's source it is one template block in each form, and nothing else names it.
  assert.doesNotMatch(html,/type="checkbox"/i);
  const blocks=[...html.matchAll(/<template data-google="on">([\s\S]*?)<\/template>/g)].map(([,block])=>block);
  assert.equal(blocks.length,2);
  const without=html.replace(/<template data-google="on">[\s\S]*?<\/template>/g,'');
  assert.doesNotMatch(without,/google/i);assert.doesNotMatch(without,/\n[ \t]*\n[ \t]*<a class="auth-switch"/,'left out, the block leaves no empty line');
  for(const [index,form] of ['login','signup'].entries()){
    // A plain link, because the page's policy lets a form go only to this site; Google's mark in its own four colours;
    // and the words beside the mark, in a node of their own, so translating them never removes it.
    assert.ok(blocks[index].trimStart().startsWith('<p class="auth-or" data-recovery-text="or">or</p>'),form);
    assert.match(blocks[index],new RegExp(`<a class="auth-google" id="${form}Google" href="/api/auth/google"><svg class="auth-google-mark" viewBox="0 0 48 48" aria-hidden="true">(?:<path fill="#(?:EA4335|4285F4|FBBC05|34A853)" d="[^"]+"/>){4}</svg><span data-recovery-text="google">Continue with Google</span></a>$`),form);
    assert.ok(html.indexOf(blocks[index])>html.indexOf(`id="${form}Form"`)&&html.indexOf(blocks[index])<html.indexOf('</form>',html.indexOf(`id="${form}Form"`)),`${form}: inside its form, so the form's focus ring applies`);
  }
  for(const key of ['or','google'])assert.match(strings,new RegExp(`\\n\\s*${key}:\\['[^']+','[^']+','[^']+'\\]`),key);
});

