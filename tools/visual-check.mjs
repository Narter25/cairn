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
    const turn=await ask(c,chat.id,'Create a small page with a click counter named click-counter.html');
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
    await page.locator('.mp-chip').first().waitFor();
    assert.equal(await page.locator('.generation').count(),0);
    const dock=page.locator('.tabbar');
    assert.equal(await dock.locator('button').count(),4);
    for (const width of [320,390,430]) {
      await page.setViewportSize({width,height:800});
      await page.waitForFunction(()=>document.querySelector('.cmp-card')?.classList.contains('compact'));
      assert.ok(await dock.isVisible());
      assert.ok(await dock.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
        [...el.querySelectorAll('button')].every(b=>b.scrollWidth<=b.clientWidth+1)));
      await dock.locator('[data-tab="artifacts"]').click();
      await page.locator('.artifacts').waitFor();
      assert.equal(await dock.locator('[aria-current]').getAttribute('data-tab'),'artifacts');
      await page.goBack();
      await page.locator('.home').waitFor();
      assert.equal(await dock.locator('[aria-current]').getAttribute('data-tab'),'home');
      await dock.locator('[data-tab="chats"]').click();
      await page.locator('.shell[data-sb="open"]').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.shell[data-sb="closed"]').waitFor();
      await dock.locator('[data-tab="settings"]').click();
      await page.locator('.set-panel').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.set-panel').waitFor({state:'detached'});
      assert.ok(await page.locator('.cmp-input').evaluate(x=>x.offsetHeight<=32 && x.clientWidth>55));
      assert.ok(await page.locator('.cmp-card').evaluate(x=>x.scrollWidth<=x.clientWidth+1));
    }
    await page.setViewportSize({width:1360,height:840});
    await page.locator('.mp-chip').first().click();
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
      ['Opal 1.8','Quartz 1.8','Topaz 1.8','Sapphire 1.8']);
    await page.screenshot({path:path.join(target,'profiles.png')});
    const active = await page.locator('.mp-row.active').getAttribute('data-model');
    await page.locator('[data-generation="previous"]').click();
    assert.equal(await page.locator('.mp-row.active').count(),0);
    await page.locator('[data-generation="current"]').click();
    assert.equal(await page.locator('.mp-row.active').getAttribute('data-model'),active);
    await page.locator('[data-generation="current"]').press('ArrowRight');
    for (const version of ['1.7','1.6']) {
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
    assert.ok(await dock.isHidden());
    assert.equal(await page.locator('.file-card').count(),3);
    await page.locator('.file-card').filter({hasText:'click-counter.html'}).waitFor();
    await page.locator('.rev-preview').click();
    const frame=page.frameLocator('iframe.pp-frame').first();
    await frame.locator('#btn').waitFor();
    await page.screenshot({path:path.join(target,'01-project.png')});
    await frame.locator('#btn').click();
    assert.match(await frame.locator('#count').innerText(),/1$/);
    await page.screenshot({path:path.join(target,'02-interaction.png')});
    await page.locator('.rev-undo').click();
    await page.locator('.modal-foot .primary').click();
    await page.locator('.revision-card').waitFor({state:'hidden'});
    const restored=(await c.get('/api/chats/'+chat.id+'/project')).data;
    assert.deepEqual(restored.files,[]);
    assert.equal(restored.version,2);
    assert.deepEqual(errors,[]);
    console.log(target);
  } finally { await browser.close(); await srv?.stop(); }
}
main().catch(e=>{ console.error(e.message); process.exitCode=1; });
