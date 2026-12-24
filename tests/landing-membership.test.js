import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {preparePageHtml} from '../server/page-shell.js';

const source=readFileSync(new URL('../web/pages/index.html',import.meta.url),'utf8');
const html=preparePageHtml(source,{enrollmentOpen:true});
const card=className=>html.split('<article class="'+className+'">')[1].split('</article>')[0];
const keys=markup=>[...markup.matchAll(/<li data-i18n="([^"]+)"/g)].map(([,key])=>key);

test('free and Founder plans separate their different levels of access, with their own enrollment links',()=>{
  const free=card('plan'), founder=card('plan plan-pro');
  assert.deepEqual(keys(free),['home.freeProfile','home.freeNews','home.freeDesign','home.freeChelas','home.freeTraining']);
  assert.match(free,/login\.html\?next=\/dashboard\.html#signupForm/);
  assert.deepEqual(keys(founder),['home.founderBadge','home.founderNews','home.founderMentors','home.founderChelas','home.founderTraining','home.founderProjects']);
  assert.doesNotMatch(founder,/class="(?:price|plan-monthly)"|home\.founder(?:Price|Monthly)/);
  assert.match(founder,/href="fundadores\.html" data-i18n="home\.apply"/);
  assert.doesNotMatch(free+founder,/href="payments|data-billing-/);
});

test('the organisation card retains its native contact fallback',()=>{
  const org=card('plan plan-org');
  assert.match(org,/id="partners"/);
  assert.deepEqual([...org.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([,href])=>href),['#nodos']);
  assert.match(org,/id="nodeRequestOpen"/);
  assert.match(html,/id="nodos"/);
});

test('the hero and closing band invite an application to the public offer, with a single action in each',()=>{
  for(const id of ['home','join']){
    const section=html.split('id="'+id+'">')[1].split('</section>')[0];
    assert.deepEqual([...section.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([,href])=>href),['fundadores.html']);
    assert.match(section,/data-i18n="home\.apply"/);
  }
  assert.match(html,/Applications close on 11 January 2027/);
  assert.doesNotMatch(html,/home\.faqMonthly|S\/\s*\d|41[.,]58/);
});

test('the paused homepage keeps Founder benefits and community controls, with no enrollment links or prices',()=>{
  const paused=preparePageHtml(source,{enrollmentOpen:false});
  assert.match(paused,/Founders Membership · Coming soon/);
  const founder=paused.split('<article class="plan plan-pro">')[1].split('</article>')[0];
  assert.equal(founder.split('</ul>')[0],card('plan plan-pro').split('</ul>')[0]);
  assert.match(founder,/<\/ul>\s*<p class="plan-coming-soon" data-i18n="mem\.fund\.soon">Coming soon<\/p>\s*$/);
  assert.doesNotMatch(founder,/<a |<button|href=|onclick|tabindex|role="button"|class="price"/i);
  assert.doesNotMatch(paused,/<template|payments\.html|fundadores\.html|join the 2027|apply for|applications close|11 January|S\/\s*\d|regular rate|home\.apply|home\.faq/i);
  assert.match(paused,/href="community.html" data-i18n="hero.cta2"/);
  assert.match(paused,/href="login.html\?next=\/dashboard.html#signupForm"/);
  assert.match(paused,/id="nodeRequestOpen"/);
  assert.match(paused,/id="graph" aria-describedby="graphHint"/);
  assert.match(paused,/id="graphHint" hidden data-i18n="graph.hint"/);
});
