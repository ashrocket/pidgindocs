import { themeVars as theme } from "./theme";
import { contentAttribute } from "../wire-names";

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The same saved-answer interaction in the inbox and the full question. */
export function questionReply(message: { id: string; reply: string | null }): string {
  const id = esc(message.id);
  if (message.reply !== null && message.reply !== undefined) {
    return `<section class="question-reply"><h2>Saved reply</h2><p class="saved-reply" ${contentAttribute()}>${esc(message.reply)}</p></section>`;
  }
  return `<section class="question-reply" data-question="${id}">
    <form id="reply-${id}" data-question-reply="${id}" data-content-attribute="${esc(contentAttribute())}">
      <label for="reply-input-${id}">Reply to this question</label>
      <textarea id="reply-input-${id}" name="reply" rows="3" required aria-describedby="reply-help-${id}"></textarea>
      <p class="reply-help" id="reply-help-${id}">Saves an answer for the asking agent. Team discussion belongs in comments.</p>
      <button class="reply-btn" type="submit">Save reply</button>
    </form>
    <div class="reply-status" id="reply-status-${id}" role="status" tabindex="-1" hidden></div>
  </section>`;
}

export const QUESTION_REPLY_CSS = `
.question-reply{margin-top:20px;padding-top:16px;border-top:1px solid ${theme.line};font-size:15px;line-height:1.6}
.question-reply h2,.question-reply label{display:block;font-family:inherit;font-size:14px;font-weight:650;line-height:1.5;margin:0 0 8px;color:${theme.ink}}
.question-reply textarea{display:block;box-sizing:border-box;width:100%;min-height:88px;resize:vertical;border:1px solid ${theme.line};border-radius:8px;background:${theme.paper};padding:10px 12px;font:inherit;color:${theme.ink}}
.question-reply .reply-help{font-size:13px;color:${theme.muted};margin:8px 0 12px}
.question-reply .reply-btn{min-height:44px;padding:10px 16px;border:0;border-radius:8px;background:${theme.primary};color:white;font-family:inherit;font-size:14px;font-weight:650;line-height:1.4;cursor:pointer}
.question-reply .reply-btn:disabled{opacity:.6;cursor:wait}.saved-reply{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}
.reply-status{margin-top:12px}.reply-status a{display:inline-block;min-height:44px;padding:10px 0;color:${theme.primary}}
`;

export const QUESTION_REPLY_JS = `
document.addEventListener('submit',async function(event){
  var form=event.target.closest('[data-question-reply]');if(!form)return;event.preventDefault();
  var input=form.elements.reply,button=form.querySelector('button'),id=form.dataset.questionReply;
  if(button.disabled||!input.value.trim())return;
  var status=document.getElementById('reply-status-'+id),draft=input.value.trim(),submittedFromForm=form.contains(document.activeElement);
  button.disabled=true;input.readOnly=true;button.textContent='Saving…';status.hidden=true;
  try{
    var response=await fetch(APP_BASE+'/api/reply',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({message_id:id,reply:draft})});
    var result=await response.json();if(!response.ok||!result.ok)throw Error('save');
    // The reply endpoint is idempotent: another reply may have won the race.
    // Read the stored value before presenting an answer as saved.
    var restoreFocus=form.contains(document.activeElement)||(submittedFromForm&&document.activeElement===document.body);
    form.hidden=true;status.hidden=false;status.textContent='Reply saved. Agent pickup is not confirmed here.';
    async function loadSavedReply(){
      try{var check=await fetch(APP_BASE+'/api/messages/'+encodeURIComponent(id),{credentials:'same-origin'});var data=await check.json();if(check.ok&&data.ok&&data.data&&typeof data.data.reply==='string')return data.data;}catch(_){}
      return null;
    }
    function showSavedReply(message){var text=document.createElement('p');text.className='saved-reply';if(form.dataset.contentAttribute)text.setAttribute(form.dataset.contentAttribute,'');text.textContent=message.reply;status.appendChild(text);}
    var saved=await loadSavedReply();
    if(saved)showSavedReply(saved);
    else{
      // Standalone core has no full-question page. Recover through its authorized
      // read endpoint without sending the answer again or leaving this page.
      var retry=document.createElement('button');retry.type='button';retry.className='reply-btn';retry.textContent='Load saved reply';
      retry.addEventListener('click',async function(){
        if(retry.disabled)return;var retryHadFocus=document.activeElement===retry;retry.disabled=true;retry.textContent='Loading…';
        var recovered=await loadSavedReply();
        if(!recovered){retry.disabled=false;retry.textContent='Load saved reply';if(retryHadFocus&&document.activeElement===document.body)retry.focus();return;}
        var restoreRetryFocus=document.activeElement===retry||(retryHadFocus&&document.activeElement===document.body);
        status.textContent='Reply saved. Agent pickup is not confirmed here.';showSavedReply(recovered);
        document.dispatchEvent(new CustomEvent('app:reply-saved',{detail:{id:id,message:recovered}}));
        if(restoreRetryFocus)status.focus();
      });status.appendChild(retry);
    }
    document.dispatchEvent(new CustomEvent('app:reply-saved',{detail:{id:id,message:saved}}));if(restoreFocus&&(document.activeElement===document.body||form.contains(document.activeElement)))status.focus();
  }catch(_){status.hidden=false;status.textContent='Couldn’t confirm the reply. Your draft is still here. Open the question to check, or try again.';button.disabled=false;input.readOnly=false;}
  finally{button.textContent='Save reply';}
});
`;
