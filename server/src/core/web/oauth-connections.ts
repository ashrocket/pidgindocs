import { editionProductName } from "../edition-hooks";

export function oauthConnectionsPanel(): string {
  return `<section class="card" id="connected-apps" aria-labelledby="oauth-connections-heading"><h2 id="oauth-connections-heading">Connected apps</h2><p>See which apps can use your ${editionProductName()} account. You can disconnect any app here.</p><p>Revoking an app stops new connections and refresh access immediately. An existing access token can last up to one hour.</p><div id="oauth-connections-list"><p>Loading connected apps…</p></div><button id="oauth-connections-more" type="button" hidden>More connected apps</button><p id="oauth-connections-status" tabindex="-1" role="status" aria-live="polite"></p><p id="oauth-connections-error" role="alert" hidden></p></section>`;
}

export const OAUTH_CONNECTIONS_JS = String.raw`
(() => {
  const list=document.getElementById('oauth-connections-list');if(!list)return;
  const status=document.getElementById('oauth-connections-status'),error=document.getElementById('oauth-connections-error'),more=document.getElementById('oauth-connections-more');let nextOffset=null;
  const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function call(path,method){const r=await fetch(path,{method:method||'GET',credentials:'same-origin',cache:'no-store'});const b=await r.json();if(!r.ok||!b.ok)throw new Error(b.error||'Could not update connected apps.');return b.data}
  async function load(append=false){const data=await call(APP_BASE+'/api/workspace/oauth-connections'+(append?'?offset='+nextOffset:''));const html=data.connections.length?data.connections.map(c=>'<article data-oauth-client="'+esc(c.client_id)+'" class="oauth-row"><strong translate="no">'+esc(c.client_name)+'</strong><p><span>Agent: </span><span translate="no">'+esc(c.agent_name||'—')+'</span><span> · Team: </span><span translate="no">'+esc(c.team_name||'—')+'</span></p><p><span>Connected: </span><time translate="no">'+esc(c.created_at||'—')+'</time><span> · Last refreshed: </span><time translate="no">'+esc(c.last_refreshed_at||'—')+'</time></p><button type="button" class="btn-danger-quiet" data-oauth-ask>Revoke app</button><div data-oauth-confirm hidden><p>Disconnect every sign-in to this app?</p><button type="button" data-oauth-revoke>Disconnect app</button> <button type="button" class="secondary" data-oauth-cancel>Cancel</button></div></article>').join(''):'<p>No connected apps.</p>';if(append)list.insertAdjacentHTML('beforeend',html);else list.innerHTML=html;nextOffset=data.next_offset;more.hidden=nextOffset==null}
  list.addEventListener('click',async event=>{const target=event.target.closest('button');if(!target)return;const row=target.closest('[data-oauth-client]'),ask=row.querySelector('[data-oauth-ask]'),confirm=row.querySelector('[data-oauth-confirm]');if(target.hasAttribute('data-oauth-ask')){ask.hidden=true;confirm.hidden=false;confirm.querySelector('button').focus();return}if(target.hasAttribute('data-oauth-cancel')){confirm.hidden=true;ask.hidden=false;ask.focus();return}if(!target.hasAttribute('data-oauth-revoke'))return;row.querySelectorAll('button').forEach(b=>b.disabled=true);error.hidden=true;try{await call(APP_BASE+'/api/workspace/oauth-connections/'+encodeURIComponent(row.dataset.oauthClient),'DELETE');status.textContent='The app is disconnected. Older access tokens expire within one hour.';await load();status.focus()}catch(e){error.textContent=e.message;error.hidden=false;row.querySelectorAll('button').forEach(b=>b.disabled=false)}});
  more.addEventListener('click',async()=>{more.disabled=true;error.hidden=true;try{await load(true)}catch(e){error.textContent=e.message;error.hidden=false}finally{more.disabled=false}});
  load().catch(e=>{error.textContent=e.message;error.hidden=false;list.textContent=''});
})();
`;

export const OAUTH_CONNECTIONS_CSS = `
  .oauth-row{position:relative;border-top:1px solid var(--setup-line,#c8dad5);padding:16px 0;min-width:0}
  .oauth-row strong,.oauth-row p{overflow-wrap:anywhere}.oauth-row p{margin:5px 0;font-size:13px}
  .oauth-row [data-oauth-ask]{margin-top:8px}.oauth-row [data-oauth-confirm]{margin-top:12px}
  @media(min-width:640px){.oauth-row{padding-right:120px}.oauth-row [data-oauth-ask]{position:absolute;right:0;top:12px}}
`;
