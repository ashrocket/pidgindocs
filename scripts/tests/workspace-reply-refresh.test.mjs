import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=new URL('../../server/src/core/web/',import.meta.url).pathname;
const source=fs.readFileSync(root+'index.ts','utf8');
const extract=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
let badge={textContent:'2',hidden:false},readRemoved=false,focused=false;
const row={dataset:{updateId:'update'},classList:{remove(){}},querySelector(sel){return sel==='.update-read'?{remove(){readRemoved=true}}:{focus(){focused=true}}},nextElementSibling:null,previousElementSibling:null,remove(){}};
const control={closest(){return row},matches(){return true},disabled:false};
const document={activeElement:control,body:{},querySelectorAll(){return [{}]},querySelector(sel){return sel.includes('unread-badge')?badge:{focus(){focused=true}}}};
const context={inboxStatus(){},APP_BASE:'/solo',document,fetch:async(url)=>{assert.equal(url,'/solo/api/inbox/update/read');return {ok:true}}};
vm.createContext(context);
vm.runInContext(extract('async function markUpdate(', 'async function markAllRead('),context);
await context.markUpdate(control,'read');
assert.equal(readRemoved,true);
assert.equal(badge.textContent,'1','Team update badge must reflect remaining unread updates');
assert.equal(focused,true,'Removing focused read action must restore focus');
const poll=extract('(function startPolling()', '(function wireHandlers()');
assert.ok(poll.includes('previousUnread = null'),'Unread polling must baseline against global response, not visible page count');
assert.ok(fs.existsSync(root+'question-reply.ts'),'Shared reply helper must be available in core');
console.log('PASS: mounted update action, badge/focus recovery, global polling baseline, shared reply source');

const {createRequire}=await import('node:module');
const require=createRequire(new URL('../../server/package.json',import.meta.url));
const {buildSync}=require('esbuild');
const built=buildSync({entryPoints:[root+'question-reply.ts'],bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text;
const mod={exports:{}};vm.runInNewContext(built,{module:mod,exports:mod.exports,require});const exports=mod.exports;
assert.ok(exports.questionReply({id:'q',reply:null}).includes('textarea'));
assert.ok(!/ on\w+=/.test(exports.questionReply({id:'q',reply:null})));
assert.ok(exports.questionReply({id:'q',reply:'<saved>'}).includes('&lt;saved&gt;'));
for(const mode of ['race','readback-failed','save-failed']){
 let handler,calls=[],children=[],events=[],readbackFails=true;
 const input={value:'my typed answer'},button={disabled:false};
 const form={elements:{reply:input},dataset:{questionReply:'q',contentAttribute:'data-duva-content'},querySelector(){return button},contains(el){return el===button}};
 const status={hidden:true,textContent:'',appendChild(el){children.push(el)},focus(){}};
 const document={activeElement:button,body:{},addEventListener(kind,fn){handler=fn},getElementById(){return status},createElement(){return {attributes:{},addEventListener(name,fn){this[name]=fn},setAttribute(name,value){this.attributes[name]=value}}},dispatchEvent(e){events.push(e)}};
 const fetch=async(url)=>{calls.push(url);if(calls.length===1)return {ok:mode!=='save-failed',json:async()=>({ok:mode!=='save-failed'})};return {ok:!(mode==='readback-failed'&&readbackFails),json:async()=>({ok:true,data:{reply:'winning stored answer'}})}};
 vm.runInNewContext(exports.QUESTION_REPLY_JS,{document,fetch,APP_BASE:'/solo',CustomEvent:class{constructor(name,props){this.name=name;Object.assign(this,props)}}});
 await handler({target:{closest(){return form}},preventDefault(){}});
 assert.equal(calls[0],'/solo/api/reply');
 if(mode==='race'){assert.equal(children[0].textContent,'winning stored answer');assert.equal(children[0].attributes['data-duva-content'],'');assert.equal(events[0].detail.message.reply,'winning stored answer');}
 if(mode==='readback-failed'){
  const retry=children[0];assert.equal(retry.textContent,'Load saved reply');assert.equal(retry.href,undefined,'Recovery must not require an edition-only page');assert.equal(events[0].detail.message,null);
  await retry.click();assert.equal(retry.disabled,false,'Failed readback remains retryable');assert.equal(calls.filter(url=>url==='/solo/api/reply').length,1);
  readbackFails=false;await retry.click();assert.equal(children.at(-1).textContent,'winning stored answer');assert.equal(events.at(-1).detail.message.reply,'winning stored answer');assert.equal(calls.filter(url=>url==='/solo/api/reply').length,1,'Recovery never submits a duplicate answer');
 }
 if(mode==='save-failed'){assert.equal(form.hidden,undefined);assert.equal(input.value,'my typed answer');assert.equal(button.disabled,false);}
}
console.log('PASS: reply race uses stored answer, failed readback retries in place without resubmitting, failed save preserves draft');

// An arrival before the first 30-second interval must be compared to the initial global count.
let interval,shown=false,reads=0;
const polling={APP_BASE:'/solo',fetch:async()=>({ok:true,headers:{get:()=>String(++reads===1?7:8)}}),document:{getElementById(){return {classList:{add(){shown=true}}}}},setInterval(fn){interval=fn}};
vm.runInNewContext(poll,polling);
await new Promise(resolve=>setImmediate(resolve));
assert.equal(reads,1,'Global baseline is requested immediately at page load');
interval();await new Promise(resolve=>setImmediate(resolve));
assert.equal(shown,true,'Arrival before first interval must show the new-message banner');
const nav=fs.readFileSync(root+'nav-shell.ts','utf8');
assert.equal((nav.match(/label: "Handoffs"/g)||[]).length,1);
console.log('PASS: first-interval arrival is detected and Handoffs command is unique');
