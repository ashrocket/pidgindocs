import { AUDIO_REPLY_CSS, audioReplyScript } from "../assignments/web";
import { assignmentCatalogs } from "../assignments/i18n";
import type { Language } from "../translation-languages";
import { appPath } from "../base-path";
import { editionProductName } from "../edition-hooks";
import { navShell } from "../web/nav-shell";
import { theme } from "../web/theme";
import type { AudioItem } from "./store";
import { AUDIO_INTAKE_CSS, audioIntakeMarkup, audioIntakeScript } from "./intake";
import { intakeCatalogs } from "./intake-i18n";

const esc = (value:string) => value.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));

export function audioLibraryPage(page: {items:AudioItem[];next_cursor:string|null}, options: {language?:Language;base?:string;userId?:string} = {}): Response {
  const nonce = crypto.randomUUID();
  const {language = "en", base = "", userId} = options;
  const labels:Record<string,string>={...assignmentCatalogs[language],...intakeCatalogs[language]},t=(key:string)=>labels[key];
  const data = JSON.stringify(page).replace(/</g,"\\u003c");
  const html = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t("Audio")} · ${esc(editionProductName())}</title>
<style>
:root{--ink:${theme.ink};--paper:${theme.paper};--sand:${theme.sand};--surface:${theme.surface};--muted:${theme.muted};--line:${theme.line};--primary:${theme.primary};--primary-deep:${theme.primaryDeep};--accent:${theme.accent};--error:${theme.error};--control-radius:.75rem}
*{box-sizing:border-box}body{font:16px/1.5 system-ui;color:var(--ink);background:var(--sand);margin:0}main{max-width:632px;margin:0 auto;padding:24px 16px}.card,article.audio-item{padding:20px;border:1px solid var(--line);border-radius:16px;background:var(--paper);margin:16px 0}audio{width:100%}a{color:var(--primary)}h1{font-size:1.5rem;letter-spacing:-.035em}h2{font-size:1rem;overflow-wrap:anywhere;margin:0 0 .5rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}button{font:inherit;min-height:44px;border:1px solid var(--line);border-radius:.75rem;background:var(--paper);color:var(--primary);padding:.625rem 1rem;cursor:pointer}button:disabled{opacity:.55;cursor:default}#msg{font-size:.875rem;color:var(--muted)}#msg:empty{display:none}#msg.err{color:var(--error)}.rename-form{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.75rem 0}.rename-form[hidden]{display:none}.rename-form label{width:100%;font-size:.8125rem}.rename-form input{min-width:0;flex:1;min-height:44px;font:inherit;border:1px solid var(--line);border-radius:.75rem;padding:.625rem .75rem}.rename-toggle{font-size:.8125rem;padding:.5rem .75rem}main :focus-visible{outline:2px solid var(--accent);outline-offset:3px}
${AUDIO_REPLY_CSS}${AUDIO_INTAKE_CSS}</style></head><body>${navShell({nonce,base,userId})}<main><a href="${appPath(base,"/")}">${t("Inbox")}</a><h1>${t("Audio")}</h1>${audioIntakeMarkup(language)}<p id="msg" role="status" aria-live="polite"></p><div id="audio-list"></div><button id="audio-more" hidden>${t("Show more")}</button><p id="audio-notice" role="status"></p></main>
<script nonce="${nonce}">${audioReplyScript(base)}${audioIntakeScript(base)}
(function(){var data=${data},base=${JSON.stringify(base)},labels=${JSON.stringify(labels).replace(/</g,"\\u003c")},list=document.getElementById('audio-list'),more=document.getElementById('audio-more'),items={},nodes={},revisions={},msg=document.getElementById('msg');
function el(tag,text){var node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;}
function button(key){var node=el('button',labels[key]);node.type='button';return node;}
function append(item,front,receipt){var article=el('article');article.className='audio-item';article.dataset.id=item.id;var title=el('h2',item.title);article.appendChild(title);var player=null;
if(item.status==='ready'){player=el('audio');player.controls=true;player.preload='metadata';player.src=base+item.stream_url;article.appendChild(player);}
if(item.status==='processing')article.appendChild(el('p',labels['Making audio…']));
if(item.status==='failed'||item.status==='transcript_only')article.appendChild(el('p',item.error||labels['Audio could not be loaded.']));
if(item.transcript_url){var link=el('a',labels['Transcript']);link.href=base+item.transcript_url;article.appendChild(link);}
if(item.kind!=='briefing'){
var edit=button('Edit name'),form=el('form'),input=el('input'),label=el('label',labels['Name']),save=button('Save'),cancel=button('Cancel');
edit.className='rename-toggle';form.className='rename-form';form.hidden=true;input.type='text';input.maxLength=300;input.value=item.title;input.id='rename-'+item.id;label.htmlFor=input.id;save.type='submit';form.append(label,input,save,cancel);article.append(edit,form);
edit.onclick=function(){form.hidden=false;edit.hidden=true;input.focus();input.select();};
cancel.onclick=function(){form.hidden=true;edit.hidden=false;input.value=item.title;edit.focus();};
form.onsubmit=async function(event){event.preventDefault();var name=input.value.replace(/\\s+/g,' ').trim();if(!name){msg.textContent=labels['Enter a name.'];input.focus();return;}save.disabled=true;cancel.disabled=true;input.disabled=true;
try{var next=await AudioIntake.rename(item.id,name);item.title=next.title;items[item.id].title=next.title;revisions[item.id]++;title.textContent=next.title;form.hidden=true;edit.hidden=false;msg.textContent=labels['Name saved.'];msg.className='ok';edit.focus();}catch(error){msg.textContent=labels['This item could not be renamed. Try again.'];msg.className='err';}finally{save.disabled=false;cancel.disabled=false;input.disabled=false;}};
}
AudioReplies.mount(article,item.id,player);var old=nodes[item.id];items[item.id]=item;nodes[item.id]=article;revisions[item.id]=(revisions[item.id]||0)+1;if(old)old.replaceWith(article);else if(front)list.prepend(article);else list.appendChild(article);
if(receipt&&receipt.nameFailed){edit.click();input.value=receipt.wanted;}else if(receipt&&receipt.wasEditing&&edit)edit.focus();}
data.items.forEach(function(item){append(item);});more.hidden=!data.next_cursor;
AudioIntake.mount({onAdded:function(item,receipt){append(item,true,receipt);}});
setInterval(function(){if(document.hidden)return;Object.values(items).filter(function(item){return item.status==='processing';}).forEach(async function(item){
var node=nodes[item.id],revision=revisions[item.id];if(!node||node.querySelector('.rename-form:not([hidden])')||AudioReplies.isEditing(node))return;
try{var r=await fetch(base+'/api/audio/'+encodeURIComponent(item.id),{credentials:'same-origin'}),b=await r.json();if(r.ok&&b.ok&&b.data.audio.status!=='processing'&&nodes[item.id]===node&&revisions[item.id]===revision&&!node.querySelector('.rename-form:not([hidden])')&&!AudioReplies.isEditing(node))append(b.data.audio);}catch(error){}});},5000);
more.onclick=async function(){more.disabled=true;try{var r=await fetch(base+'/api/audio?cursor='+encodeURIComponent(data.next_cursor),{credentials:'same-origin'});var b=await r.json();if(!r.ok||!b.ok)throw new Error();data=b.data;data.items.forEach(function(item){append(item);});more.hidden=!data.next_cursor;}catch(e){document.getElementById('audio-notice').textContent=labels['Audio could not be loaded.'];}finally{more.disabled=false;}};
})();</script></body></html>`;
  return new Response(html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store","Content-Security-Policy":`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,"X-Content-Type-Options":"nosniff"}});
}
