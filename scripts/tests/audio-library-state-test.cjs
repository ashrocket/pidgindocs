// Regression checks for clipboard boundaries and delayed library responses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const req = createRequire(path.resolve(__dirname, '../../server/package.json'));
const { buildSync } = req('esbuild');
const { chromium, expect } = req('@playwright/test');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-library-state-'));
const source = process.env.AUDIO_PAGE_ENTRY || 'server/src/core/audio/page.ts';
const core = source.includes('/core/'), hosted = source.includes('/legacy/');
const failures = [];
async function check(name, run) {
  try { await run(); console.log('PASS '+name); }
  catch (error) { failures.push(name+': '+error.message); console.error('FAIL '+name+': '+error.message); }
}
const item = (id,title,status='processing') => ({id,title,status,kind:'narration',mode:'full',web_url:'/audio/'+id,stream_url:'/api/audio/'+id+'/stream',created_at:'2026-11-30T00:00:00Z'});
(async () => {
  buildSync({entryPoints:[path.resolve(__dirname,'../..',source)],bundle:true,platform:'node',format:'cjs',outfile:path.join(scratch,'page.cjs')});
  const renderer = req(path.join(scratch,'page.cjs'));
  const render = renderer.audioLibraryPage || renderer.audioPage;
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
  try {
    const page=await browser.newPage(), posts=[], pending=[], errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>dialog.accept());
    const initial=[item('aud_draft','Draft item'),item('aud_rename','Original name'),item('aud_delete','Delete item')];
    const html=await render({items:initial,next_cursor:'older'}).text();
    await page.route('https://library-state.test/**',async route=>{
      const request=route.request(),url=new URL(request.url());
      const json=data=>route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
      if(url.pathname==='/audio')return route.fulfill({contentType:'text/html',body:html});
      if(url.pathname==='/api/audio'&&request.method()==='POST'){
        posts.push({type:request.headers()['content-type'],body:request.postData()});
        return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({ok:true,data:{audio:item('aud_upload'+posts.length,url.searchParams.get('title')||'Pasted','ready')}})});
      }
      if(url.pathname==='/api/audio')return json({items:[item('aud_older1','Older first','ready'),item('aud_older2','Older second','ready')],next_cursor:null});
      const id=url.pathname.match(/^\/api\/audio\/(aud_\w+)$/)?.[1];
      if(id&&request.method()==='PATCH')return json({audio:item(id,request.postDataJSON().title)});
      if(id&&request.method()==='DELETE')return json({deleted:true});
      if(id){
        const before=initial.find(audio=>audio.id===id);
        if(before){await new Promise(resolve=>pending.push(resolve));return json({audio:{...before,status:'ready'}});}
      }
      return json({items:[],agents:[],connections:[],favorites:[],next_cursor:null});
    });
    await page.goto('https://library-state.test/audio');
    await check('navigation search paste stays private',async()=>{
      if(hosted)await page.locator('[data-pgn-open]').first().click();
      else await page.evaluate(()=>window.appNav.open());
      const input=page.locator('[role=combobox]');
      await input.waitFor();
      const prevented=await input.evaluate(el=>{
        const data=new DataTransfer();data.setData('text/plain','Private search only');
        const event=new ClipboardEvent('paste',{bubbles:true,composed:true,cancelable:true,clipboardData:data});
        el.dispatchEvent(event);return event.defaultPrevented;
      });
      await page.waitForTimeout(100);
      assert.equal(prevented,false);assert.equal(posts.length,0);
    });
    await page.keyboard.press('Escape');
    const card=id=>page.locator('#audio-list > [data-id="'+id+'"]');
    await expect.poll(()=>pending.length).toBe(3);
    if(!hosted){
      await card('aud_draft').locator('.agent-reply > summary').click();
      await card('aud_draft').locator('.agent-reply-form > .agent-reply-field textarea').fill('Keep my agent reply');
    }
    await card('aud_rename').locator('.rename-toggle').click();
    await card('aud_rename').locator('.rename-form input').fill('Saved new name');
    await card('aud_rename').locator('.rename-form button[type=submit]').click();
    await expect(card('aud_rename').locator(core?'h2':'.title > a')).toHaveText('Saved new name');
    if(!core){await card('aud_delete').getByRole('button',{name:'Delete',exact:true}).click();await expect(card('aud_delete')).toHaveCount(0);}
    pending.splice(0).forEach(resolve=>resolve());await page.waitForTimeout(200);
    await check('delayed poll cannot undo a saved name',()=>expect(card('aud_rename').locator(core?'h2':'.title > a')).toHaveText('Saved new name',{timeout:1000}));
    if(!core)await check('delayed poll cannot recreate a deleted item',()=>expect(card('aud_delete')).toHaveCount(0,{timeout:1000}));
    if(!hosted)await check('delayed poll preserves an agent reply draft',()=>expect(card('aud_draft').locator('.agent-reply-form > .agent-reply-field textarea')).toHaveValue('Keep my agent reply',{timeout:1000}));
    await page.getByRole('button',{name:'Show more',exact:true}).click();
    await check('older results retain list order',async()=>{
      await expect(card('aud_older2')).toBeVisible();
      const ids=await page.locator('#audio-list > *').evaluateAll(nodes=>nodes.map(node=>node.dataset.id));
      assert.deepEqual(ids.slice(-2),['aud_older1','aud_older2']);
    });
    for(const [type,name,expected] of [['audio/m4a','Alias.m4a','audio/mp4'],['audio/wave','Alias.wav','audio/wav'],['binary/octet-stream','Generic.wav','audio/wav']]){
      await check('supported upload alias '+type,async()=>{
        const before=posts.length;
        await page.locator('#file').setInputFiles({name,mimeType:type,buffer:Buffer.from('synthetic audio')});
        await expect.poll(()=>posts.length,{timeout:1500}).toBe(before+1);
        assert.equal(posts.at(-1).type,expected);
        await expect(page.locator('#audio-drop')).not.toHaveAttribute('aria-busy','true');
      });
    }
    assert.deepEqual(errors,[]);await page.close();
  } finally { await browser.close(); }
  assert.deepEqual(failures,[]);
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>fs.rmSync(scratch,{recursive:true,force:true}));
