import { intakeCatalogs } from "./intake-i18n";
import { AUDIO_INTAKE_CLIENT } from "./intake-browser";

export const AUDIO_INTAKE_CSS = `
.audio-composer{display:grid;gap:1rem}
.audio-composer [hidden]{display:none!important}
.audio-drop{box-sizing:border-box;display:grid;justify-items:center;align-content:center;width:100%;border:1px dashed var(--line,#c6d9d6);border-radius:var(--control-radius,.75rem);background:var(--surface,#f5f8f7);color:var(--primary,#2c6362);font:inherit;cursor:pointer;transition:background-color .15s,border-color .15s}
.audio-drop:hover{border-color:var(--primary,#2c6362);background:var(--sand,#eaf2f2)}
.audio-drop:focus-visible,.audio-composer input:focus-visible{outline:2px solid var(--accent,#246361);outline-offset:3px}
.audio-drop[aria-disabled=true]{cursor:progress}
.drop-title{font-size:1rem;line-height:1.5;font-weight:600}
.drop-copy{font-size:.8125rem;line-height:1.6;color:var(--muted,#506968)}
.audio-composer .hint{font-size:.8125rem;line-height:1.6;margin:0;color:var(--muted,#506968)}
.intake-progress{display:grid;gap:.75rem;padding-top:.25rem}
.intake-progress .field{display:grid;gap:.5rem;min-width:0}
.intake-progress label{font-size:.8125rem;font-weight:600;color:var(--muted,#506968)}
.intake-progress input{box-sizing:border-box;width:100%;min-width:0;min-height:44px;font:inherit;border:1px solid var(--line,#c6d9d6);border-radius:var(--control-radius,.75rem);padding:.625rem .75rem;background:var(--paper,white);color:var(--ink,#183c3c)}
.intake-progress progress{width:100%;height:.625rem;accent-color:var(--primary,#2c6362)}
.audio-drop{min-height:12rem;gap:.5rem;overflow:hidden;padding:1.5rem 1rem}
.audio-drop .envelope{width:88px;height:80px;margin:0 0 .25rem;overflow:visible}
.drop-wait{opacity:1;transform-origin:48px 48px;transition:opacity 100ms,transform 180ms cubic-bezier(.2,0,0,1)}
.drop-unsupported,.paper-audio{display:none}
.audio-drop[data-kind=audio] .paper-audio{display:block}
.audio-drop[data-kind=audio] .paper-document,.audio-drop[data-kind=unknown] .env-stamp{display:none}
.audio-drop[data-kind=unsupported] .drop-unsupported{display:block}
.audio-drop[data-kind=unsupported] .drop-generic{display:none}
.env-shell{opacity:0;transform:translate(28px,-9px) rotate(9deg);transform-origin:48px 54px;transition:transform 280ms cubic-bezier(.16,1,.3,1),opacity 120ms}
.env-flap-open{opacity:0;transform:translateY(9px) scaleY(.2);transform-origin:48px 32px;transition:transform 240ms cubic-bezier(.2,0,0,1),opacity 100ms}
.env-flap-closed{transform-origin:48px 32px;transition:transform 160ms cubic-bezier(.2,0,0,1),opacity 100ms}
.env-stamp{opacity:.7;transition:opacity 100ms}
.env-paper{opacity:0;transform:translateY(9px);transform-origin:48px 45px;transition:transform 340ms cubic-bezier(.16,1,.3,1),opacity 140ms}
.env-check{opacity:0;transform:translateY(3px) scale(.84);transform-origin:68px 61px;transition:transform 220ms cubic-bezier(.2,0,0,1),opacity 120ms}
.audio-drop[data-motion=over]{border-color:var(--primary);background:var(--sand)}
.audio-drop[data-kind=unsupported]{border-color:var(--error)}
.audio-drop[data-kind=unsupported] .drop-wait{stroke:var(--error)}
.audio-drop:not([data-kind=unsupported]):not([data-kind=multiple]):is([data-motion=over],[data-motion=received],[data-motion=opening],[data-motion=unwrapped],[data-motion=done],[data-motion=failed]) .drop-wait{opacity:0;transform:translateY(3px) scale(.94)}
.audio-drop:not([data-kind=unsupported]):not([data-kind=multiple])[data-motion=over] .env-shell{opacity:1;transform:translate(0,0) rotate(0)}
.audio-drop[data-motion=received] .env-shell{opacity:1;transform:translate(0,2px) rotate(-2deg)}
.audio-drop[data-motion=opening] .env-shell{opacity:1;transform:translate(0,0) rotate(0)}
.audio-drop:is([data-motion=opening],[data-motion=unwrapped],[data-motion=done],[data-motion=failed]) .env-flap-open{opacity:1;transform:translateY(0) scaleY(1)}
.audio-drop:is([data-motion=opening],[data-motion=unwrapped],[data-motion=done],[data-motion=failed]) .env-flap-closed{opacity:0;transform:scaleY(.05)}
.audio-drop:is([data-motion=opening],[data-motion=unwrapped],[data-motion=done],[data-motion=failed]) .env-stamp{opacity:0}
.audio-drop[data-motion=opening] .env-paper{opacity:1;transform:translateY(-18px);transition-delay:100ms}
.audio-drop:is([data-motion=unwrapped],[data-motion=done],[data-motion=failed]) .env-paper{opacity:1;transform:translateY(-4px) scale(1.15)}
.audio-drop[data-motion=unwrapped] .env-paper{transition-delay:280ms}
.audio-drop[data-motion=unwrapped] .env-shell{animation:envelope-toss 420ms cubic-bezier(.4,0,.8,.4) both}
.audio-drop:is([data-motion=done],[data-motion=failed]) .env-shell{opacity:0;transform:translate(-122px,24px) rotate(-38deg);transition:none}
@keyframes envelope-toss{0%{opacity:1;transform:translate(0,0) rotate(0)}30%{opacity:1;transform:translate(-22px,-10px) rotate(-9deg)}72%{opacity:.75;transform:translate(-76px,-5px) rotate(-25deg)}100%{opacity:0;transform:translate(-122px,24px) rotate(-38deg)}}
.audio-drop[data-motion=done] .env-check{opacity:1;transform:translateY(0) scale(1)}
.audio-drop[aria-disabled=true]{opacity:1}
@media(prefers-reduced-motion:reduce){.envelope *{transition:none!important;animation:none!important}.audio-drop{transition:none}.audio-drop[data-motion=unwrapped] .env-shell{opacity:0;transform:none}.audio-drop[data-motion=opening] .env-paper{transform:translateY(-4px) scale(1.15)}}
`;
const ENVELOPE = `<svg class="envelope" viewBox="0 0 96 84" width="88" height="80" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
 <g class="drop-wait" stroke="#2c6362" stroke-width="1.6">
  <path d="M23 53v11a4 4 0 0 0 4 4h42a4 4 0 0 0 4-4V53"/>
  <g class="drop-generic"><path d="M48 22v29m-9-9 9 9 9-9"/></g>
  <g class="drop-unsupported"><circle cx="48" cy="37" r="15"/><path d="m38 27 20 20"/></g>
 </g>
 <g class="env-shell env-back">
  <path class="env-flap-open" d="M15 33 44 9Q48 6 52 9L81 33" fill="#dce9e4" stroke="#7d9f95" stroke-width="1.5"/>
  <rect x="15" y="32" width="66" height="42" rx="5" fill="#cbded5" stroke="#7d9f95" stroke-width="1.5"/>
 </g>
 <g class="env-paper">
  <rect x="30" y="26" width="36" height="38" rx="3" fill="#fff" stroke="#93afa5" stroke-width="1.4"/>
  <g class="paper-audio" stroke="#2c6362" stroke-width="1.6"><path d="M38 37v6m5-10v14m5-17v20m5-17v14m5-10v6"/></g>
  <g class="paper-document" stroke="#2c6362" stroke-width="1.5"><path d="M37 35h22M37 41h22M37 47h16M37 53h19"/></g>
 </g>
 <g class="env-shell env-front">
  <path d="M15 34 44 55Q48 58 52 55L81 34v35a5 5 0 0 1-5 5H20a5 5 0 0 1-5-5Z" fill="#f1f6f3" stroke="#7d9f95" stroke-width="1.5"/>
  <path d="m16 72 24-21m40 21L56 51" stroke="#adc6ba" stroke-width="1.2"/>
  <path class="env-flap-closed" d="M16 33 44 55Q48 58 52 55L80 33" fill="#e3eee7" stroke="#7d9f95" stroke-width="1.5"/>
  <g class="env-stamp" stroke="#2c6362" stroke-width="1.2">
   <path class="paper-audio" d="M38 62v3m5-5v7m5-9v11m5-9v7m5-5v3"/>
   <path class="paper-document" d="M39 60h18m-18 4h18m-18 4h11"/>
  </g>
 </g>
 <g class="env-check"><circle cx="68" cy="61" r="10" fill="#2c6362" stroke="#fff" stroke-width="2.5"/><path d="m63.5 61 3 3 6-6" stroke="#fff" stroke-width="1.7"/></g>
</svg>`;
const esc = (value:string) => value.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));

export function audioIntakeMarkup(language = "en"): string {
  const labels:Record<string,string> = intakeCatalogs[language as keyof typeof intakeCatalogs] || intakeCatalogs.en;
  const t = (key:string) => esc(labels[key] || key);
  return `<section class="card audio-composer" aria-label="${t("Publish audio")}">
    <button id="audio-drop" class="audio-drop" type="button" aria-label="${t("Add audio, a document or paste text")}" aria-describedby="audio-input-help" data-kind="unknown" data-motion="idle">
      ${ENVELOPE}<span class="drop-title">${t("Drop audio or a document here")}</span>
      <span class="drop-copy">${t("Click to choose a file, or paste.")}</span>
    </button>
    <input id="file" type="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/x-wav,text/plain,text/markdown,text/html,.mp3,.m4a,.aac,.wav,.txt,.md,.markdown,.html,.htm" hidden>
    <p id="audio-input-help" class="hint">${t("MP3, M4A, AAC or WAV; TXT, Markdown or HTML. Audio up to 100 MB.")}</p>
    <div id="intake-progress" class="intake-progress" hidden>
      <div class="field"><label for="upload-title">${t("Audio name")}</label><input id="upload-title" type="text" maxlength="300" autocomplete="off"></div>
      <progress id="upload-progress" max="1" aria-label="${t("Upload progress")}"></progress>
      <p id="intake-status" class="hint" role="status" aria-live="polite"></p>
    </div>
  </section>`;
}

export function audioIntakeScript(base = ""): string {
  return `window.AudioIntakeConfig=${JSON.stringify({base,catalogs:intakeCatalogs}).replace(/</g,"\\u003c")};\n` + AUDIO_INTAKE_CLIENT;
}
