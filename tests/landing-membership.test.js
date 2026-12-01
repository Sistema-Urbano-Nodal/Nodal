import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html=readFileSync(new URL('../web/pages/index.html',import.meta.url),'utf8');
const card=className=>html.split('<article class="'+className+'">')[1].split('</article>')[0];
const keys=markup=>[...markup.matchAll(/<li data-i18n="([^"]+)"/g)].map(([,key])=>key);

test('free and Founder plans separate their different levels of access, with their own enrollment links',()=>{
  const free=card('plan'), founder=card('plan plan-pro');
  assert.deepEqual(keys(free),['home.freeProfile','home.freeNews','home.freeDesign','home.freeChelas','home.freeTraining']);
  assert.match(free,/login\.html\?next=\/dashboard\.html#signupForm/);
  assert.deepEqual(keys(founder),['home.founderBadge','home.founderNews','home.founderMentors','home.founderChelas','home.founderTraining','home.founderProjects']);
  assert.match(founder,/S\/ 499 per year/);
  assert.match(founder,/Equivalent to S\/ 41\.58 per month/);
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
  assert.match(html,/<details>\s*<summary data-i18n="home\.faqMonthly">/);
});
