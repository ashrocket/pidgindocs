// Exercise the actual shared renderer/controller with local synthetic API responses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const req = createRequire(path.resolve(__dirname, '../../server/package.json'));
const { buildSync } = req('esbuild');
const { chromium, expect } = req('@playwright/test');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-intake-'));
(async () => {
  buildSync({ entryPoints: [path.resolve(__dirname, '../../server/src/core/audio/intake.ts')], bundle: true,
    platform: 'node', format: 'cjs', outfile: path.join(scratch, 'intake.cjs') });
  const { AUDIO_INTAKE_CSS, audioIntakeMarkup, audioIntakeScript } = req(path.join(scratch, 'intake.cjs'));
  buildSync({entryPoints:[path.resolve(__dirname,'../../server/src/core/audio/page.ts')],bundle:true,platform:'node',format:'cjs',outfile:path.join(scratch,'page.cjs')});
  const { audioLibraryPage } = req(path.join(scratch,'page.cjs'));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    for (const base of ['', '/owner/project']) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      const page = await context.newPage(), posts = [], patches = [], errors = [];
      let failPost = false, failRename = false, delay = 30;
      page.on('pageerror', e => errors.push(e.message));
      const html = `<!doctype html><html lang="en"><style>*{box-sizing:border-box}body{margin:0;padding:16px;font:16px system-ui;background:#eaf2f2}main{max-width:600px;margin:auto}.card{padding:20px;background:white;border-radius:16px}${AUDIO_INTAKE_CSS}</style><main>${audioIntakeMarkup()}<p id="msg" role="status"></p><div id="results"></div><textarea aria-label="Your reply"></textarea></main><script>${audioIntakeScript(base)}AudioIntake.mount({onAdded:function(audio,receipt){var p=document.createElement('p');p.textContent=audio.title;p.dataset.receipt=JSON.stringify(receipt);document.getElementById('results').prepend(p);}});</script></html>`;
      await page.route('https://intake.test/**', async route => {
        const request = route.request(), url = new URL(request.url());
        const json = (data,status=200) => route.fulfill({status,contentType:'application/json',body:JSON.stringify({ok:status<400,data,error:status>=400?'Synthetic failure':undefined})});
        if (url.pathname === base+'/audio') return route.fulfill({contentType:'text/html',body:html});
        if (url.pathname === base+'/api/audio' && request.method()==='POST') {
          const payload=request.headers()['content-type'].includes('application/json')?request.postDataJSON():null;
          posts.push({payload,body:request.postDataBuffer(),type:request.headers()['content-type']});
          const audio={id:'item-'+posts.length,title:payload?.title||url.searchParams.get('title'),kind:payload?'narration':'upload',status:payload?'processing':'ready'};
          await new Promise(resolve=>setTimeout(resolve,delay));
          return json({audio},failPost?503:payload?202:201);
        }
        if (url.pathname.startsWith(base+'/api/audio/') && request.method()==='PATCH') {
          const payload=request.postDataJSON();patches.push(payload);
          return json({audio:{id:url.pathname.split('/').pop(),title:payload.title,kind:'upload',status:'ready'}},failRename?503:200);
        }
        return route.fulfill({status:404,body:''});
      });
      await page.goto('https://intake.test'+base+'/audio');
      const zone=page.locator('#audio-drop'), input=page.locator('#file'), result=page.locator('#results p').first();
      const state=async value=>expect(zone).toHaveAttribute('data-motion',value);
      async function drag(type,name,event='dragenter') {
        await zone.evaluate((el,{type,name,event})=>{const d=new DataTransfer();d.items.add(new File(['Synthetic contents'],name,{type}));el.dispatchEvent(new DragEvent(event,{bubbles:true,cancelable:true,dataTransfer:d}));},{type,name,event});
      }
      async function paste(text,target=zone) {
        await target.evaluate((el,text)=>{const d=new DataTransfer();d.setData('text/plain',text);el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:d}));},text);
      }
      await expect(page.getByLabel('Audio name',{exact:true})).toBeHidden();
      await expect(page.locator('.env-shell').first()).toHaveCSS('opacity','0');
      await drag('audio/wav','Arrival.wav');await state('over');
      await expect(page.locator('.env-shell').first()).toHaveCSS('opacity','1');
      await expect(page.locator('.env-paper')).toHaveCSS('opacity','0');
      await zone.dispatchEvent('dragleave');await state('idle');
      await drag('','Fallback.md');await expect(zone).toHaveAttribute('data-kind','unknown');
      await zone.dispatchEvent('dragleave');
      let chooser=page.waitForEvent('filechooser');await zone.focus();await page.keyboard.press('Enter');
      await (await chooser).setFiles({name:'Actual notes.md',mimeType:'text/markdown',buffer:Buffer.from('# Actual body\nThis is the source, not a filename simulation.')});
      await state('done');await expect(result).toHaveText('Actual notes');
      assert.match(posts[0].payload.document,/This is the source/);assert.equal(posts[0].payload.format,'markdown');
      await expect(zone).toHaveAttribute('data-kind','document');
      await input.setInputFiles({name:'Audio sample.wav',mimeType:'audio/wav',buffer:Buffer.from('real synthetic bytes')});
      await state('done');await expect(result).toHaveText('Audio sample');assert.equal(posts[1].body.toString(),'real synthetic bytes');
      await paste('# Pasted title\nPasted contents.');await state('done');await expect(result).toHaveText('Pasted title');
      assert.equal(posts[2].payload.document,'# Pasted title\nPasted contents.');
      await paste('Keep this in the reply',page.getByLabel('Your reply'));assert.equal(posts.length,3);
      await input.setInputFiles({name:'No parser.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF')});
      await expect(page.locator('#msg')).toContainText('MP3');assert.equal(posts.length,3);
      await input.setInputFiles({name:'Empty.txt',mimeType:'text/plain',buffer:Buffer.alloc(0)});assert.equal(posts.length,3);
      await input.setInputFiles({name:'Too long.txt',mimeType:'text/plain',buffer:Buffer.alloc(400001,97)});
      await expect(page.locator('#msg')).toContainText('400,000');assert.equal(posts.length,3);
      await zone.evaluate(el=>{const d=new DataTransfer();d.items.add(new File(['x'],'one.wav',{type:'audio/wav'}));d.items.add(new File(['y'],'two.wav',{type:'audio/wav'}));el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}));});
      await expect(page.locator('#msg')).toHaveText('Add one item at a time.');assert.equal(posts.length,3);
      delay=250;
      await input.setInputFiles({name:'Name before.wav',mimeType:'audio/wav',buffer:Buffer.from('bytes')});
      await page.getByLabel('Audio name',{exact:true}).fill('Name during upload');await state('done');
      await expect(result).toHaveText('Name during upload');assert.equal(patches.at(-1).title,'Name during upload');
      failRename=true;
      await input.setInputFiles({name:'Original.wav',mimeType:'audio/wav',buffer:Buffer.from('bytes')});
      await page.getByLabel('Audio name',{exact:true}).fill('Keep this edit');await state('done');
      await expect(page.locator('#msg')).toContainText('name could not be saved');
      assert.equal(JSON.parse(await result.getAttribute('data-receipt')).wanted,'Keep this edit');
      assert.equal(JSON.parse(await result.getAttribute('data-receipt')).nameFailed,true);
      failRename=false;failPost=true;
      await input.setInputFiles({name:'Failed.wav',mimeType:'audio/wav',buffer:Buffer.from('bytes')});await state('failed');
      await expect(page.locator('.env-check')).toHaveCSS('opacity','0');await expect(input).toBeEnabled();
      failPost=false;delay=1800;await page.emulateMedia({reducedMotion:'no-preference'});
      await drag('audio/wav','Motion.wav');await page.waitForTimeout(320);
      await expect(page.locator('.env-flap-closed')).toHaveCSS('opacity','1');
      await drag('audio/wav','Motion.wav','drop');await state('opening');await state('unwrapped');
      await expect(page.locator('.env-shell').first()).toHaveCSS('opacity','0');
      await expect(zone).toHaveAttribute('aria-busy','true');await expect(page.locator('.env-paper')).toHaveCSS('opacity','1');
      await expect(page.locator('.env-check')).toHaveCSS('opacity','0');await state('done');
      await expect(page.locator('.env-check')).toHaveCSS('opacity','1');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      assert.deepEqual(errors,[]);await context.close();
      console.log('PASS shared audio intake '+(base||'/')+': file contents, paste, naming, validation, motion, errors, reduced motion, keyboard, phone');
    }
    const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'}),pageErrors=[];
    page.on('pageerror',error=>pageErrors.push(error.message));
    const selfHosted=await audioLibraryPage({items:[],next_cursor:null},{base:'/owner',language:'en'}).text();
    await page.route('https://library.test/**',async route=>{
      const request=route.request(),url=new URL(request.url());
      const json=data=>route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
      if(url.pathname==='/owner/audio')return route.fulfill({contentType:'text/html',body:selfHosted});
      if(url.pathname==='/owner/api/audio'&&request.method()==='POST')return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({ok:true,data:{audio:{id:'aud_library',title:url.searchParams.get('title'),status:'ready',kind:'upload',stream_url:'/stream',created_at:new Date().toISOString()}}})});
      if(request.method()==='PATCH')return json({audio:{id:'aud_library',title:request.postDataJSON().title,status:'ready',kind:'upload',stream_url:'/stream',created_at:new Date().toISOString()}});
      return json({items:[],connections:[],agents:[]});
    });
    await page.goto('https://library.test/owner/audio');
    await page.locator('#file').setInputFiles({name:'Library sample.wav',mimeType:'audio/wav',buffer:Buffer.from('sample')});
    await expect(page.getByRole('heading',{name:'Library sample',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Edit name',exact:true}).click();
    await page.getByRole('textbox',{name:'Name',exact:true}).fill('Renamed in library');
    await page.getByRole('button',{name:'Save',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Renamed in library',exact:true})).toBeVisible();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(pageErrors,[]);
    await page.close();console.log('PASS self-hosted audio page: shared intake, persisted rename, prefixed paths, phone');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>fs.rmSync(scratch,{recursive:true,force:true}));
