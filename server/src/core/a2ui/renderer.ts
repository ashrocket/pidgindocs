// Draws stored A2UI v1.0 surfaces (see protocol.ts) with first-party controls.
// Agent text only ever reaches the page through textContent and plain
// attributes; nothing the agent sends is parsed as HTML or run as script.
import { theme } from "../web/theme";
import { contentAttribute } from "../wire-names";

/** Interface copy the page supplies in its own language. `closed`: the question already has a reply. */
export interface A2uiLabels {
  sending: string;
  sent: string;
  failed: string;
  fixFields: string;
  closed: string;
  /** Template with {{value0}}: the option or button the person picked. */
  chose: string;
  recommended: string;
  readMore: string;
  showLess: string;
  close: string;
  /** Step card labels. step is a template with {{value0}}: the step number. */
  step: string;
  allSteps: string;
  oneStep: string;
  next: string;
  done: string;
}

export interface A2uiSurfaceView {
  surfaceId: string;
  messages: unknown[];
  /** Saved values from the person's earlier response through this surface. */
  dataModel?: unknown;
  /** The question already has a reply. */
  answered: boolean;
  /** That reply came from this surface. */
  acted: boolean;
  /** The button whose event sent it, shown as the chosen option. */
  chosenComponentId?: string | null;
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// JSON inside <script type="application/json"> must not be able to close the element.
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * One surface. `messageId` is the question that takes the response; pass null
 * when the surface cannot send (not a question, or already answered).
 */
export function a2uiSurfaceHtml(view: A2uiSurfaceView, messageId: string | null, summary: string): string {
  const payload = { surfaceId: view.surfaceId, messages: view.messages, dataModel: view.dataModel ?? null, answered: view.answered, acted: view.acted, chosen: view.chosenComponentId ?? null };
  return `<section class="a2ui-block" data-a2ui-surface="${esc(view.surfaceId)}"${messageId ? ` data-a2ui-message="${esc(messageId)}"` : ""} data-content-attribute="${esc(contentAttribute())}">
  <script type="application/json" data-a2ui-spec>${scriptJson(payload)}</script>
  <div class="a2ui-root"></div>
  <p class="a2ui-status" role="status" tabindex="-1" hidden></p>
  <noscript><p ${contentAttribute()}>${esc(summary)}</p></noscript>
</section>`;
}

export const A2UI_CSS = `
.a2ui-block{background:${theme.paper};border:1px solid ${theme.line};border-radius:14px;padding:18px;font-size:15px;line-height:1.55;color:${theme.ink}}
.a2ui-col,.a2ui-row,.a2ui-list{display:flex;gap:12px;min-width:0}.a2ui-col,.a2ui-list{flex-direction:column}.a2ui-row{flex-direction:row;flex-wrap:wrap}.a2ui-list.horizontal{flex-direction:row;overflow-x:auto}
.a2ui-card{border:1px solid ${theme.borderLight};border-radius:12px;padding:16px;background:${theme.surface}}
.a2ui-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.a2ui-text.caption{color:${theme.muted};font-size:13px}.a2ui-heading{margin:0;font-family:Georgia,serif;line-height:1.25}
.a2ui-text code{background:rgba(24,60,60,.08);padding:1px 5px;border-radius:4px}
.a2ui-divider{border:0;border-top:1px solid ${theme.line};margin:4px 0;width:100%}.a2ui-divider.vertical{border-top:0;border-left:1px solid ${theme.line};width:auto;align-self:stretch;margin:0 4px}
.a2ui-field{display:flex;flex-direction:column;gap:6px;min-width:0}.a2ui-field>label,.a2ui-choices legend{font-size:14px;font-weight:650}
.a2ui-field input:not([type=checkbox]):not([type=radio]):not([type=range]),.a2ui-field textarea{box-sizing:border-box;width:100%;min-height:44px;border:1px solid ${theme.line};border-radius:8px;background:${theme.paper};padding:10px 12px;font:inherit;color:${theme.ink}}
.a2ui-field textarea{min-height:96px;resize:vertical}.a2ui-field input[type=range]{width:100%;min-height:44px;accent-color:${theme.primary}}.a2ui-range{display:flex;align-items:center;gap:12px}.a2ui-range output{min-width:3ch;font-variant-numeric:tabular-nums}
.a2ui-check{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer}.a2ui-check input{width:20px;height:20px;margin:0;accent-color:${theme.primary}}
.a2ui-choices{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}.a2ui-choices.chips .a2ui-options{display:flex;flex-wrap:wrap;gap:8px}.a2ui-choices.chips .a2ui-check{border:1px solid ${theme.line};border-radius:999px;padding:0 14px}
.a2ui-error{color:${theme.error};font-size:13px;margin:0}.a2ui-invalid{border-color:${theme.error}!important}
.a2ui-button{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:10px 16px;border:1px solid ${theme.line};border-radius:8px;background:${theme.paper};color:${theme.primary};font:inherit;font-weight:650;cursor:pointer;align-self:flex-start}
.a2ui-button.primary{background:${theme.primary};border-color:${theme.primary};color:#fff}.a2ui-button.borderless{border-color:transparent;background:transparent;padding-left:4px;padding-right:4px;text-decoration:underline;text-underline-offset:3px}
.a2ui-button:disabled{opacity:.55;cursor:not-allowed}.a2ui-button.chosen{opacity:1;box-shadow:0 0 0 2px ${theme.primary}}.a2ui-button.chosen::before{content:"\\2713"}.a2ui-button .a2ui-text{white-space:normal}
.a2ui-block [hidden]{display:none!important}
.a2ui-block :focus-visible{outline:3px solid ${theme.focus};outline-offset:2px}
.a2ui-card.closable{position:relative;padding-right:52px}.a2ui-close{position:absolute;top:6px;right:6px;width:44px;height:44px;border:0;border-radius:8px;background:transparent;color:${theme.muted};font-size:22px;line-height:1;cursor:pointer}.a2ui-close:hover{background:${theme.sand}}.a2ui-close:disabled{opacity:.4;cursor:not-allowed}
.a2ui-text.clamped{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}.a2ui-more{border:0;background:transparent;padding:6px 0;min-height:32px;color:${theme.primary};font:inherit;font-size:14px;font-weight:650;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.a2ui-check.detailed{align-items:flex-start;padding:10px 0}.a2ui-check.detailed input{margin-top:3px}.a2ui-option-body{display:flex;flex-direction:column;gap:2px}.a2ui-option-title{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.a2ui-option-description{color:${theme.muted};font-size:14px}
.a2ui-badge{font-size:12px;font-weight:650;padding:2px 8px;border-radius:999px;background:${theme.sand};color:${theme.primary}}
.a2ui-steps{display:flex;flex-direction:column;gap:12px}.a2ui-step-dots{display:flex;flex-wrap:wrap;gap:8px;list-style:none;margin:0;padding:0}
.a2ui-step-dot{width:40px;height:40px;border-radius:50%;border:0;background:${theme.sand};color:${theme.muted};font:inherit;font-weight:650;cursor:pointer}.a2ui-step-dot.current{background:${theme.primary};color:#fff}
.a2ui-step-title{font-size:19px}.a2ui-step-text{color:${theme.muted}}.a2ui-step-list{margin:0;padding-left:22px;display:flex;flex-direction:column;gap:12px}.a2ui-step-list .a2ui-step-title{font-size:16px}
.a2ui-step-actions .a2ui-button{flex:1 1 0;justify-content:center;border-radius:999px}
.a2ui-status{margin:14px 0 0;font-size:14px;color:${theme.muted}}.a2ui-status.error{color:${theme.error}}
`;

/** Client renderer. Needs APP_BASE (clientBase) and A2UI_LABELS on the page. */
export const A2UI_SCRIPT = String.raw`
(function(){
var JUSTIFY={start:'flex-start',center:'center',end:'flex-end',spaceBetween:'space-between',spaceAround:'space-around',spaceEvenly:'space-evenly',stretch:'stretch'};
var ALIGN={start:'flex-start',center:'center',end:'flex-end',stretch:'stretch'};
function isObj(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function keys(path){if(!path||path==='/')return [];return path.replace(/^\//,'').split('/').map(function(k){return k.replace(/~1/g,'/').replace(/~0/g,'~');});}
function getAt(model,path){var v=model;var ks=keys(path);for(var i=0;i<ks.length;i++){if(v===null||typeof v!=='object')return undefined;v=v[ks[i]];}return v;}
function setAt(model,path,value){
  var ks=keys(path);if(!ks.length)return isObj(value)?value:{};
  var o=model;for(var i=0;i<ks.length-1;i++){if(o[ks[i]]===null||typeof o[ks[i]]!=='object')o[ks[i]]=/^\d+$/.test(ks[i+1])?[]:{};o=o[ks[i]];}
  var last=ks[ks.length-1];if(value===null){if(Array.isArray(o))o.splice(Number(last),1);else delete o[last];}else o[last]=value;
  return model;
}
// Relative paths resolve inside a template item's scope, e.g. "name" in /items/2 is /items/2/name.
function resolve(path,scope){path=String(path||'');if(path.charAt(0)==='/')return path;return (scope||'')+'/'+path;}
function empty(v){return v===undefined||v===null||v===''||(Array.isArray(v)&&v.length===0);}
function ext(c){var m=c&&c['@metadata'];return isObj(m)&&isObj(m.extensions)?m.extensions:{};}
function truthy(v){return isObj(v)&&'valid' in v?Boolean(v.valid):Boolean(v);}

function Surface(section,spec,labels){
  this.section=section;this.labels=labels;this.surfaceId=spec.surfaceId;
  this.components={};this.data={};this.sendDataModel=false;this.updaters=[];this.inputs=[];
  this.messageId=section.dataset.a2uiMessage||'';this.contentAttr=section.dataset.contentAttribute||'';
  this.closed=!this.messageId||spec.answered;this.chosenId=spec.chosen||null;
  for(var i=0;i<spec.messages.length;i++)this.apply(spec.messages[i]);
  if(isObj(spec.dataModel))this.data=spec.dataModel;
}
Surface.prototype.apply=function(message){
  var self=this;
  if(message.createSurface){var c=message.createSurface;this.sendDataModel=c.sendDataModel===true;if(isObj(c.dataModel))this.data=c.dataModel;(c.components||[]).forEach(function(x){self.components[x.id]=x;});}
  if(message.updateComponents)(message.updateComponents.components||[]).forEach(function(x){self.components[x.id]=x;});
  if(message.updateDataModel){var u=message.updateDataModel;this.data=setAt(this.data,u.path||'/',u.value===undefined?null:u.value);}
};
Surface.prototype.value=function(v,scope){
  if(isObj(v)){if(typeof v['@path']==='string')return getAt(this.data,resolve(v['@path'],scope));if(typeof v['@call']==='string')return this.call(v,scope);}
  return v;
};
Surface.prototype.text=function(v,scope){var r=this.value(v,scope);return r===undefined||r===null?'':typeof r==='object'?JSON.stringify(r):String(r);};
Surface.prototype.call=function(fn,scope){
  var self=this,a=isObj(fn.args)?fn.args:{};function arg(k){return self.value(a[k],scope);}
  switch(fn['@call']){
    case 'required':return !empty(arg('value'));
    case 'regex':try{return new RegExp(String(a.pattern||''),'u').test(String(arg('value')==null?'':arg('value')));}catch(_){return false;}
    case 'length':var s=String(arg('value')==null?'':arg('value')),n=Array.from(s).length;return (a.min===undefined||n>=a.min)&&(a.max===undefined||n<=a.max);
    case 'numeric':var x=Number(arg('value'));if(empty(arg('value'))||isNaN(x))return false;return (a.min===undefined||x>=a.min)&&(a.max===undefined||x<=a.max);
    case 'email':return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(arg('value')==null?'':arg('value')));
    case 'and':return (a.values||[]).every(function(v){return truthy(self.value(v,scope));});
    case 'or':return (a.values||[]).some(function(v){return truthy(self.value(v,scope));});
    case 'not':return !truthy(arg('value'));
    case 'formatString':return String(arg('value')==null?'':arg('value')).replace(/\\\$\{/g,'\u0000').replace(/\$\{([^}]*)\}/g,function(_,p){var v=getAt(self.data,resolve(p.trim(),scope));return v==null?'':typeof v==='object'?JSON.stringify(v):String(v);}).replace(/\u0000/g,'$'+'{');
  }
  return undefined;
};
Surface.prototype.failedCheck=function(component,scope){
  var checks=component['@checks'];if(!Array.isArray(checks))return null;
  for(var i=0;i<checks.length;i++){if(!truthy(this.value(checks[i].condition,scope)))return checks[i].message||'';}
  return null;
};
Surface.prototype.refresh=function(){this.updaters.forEach(function(f){f();});};
// An earlier send error no longer applies once the person edits the form.
Surface.prototype.edited=function(){if(!this.busy&&this.section.querySelector('.a2ui-status.error'))this.status('');this.refresh();};
Surface.prototype.content=function(el){if(this.contentAttr)el.setAttribute(this.contentAttr,'');return el;};
Surface.prototype.common=function(el,component){
  var acc=component['@accessibility'];
  if(isObj(acc)){if(acc.label)el.setAttribute('aria-label',this.text(acc.label));if(acc.description)el.setAttribute('aria-description',this.text(acc.description));if(acc.hidden===true)el.setAttribute('aria-hidden','true');if(acc.live==='polite'||acc.live==='assertive')el.setAttribute('aria-live',acc.live);}
  if(typeof component.weight==='number'&&component.weight>0)el.style.flex=String(component.weight)+' 1 0';
  return el;
};
Surface.prototype.render=function(id,scope,depth){
  var component=this.components[id];if(!component||depth>40)return document.createTextNode('');
  var make=this['draw'+component.component];if(!make)return document.createTextNode('');
  return this.common(make.call(this,component,scope||'',depth+1),component);
};
Surface.prototype.children=function(el,component,scope,depth){
  var self=this,c=component.children;
  if(Array.isArray(c))c.forEach(function(id){el.appendChild(self.render(id,scope,depth));});
  else if(isObj(c)&&typeof c.componentId==='string'){var base=resolve(c.path,scope),list=getAt(this.data,base);if(Array.isArray(list))list.forEach(function(_,i){el.appendChild(self.render(c.componentId,base+'/'+i,depth));});}
  return el;
};
Surface.prototype.inline=function(parent,text){
  // Simple Markdown only: **bold**, *italic* and backtick code. No links, images or HTML.
  var re=/(\*\*[^*]+\*\*|\*[^*]+\*|\x60[^\x60]+\x60)/g,last=0,m;
  while((m=re.exec(text))){parent.appendChild(document.createTextNode(text.slice(last,m.index)));var t=m[0],el;
    if(t.indexOf('**')===0){el=document.createElement('strong');el.textContent=t.slice(2,-2);}else if(t.charAt(0)==='*'){el=document.createElement('em');el.textContent=t.slice(1,-1);}else{el=document.createElement('code');el.textContent=t.slice(1,-1);}
    parent.appendChild(el);last=m.index+t.length;}
  parent.appendChild(document.createTextNode(text.slice(last)));
};
Surface.prototype.drawText=function(component,scope){
  var self=this,el=document.createElement('div'),expanded=false;
  function draw(){
    var text=self.text(component.text,scope),h=/^(#{1,6})\s+(.*)$/.exec(text),node;
    if(h){node=document.createElement('h'+Math.min(6,h[1].length+1));node.className='a2ui-heading';self.inline(node,h[2]);}
    else{node=document.createElement('p');node.className='a2ui-text'+(component.variant==='caption'?' caption':'');self.inline(node,text);}
    el.replaceChildren(self.content(node));
    var lines=ext(component).max_lines;if(!lines||h)return;
    // max_lines extension: show that many lines and a Read more toggle when the text is longer.
    node.style.webkitLineClamp=String(lines);
    var more=document.createElement('button');more.type='button';more.className='a2ui-more';more.textContent=self.labels.readMore;more.hidden=true;el.appendChild(more);
    requestAnimationFrame(function(){more.hidden=!expanded&&node.scrollHeight<=node.clientHeight+1;});
    function show(){node.classList.toggle('clamped',!expanded);more.textContent=expanded?self.labels.showLess:self.labels.readMore;more.setAttribute('aria-expanded',String(expanded));}
    show();more.addEventListener('click',function(){expanded=!expanded;show();});
  }
  draw();this.updaters.push(draw);return el;
};
Surface.prototype.layout=function(className,component,scope,depth){
  var el=document.createElement('div');el.className=className;
  if(JUSTIFY[component.justify])el.style.justifyContent=JUSTIFY[component.justify];
  if(ALIGN[component.align])el.style.alignItems=ALIGN[component.align];
  return this.children(el,component,scope,depth);
};
Surface.prototype.drawColumn=function(c,s,d){return this.layout('a2ui-col',c,s,d);};
Surface.prototype.drawRow=function(c,s,d){return this.layout('a2ui-row',c,s,d);};
Surface.prototype.drawList=function(c,s,d){return this.layout('a2ui-list'+(c.direction==='horizontal'?' horizontal':''),c,s,d);};
Surface.prototype.drawCard=function(c,s,d){
  var self=this,el=document.createElement('div'),action=ext(c).close_action;el.className='a2ui-card';
  // steps extension: the step card replaces the child, which stays the fallback for other renderers.
  el.appendChild(Array.isArray(ext(c).steps)?this.steps(c,s):this.render(c.child,s,d));
  if(isObj(action)){
    // close_action extension: a close button that sends its event, like a Button's action.
    var x=document.createElement('button');x.type='button';x.className='a2ui-close';x.textContent='\u00d7';x.setAttribute('aria-label',this.labels.close);x.setAttribute('data-a2ui-component',c.id);
    el.classList.add('closable');el.appendChild(x);this.updaters.push(function(){x.disabled=self.closed||self.busy;});
    x.addEventListener('click',function(){if(action.event)self.send(c,action.event,s,x,true);else self.open(action,s);});
  }
  return el;
};
// A step card: numbered steps along the top, one step shown at a time, "View all steps" and "Next".
// Moving between steps stays in the page; only the last step's Done (done_action) reaches the agent.
Surface.prototype.steps=function(c,scope){
  var self=this,list=ext(c).steps,done=ext(c).done_action,current=0,all=false;
  var el=document.createElement('div');el.className='a2ui-steps';
  var dots=document.createElement('ol');dots.className='a2ui-step-dots';
  var body=document.createElement('div');body.className='a2ui-step-body';body.setAttribute('aria-live','polite');
  var bar=document.createElement('div');bar.className='a2ui-row a2ui-step-actions';
  var toggle=document.createElement('button');toggle.type='button';toggle.className='a2ui-button';
  var next=document.createElement('button');next.type='button';next.className='a2ui-button primary';
  bar.appendChild(toggle);bar.appendChild(next);
  function stepText(step){
    var wrap=document.createDocumentFragment(),h=document.createElement('h3');h.className='a2ui-heading a2ui-step-title';self.inline(h,String(step.title));wrap.appendChild(h);
    if(step.description){var p=document.createElement('p');p.className='a2ui-text a2ui-step-text';self.inline(p,String(step.description));wrap.appendChild(p);}
    return wrap;
  }
  function draw(){
    dots.replaceChildren();
    list.forEach(function(step,i){
      var li=document.createElement('li'),b=document.createElement('button');b.type='button';b.className='a2ui-step-dot'+(i===current&&!all?' current':'');
      b.textContent=String(i+1);b.setAttribute('aria-label',String(self.labels.step||'').replace('{{value0}}',String(i+1))+': '+step.title);
      if(i===current&&!all)b.setAttribute('aria-current','step');
      b.addEventListener('click',function(){current=i;all=false;draw();});li.appendChild(b);dots.appendChild(li);
    });
    body.replaceChildren();
    if(all){var ol=document.createElement('ol');ol.className='a2ui-step-list';list.forEach(function(step){var li=document.createElement('li');li.appendChild(stepText(step));ol.appendChild(li);});body.appendChild(ol);}
    else body.appendChild(stepText(list[current]));
    toggle.textContent=all?self.labels.oneStep:self.labels.allSteps;toggle.setAttribute('aria-expanded',String(all));
    var last=current===list.length-1;
    next.hidden=all||(last&&!isObj(done));next.textContent=last?self.labels.done:self.labels.next;
    if(last)next.setAttribute('data-a2ui-component',c.id);else next.removeAttribute('data-a2ui-component');
    next.disabled=last&&(self.closed||self.busy);
  }
  toggle.addEventListener('click',function(){all=!all;draw();});
  next.addEventListener('click',function(){
    if(current<list.length-1){current++;draw();next.focus();return;}
    if(done.event)self.send(c,done.event,scope,next,true);else self.open(done,scope);
  });
  el.appendChild(dots);el.appendChild(body);el.appendChild(bar);draw();
  // On reload of a finished card, open the last step so its Done shows as the one pressed.
  if(this.chosenId===c.id){current=list.length-1;draw();}
  this.updaters.push(function(){var last=current===list.length-1;next.disabled=last&&(self.closed||self.busy);});
  return el;
};
Surface.prototype.drawDivider=function(c){var el=document.createElement('hr');el.className='a2ui-divider'+(c.axis==='vertical'?' vertical':'');return el;};
// Inputs write to the local data model; nothing reaches the agent until a button sends an event.
Surface.prototype.bind=function(component,scope,read,write,control){
  var self=this,path=isObj(component.value)&&typeof component.value['@path']==='string'?resolve(component.value['@path'],scope):null;
  write(this.value(component.value,scope));
  control.addEventListener(control.type==='checkbox'||control.type==='radio'?'change':'input',function(){if(path){self.data=setAt(self.data,path,read());}self.touch(control);self.edited();});
  this.updaters.push(function(){if(document.activeElement!==control)write(self.value(component.value,scope));});
};
Surface.prototype.field=function(component,scope,control,label){
  var self=this,wrap=document.createElement('div'),error=document.createElement('p'),id='a2ui-'+this.surfaceId+'-'+component.id+'-'+(this.inputs.length);
  wrap.className='a2ui-field';control.id=id;error.className='a2ui-error';error.id=id+'-error';error.hidden=true;
  if(label!==undefined){var l=document.createElement('label');l.htmlFor=id;l.textContent=this.text(label,scope);this.content(l);wrap.appendChild(l);}
  wrap.appendChild(control.parentNode&&control.parentNode!==wrap?control.parentNode:control);wrap.appendChild(error);
  var entry={control:control,touched:false,check:function(){var msg=self.failedCheck(component,scope),show=msg!==null&&entry.touched;
    error.hidden=!show;error.textContent=show?msg:'';if(show&&self.contentAttr)error.setAttribute(self.contentAttr,'');
    control.classList.toggle('a2ui-invalid',show);if(show){control.setAttribute('aria-invalid','true');control.setAttribute('aria-describedby',error.id);}else{control.removeAttribute('aria-invalid');control.removeAttribute('aria-describedby');}
    return msg===null;}};
  control.a2uiEntry=entry;this.inputs.push(entry);this.updaters.push(entry.check);
  return wrap;
};
Surface.prototype.touch=function(control){var e=control.a2uiEntry||(control.closest('[data-a2ui-group]')||{}).a2uiEntry;if(e)e.touched=true;};
Surface.prototype.drawTextField=function(component,scope){
  var v=component.variant,control=document.createElement(v==='longText'?'textarea':'input');
  if(v!=='longText')control.type=v==='number'?'number':v==='obscured'?'password':'text';
  if(component.placeholder!==undefined)control.placeholder=this.text(component.placeholder,scope);
  var wrap=this.field(component,scope,control,component.label);
  this.bind(component,scope,function(){return v==='number'&&control.value!==''?Number(control.value):control.value;},function(x){control.value=x==null?'':String(x);},control);
  return wrap;
};
Surface.prototype.drawCheckBox=function(component,scope){
  var label=document.createElement('label'),control=document.createElement('input'),span=document.createElement('span');
  label.className='a2ui-check';control.type='checkbox';span.textContent=this.text(component.label,scope);this.content(span);label.appendChild(control);label.appendChild(span);
  var wrap=this.field(component,scope,control);
  this.bind(component,scope,function(){return control.checked;},function(x){control.checked=x===true;},control);
  return wrap;
};
Surface.prototype.drawChoicePicker=function(component,scope){
  var self=this,multi=component.variant==='multipleSelection',set=document.createElement('fieldset'),opts=document.createElement('div'),error=document.createElement('p');
  set.className='a2ui-choices'+(component.displayStyle==='chips'?' chips':'');set.setAttribute('data-a2ui-group','');opts.className='a2ui-options';
  if(component.label!==undefined){var legend=document.createElement('legend');legend.textContent=this.text(component.label,scope);this.content(legend);set.appendChild(legend);}
  var name='a2ui-'+this.surfaceId+'-'+component.id+'-'+this.inputs.length,path=isObj(component.value)&&typeof component.value['@path']==='string'?resolve(component.value['@path'],scope):null,boxes=[];
  var details=isObj(ext(component).option_details)?ext(component).option_details:{};
  (component.options||[]).forEach(function(o){var l=document.createElement('label'),c=document.createElement('input'),s=document.createElement('span'),d=details[o.value];
    l.className='a2ui-check';c.type=multi?'checkbox':'radio';c.name=name;c.value=String(o.value);s.textContent=self.text(o.label,scope);self.content(s);l.appendChild(c);
    if(isObj(d)&&(d.description||d.recommended)){
      // option_details extension: a description line and a Recommended badge.
      var body=document.createElement('span'),title=document.createElement('span');body.className='a2ui-option-body';title.className='a2ui-option-title';title.appendChild(s);
      if(d.recommended===true){var badge=document.createElement('span');badge.className='a2ui-badge';badge.textContent=self.labels.recommended;title.appendChild(badge);}
      body.appendChild(title);if(d.description){var p=document.createElement('span');p.className='a2ui-option-description';p.textContent=String(d.description);self.content(p);body.appendChild(p);}
      l.classList.add('detailed');l.appendChild(body);
    }else l.appendChild(s);
    opts.appendChild(l);boxes.push(c);
    c.addEventListener('change',function(){var chosen=boxes.filter(function(b){return b.checked;}).map(function(b){return b.value;});if(path)self.data=setAt(self.data,path,chosen);entry.touched=true;self.edited();});});
  set.appendChild(opts);error.className='a2ui-error';error.hidden=true;error.id=name+'-error';set.appendChild(error);
  function write(){var current=self.value(component.value,scope);current=Array.isArray(current)?current.map(String):[];boxes.forEach(function(b){b.checked=current.indexOf(b.value)!==-1;});}
  var entry={control:boxes[0]||set,touched:false,check:function(){var msg=self.failedCheck(component,scope),show=msg!==null&&entry.touched;error.hidden=!show;error.textContent=show?msg:'';if(show&&self.contentAttr)error.setAttribute(self.contentAttr,'');if(show)set.setAttribute('aria-describedby',error.id);else set.removeAttribute('aria-describedby');return msg===null;}};
  set.a2uiEntry=entry;this.inputs.push(entry);write();this.updaters.push(write,entry.check);
  return set;
};
Surface.prototype.drawDateTimeInput=function(component,scope){
  var control=document.createElement('input'),date=component.enableDate===true,time=component.enableTime===true;
  control.type=date&&!time?'date':time&&!date?'time':'datetime-local';
  if(component.min!==undefined)control.min=this.text(component.min,scope);if(component.max!==undefined)control.max=this.text(component.max,scope);
  var wrap=this.field(component,scope,control,component.label);
  this.bind(component,scope,function(){return control.value;},function(x){control.value=x==null?'':String(x).replace(/(\d\d:\d\d)(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?$/,'$1');},control);
  return wrap;
};
Surface.prototype.drawSlider=function(component,scope){
  var control=document.createElement('input'),out=document.createElement('output'),row=document.createElement('div'),min=Number(component.min||0),max=Number(component.max);
  control.type='range';control.min=String(min);control.max=String(max);control.step=component.steps>0?String((max-min)/component.steps):'any';
  row.className='a2ui-range';row.appendChild(control);row.appendChild(out);
  var wrap=this.field(component,scope,control,component.label);
  this.bind(component,scope,function(){return Number(control.value);},function(x){if(x!=null&&x!=='')control.value=String(x);out.textContent=control.value;},control);
  control.addEventListener('input',function(){out.textContent=control.value;});
  return wrap;
};
Surface.prototype.drawButton=function(component,scope,depth){
  var self=this,button=document.createElement('button');button.setAttribute('data-a2ui-component',component.id);
  button.type='button';button.className='a2ui-button'+(component.variant==='primary'?' primary':component.variant==='borderless'?' borderless':'');
  button.appendChild(this.render(component.child,scope,depth));
  var action=component.action||{};
  function state(){button.disabled=self.closed||self.busy||self.failedCheck(component,scope)!==null;}
  this.updaters.push(state);state();
  button.addEventListener('click',function(){
    if(action.event)self.send(component,action.event,scope,button);else self.open(action,scope);
  });
  return button;
};
Surface.prototype.open=function(action,scope){
  if(!action.functionCall||action.functionCall['@call']!=='openUrl')return;
  var url=this.text((action.functionCall.args||{}).url,scope);if(/^https?:\/\//i.test(url))window.open(url,'_blank','noopener,noreferrer');
};
// What the person picked, for the "You chose" line: the event's userMessage; else, on a surface
// whose only input is one choice picker, the picked options; else, on a surface with no inputs,
// the button's text. Otherwise null, and the plain "sent" line shows.
var INPUTS=['TextField','CheckBox','ChoicePicker','DateTimeInput','Slider'];
Surface.prototype.choiceText=function(id){
  var self=this,c=this.components[id],ev=c&&c.action&&c.action.event;if(!ev)return null;
  if(ev.userMessage!==undefined){var m=this.text(ev.userMessage,'');if(m)return m;}
  var inputs=Object.keys(this.components).map(function(k){return self.components[k];}).filter(function(x){return INPUTS.indexOf(x.component)!==-1;});
  if(inputs.length===1&&inputs[0].component==='ChoicePicker'){
    var picker=inputs[0],picked=this.value(picker.value,'');picked=Array.isArray(picked)?picked.map(String):[];
    var names=(picker.options||[]).filter(function(o){return picked.indexOf(String(o.value))!==-1;}).map(function(o){return self.text(o.label,'');});
    return names.length?names.join(', '):null;
  }
  if(inputs.length===0){var child=this.components[c.child];return child&&child.component==='Text'?this.text(child.text,'').replace(/^#+\s*/,''):null;}
  return null;
};
Surface.prototype.done=function(id){var t=this.choiceText(id);return t?String(this.labels.chose||'').replace('{{value0}}',t):this.labels.sent;};
Surface.prototype.status=function(text,error){var s=this.section.querySelector('.a2ui-status');s.hidden=!text;s.textContent=text||'';s.classList.toggle('error',Boolean(error));return s;};
// The pressed button stays marked, like a picked option on a decision card.
Surface.prototype.markChosen=function(id){if(!id)return;this.section.querySelectorAll('[data-a2ui-component="'+CSS.escape(id)+'"]').forEach(function(b){b.classList.add('chosen');b.setAttribute('aria-pressed','true');});};
Surface.prototype.close=function(){this.closed=true;this.section.querySelectorAll('input,textarea').forEach(function(c){c.disabled=true;});this.refresh();};
// skipChecks: a close button dismisses the form, so its fields need not be valid.
Surface.prototype.send=async function(component,event,scope,button,skipChecks){
  if(this.closed||this.busy)return;
  if(!skipChecks){
    var invalid=null;this.inputs.forEach(function(e){e.touched=true;});this.refresh();
    this.inputs.forEach(function(e){if(!invalid&&!e.check())invalid=e.control;});
    if(invalid){this.status(this.labels.fixFields,true);invalid.focus();return;}
  }
  var self=this,context={};Object.keys(event.context||{}).forEach(function(k){var v=self.value(event.context[k],scope);context[k]=v===undefined?null:v;});
  var action={name:event.name,sourceComponentId:component.id,context:context};
  if(event.userMessage!==undefined){var m=this.text(event.userMessage,scope);if(m)action.userMessage=m;}
  this.busy=true;this.refresh();this.status(this.labels.sending);
  try{
    var response=await fetch(APP_BASE+'/api/reply',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({message_id:this.messageId,a2ui_action:Object.assign({surfaceId:this.surfaceId},action),a2ui_data_model:this.data})});
    var result=await response.json().catch(function(){return {};});
    if(!response.ok||!result.ok)throw Error('send');
    this.busy=false;this.close();this.markChosen(component.id);this.status(this.done(component.id)).focus();
    // The question now has its reply, so the typed-reply form on this page has nothing left to save.
    document.querySelectorAll('[data-question="'+CSS.escape(this.messageId)+'"]').forEach(function(el){el.hidden=true;});
    document.dispatchEvent(new CustomEvent('app:reply-saved',{detail:{id:this.messageId,message:null,source:'a2ui'}}));
  }catch(_){this.busy=false;this.refresh();this.status(this.labels.failed,true);button.focus();}
};
var surfaces=[];
// A typed reply answers the question too; its forms then stop sending.
document.addEventListener('app:reply-saved',function(event){var d=event.detail||{};if(d.source==='a2ui')return;
  surfaces.forEach(function(s){if(s.messageId===d.id&&!s.closed){s.close();s.status(s.labels.closed);}});});
function mount(section){
  var node=section.querySelector('[data-a2ui-spec]');if(!node||section.dataset.a2uiMounted)return;section.dataset.a2uiMounted='1';
  var spec;try{spec=JSON.parse(node.textContent);}catch(_){return;}
  var surface=new Surface(section,spec,typeof A2UI_LABELS==='object'?A2UI_LABELS:{});surfaces.push(surface);
  section.querySelector('.a2ui-root').appendChild(surface.render('root','',0));
  if(surface.closed){surface.close();if(spec.acted){surface.markChosen(spec.chosen);surface.status(surface.done(spec.chosen));}else if(spec.answered)surface.status(surface.labels.closed);}
}
document.querySelectorAll('[data-a2ui-surface]').forEach(mount);
})();
`;
