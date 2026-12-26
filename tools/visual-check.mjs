// Optional local browser regression against the repository's isolated test server.
// Only a disposable test account and a deterministic click-counter fixture are used.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Client,startServer,ask} from '../test/helpers.js';
import {openVault} from '../server/lib/vault.js';

async function main() {
  const {chromium}=createRequire(import.meta.url)('playwright');
  const browser=await chromium.launch();
  let srv;
  try {
    srv=await startServer();
    const c=new Client(srv.base);
    const reg=await c.post('/api/auth/register',{username:'preview',password:'test-account-2026',email:'preview@example.com',birth:'1990-04-04',lang:'ru'});
    assert.equal(reg.status,201);
    const outbox=path.join(srv.dir,'outbox');
    const msg=openVault(srv.dir).readSync(path.join(outbox,fs.readdirSync(outbox).find(x=>x.endsWith('.eml')))).toString();
    const b64=msg.split(/Content-Type: text\/plain[^\n]*\r?\n(?:Content-Transfer-Encoding: base64\r?\n)?\r?\n/)[1]?.split(/\r?\n--/)[0];
    const code=Buffer.from(b64,'base64').toString().match(/\b\d{6}\b/)?.[0];
    assert.equal((await c.post('/api/auth/verify',{code})).status,200);
    const chat=(await c.post('/api/chats',{})).data.chat;
    const turn=await ask(c,chat.id,'Create a small page with a click counter');
    assert.equal(turn.message.status,'done');
    assert.ok(turn.message.checks.some(x=>x.kind==='syntax' && x.ok));
    const context=await browser.newContext({viewport:{width:1360,height:840},reducedMotion:'reduce',serviceWorkers:'block'});
    await context.addCookies(c.cookie.split('; ').map(pair=>{
      const [name,value]=pair.split('=');
      return {url:srv.base,name,value};
    }));
    await context.route('**/*',route=>new URL(route.request().url()).origin===srv.base?route.continue():route.abort());
    const page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const target=fs.mkdtempSync(path.resolve('visual-check-'));
    await page.goto(srv.base+'/');
    await page.waitForFunction(()=>document.querySelector('.intro-film video')?.currentTime>0.15);
    const intro=page.locator('.intro-film video');
    assert.ok(await intro.evaluate(v=>v.autoplay && v.loop && v.muted && v.playsInline &&
      !v.controls && !v.paused && v.tabIndex===-1 && getComputedStyle(v).pointerEvents==='none'));
    await page.screenshot({path:path.join(target,'intro.png')});
    assert.equal(await page.locator('.intro-lineup li').count(),3);
    assert.equal(await page.locator('.intro-actions button').count(),2);
    // Theme rules for plain buttons must never repaint either welcome action.
    const labels = await page.locator('.intro-actions button').allInnerTexts();
    assert.deepEqual(labels,['Попробовать модели 1.7','Позже']);
    const root=page.locator('html');
    const saved=await root.evaluate(el=>['theme','perf','glass'].map(k=>el.dataset[k]??null));
    for (const theme of ['light','dark']) for (const perf of ['high','low']) for (const glass of ['on','off']) {
      await root.evaluate((el,options)=>Object.assign(el.dataset,options),{theme,perf,glass});
      await page.waitForFunction(()=>{
        const [next,later]=[...document.querySelectorAll('.intro-actions button')].map(b=>getComputedStyle(b));
        return next.color==='rgb(24, 24, 24)' && ['rgb(241, 241, 241)','rgb(255, 255, 255)'].includes(next.backgroundColor)
          && later.color==='rgb(255, 255, 255)' && ['rgb(59, 59, 59)','rgb(72, 72, 72)'].includes(later.backgroundColor);
      },null,{timeout:2000});
    }
    await root.evaluate((el,attrs)=>['theme','perf','glass'].forEach((key,i)=>{
      if (attrs[i]===null) delete el.dataset[key]; else el.dataset[key]=attrs[i];
    }),saved);
    await page.locator('.intro-next').click();
    await page.locator('.generation').waitFor({state:'detached'});
    await page.locator('.mp-row.active').waitFor();
    const checkDiamonds = async () => {
      const rows = await page.locator('.mp-row .mp-top').evaluateAll(nodes => nodes.map(n => [
        n.querySelectorAll('.gems > svg').length, n.querySelectorAll('.gems > svg.on').length,
        n.querySelector('b').previousElementSibling.matches('.gems')
      ]));
      assert.deepEqual(rows,[1,2,3,4].map(tier=>[4,tier,true]));
    };
    await checkDiamonds();
    await page.keyboard.press('Escape');
    await page.reload();
    await page.locator('.mp-chip').first().click();
    assert.equal(await page.locator('.generation').count(),0);
    assert.deepEqual(await page.locator('.mp-row .mp-top b').allTextContents(),
      ['Opal 1.7','Quartz 1.7','Topaz 1.7','Sapphire 1.7']);
    await page.screenshot({path:path.join(target,'profiles.png')});
    const active = await page.locator('.mp-row.active').getAttribute('data-model');
    await page.locator('[data-generation="previous"]').click();
    assert.equal(await page.locator('.mp-row.active').count(),0);
    await page.locator('[data-generation="current"]').click();
    assert.equal(await page.locator('.mp-row.active').getAttribute('data-model'),active);
    await page.locator('[data-generation="current"]').press('ArrowRight');
    for (const version of ['1.6','1.5','1']) {
      await page.locator(`.mg-versions [data-value="${version}"]`).click();
      await checkDiamonds();
      assert.deepEqual(await page.locator('.mp-row .mp-top b').allTextContents(),
        ['Opal','Quartz','Topaz','Sapphire'].map(name=>name+' '+version));
      const targetId = 'quartz-'+version;
      await page.locator(`[data-model="${targetId}"]`).click();
      assert.equal(await page.locator('.mp-row.active').getAttribute('data-model'),targetId);
      await page.screenshot({path:path.join(target,'generation-'+version+'.png')});
    }
    await page.locator('[data-generation="current"]').click();
    await page.locator(`[data-model="${active}"]`).click();
    await page.keyboard.press('Escape');
    await page.goto(srv.base+'/c/'+chat.id);
    await page.locator('.msg.assistant').first().waitFor();
    if (!await page.locator('iframe.pp-frame').first().isVisible()) await page.locator('.proj-btn').first().click();
    const frame=page.frameLocator('iframe.pp-frame').first();
    await frame.locator('#btn').waitFor();
    await page.screenshot({path:path.join(target,'01-project.png')});
    await frame.locator('#btn').click();
    assert.match(await frame.locator('#count').innerText(),/1$/);
    await page.screenshot({path:path.join(target,'02-interaction.png')});
    assert.deepEqual(errors,[]);
    console.log(target);
  } finally { await browser.close(); await srv?.stop(); }
}
main().catch(e=>{ console.error(e.message); process.exitCode=1; });
