/** Shared browser controller. User filenames and content never become markup. */
export const AUDIO_INTAKE_CLIENT = String.raw`
(function () {
  'use strict';
  var config = window.AudioIntakeConfig;
  function t(key) {
    var lang = (document.documentElement.lang || 'en').split('-')[0];
    return (config.catalogs[lang] || config.catalogs.en)[key] || key;
  }
  function cleanName(value) { return value.replace(/\s+/g, ' ').trim().slice(0, 300).trim(); }
  function classify(type, name) {
    type = (type || '').toLowerCase().split(';')[0];
    var audio = {'audio/mpeg':'audio/mpeg','audio/mp3':'audio/mpeg','audio/mp4':'audio/mp4','audio/x-m4a':'audio/mp4','audio/m4a':'audio/mp4','audio/aac':'audio/aac','audio/wav':'audio/wav','audio/x-wav':'audio/wav','audio/wave':'audio/wav'};
    var documents = {'text/plain':'text','text/markdown':'markdown','text/x-markdown':'markdown','text/html':'html'};
    if (audio[type]) return {kind:'audio', type:audio[type]};
    if (documents[type]) return {kind:'document', format:documents[type]};
    if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') {
      if (!name) return {kind:'unknown'};
      var ext = name.split('.').pop().toLowerCase();
      var audioExt = {mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',wav:'audio/wav'};
      var textExt = {txt:'text',md:'markdown',markdown:'markdown',html:'html',htm:'html'};
      if (audioExt[ext]) return {kind:'audio',type:audioExt[ext]};
      if (textExt[ext]) return {kind:'document',format:textExt[ext]};
    }
    return {kind:'unsupported'};
  }
  async function api(path, init) {
    var response = await fetch(config.base + path, Object.assign({credentials:'same-origin'}, init));
    var body;
    try { body = await response.json(); } catch (_) {}
    if (!response.ok || !body || !body.ok || !body.data || !body.data.audio) throw new Error('request');
    return body.data.audio;
  }
  async function rename(id, title) {
    return api('/api/audio/' + encodeURIComponent(id), {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:title})});
  }
  window.AudioIntake = {rename:rename, mount:function (options) {
    var zone = document.getElementById('audio-drop');
    if (!zone || zone.dataset.intakeReady) return;
    zone.dataset.intakeReady = 'true';
    var fileInput = document.getElementById('file'), title = document.getElementById('upload-title');
    var panel = document.getElementById('intake-progress'), status = document.getElementById('intake-status');
    var progress = document.getElementById('upload-progress'), message = document.getElementById('msg');
    var heading = zone.querySelector('.drop-title'), active = null, depth = 0;
    var timers = [], motionPending = false, outcome = null, resetTimer = 0;
    var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    function say(key, kind) { message.textContent = key ? t(key) : ''; message.className = kind || ''; }
    function setKind(kind) {
      zone.dataset.kind = kind;
      var labels = {unknown:'Drop audio or a document here',audio:'Drop audio here',document:'Drop a document here',text:'Drop text here',unsupported:'This file type isn’t supported',multiple:'Add one item at a time.'};
      heading.textContent = t(labels[kind]);
    }
    function cancelMotion() { timers.forEach(clearTimeout); timers = []; motionPending = false; outcome = null; clearTimeout(resetTimer); }
    function idle() {
      if (active || motionPending) return;
      cancelMotion(); depth = 0; setKind('unknown'); zone.dataset.motion = 'idle';
    }
    function showOutcome() {
      if (outcome === null || motionPending) return;
      zone.dataset.motion = outcome;
      resetTimer = setTimeout(idle, 2200);
    }
    function animateReceipt() {
      cancelMotion(); motionPending = true; zone.dataset.motion = 'received';
      if (reduceMotion.matches) { zone.dataset.motion = 'unwrapped'; motionPending = false; return; }
      timers.push(setTimeout(function () { zone.dataset.motion = 'opening'; }, 180));
      timers.push(setTimeout(function () { zone.dataset.motion = 'unwrapped'; }, 620));
      timers.push(setTimeout(function () { motionPending = false; showOutcome(); }, 1060));
    }
    function reject(key) {
      cancelMotion(); fileInput.value = ''; depth = 0; zone.dataset.motion = 'idle'; setKind('unsupported'); say(key, 'err');
    }
    function begin(name, kind) {
      if (active) return null;
      var job = {name:name, kind:kind}; active = job;
      title.value = name; title.disabled = false; panel.hidden = false;
      status.textContent = t(kind === 'audio' ? 'Uploading…' : 'Making audio…');
      progress.removeAttribute('value'); fileInput.disabled = true;
      zone.setAttribute('aria-disabled', 'true'); zone.setAttribute('aria-busy', 'true');
      setKind(kind); say(''); animateReceipt();
      return job;
    }
    function end(success) {
      active = null; panel.hidden = true; title.disabled = false; fileInput.disabled = false; fileInput.value = '';
      zone.removeAttribute('aria-disabled'); zone.removeAttribute('aria-busy');
      outcome = success ? 'done' : 'failed'; showOutcome();
    }
    function failed(job, key) { if (active !== job) return; end(false); say(key, 'err'); }
    async function finished(audio, job) {
      if (active !== job) return;
      var wanted = cleanName(title.value) || job.name, wasEditing = document.activeElement === title, nameFailed = false;
      title.disabled = true;
      if (wanted !== audio.title) {
        try { audio = await rename(audio.id, wanted); } catch (_) { nameFailed = true; }
      }
      end(true);
      options.onAdded(audio, {wanted:wanted, nameFailed:nameFailed, wasEditing:wasEditing});
      say(nameFailed ? 'Audio was added, but its name could not be saved. Edit the name below.' : job.kind === 'audio' ? 'Uploaded.' : 'Started. This page updates when the audio is ready.', nameFailed ? 'err' : 'ok');
    }
    async function submitText(text, job, format) {
      if (active !== job) return;
      if (!text.trim() || text.indexOf('\u0000') !== -1) { failed(job, 'That document could not be read. Use UTF-8 text, Markdown or HTML.'); return; }
      if (text.length > 400000) { failed(job, 'Use a document or paste shorter than 400,000 characters.'); return; }
      try {
        var audio = await api('/api/audio', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:job.name,document:text,format:format})});
        await finished(audio, job);
      } catch (_) { failed(job, 'The document could not be added. Try again.'); }
    }
    function takeFiles(files) {
      if (!files || !files.length || active) return;
      if (files.length !== 1) { reject('Add one item at a time.'); return; }
      var file = files[0], info = classify(file.type, file.name);
      if (info.kind !== 'audio' && info.kind !== 'document') { reject('Choose an MP3, M4A, AAC or WAV audio file, or a TXT, Markdown or HTML document.'); return; }
      if (!file.size) { reject('That file is empty.'); return; }
      if (info.kind === 'audio' && file.size > 100 * 1024 * 1024) { reject('Choose an audio file smaller than 100 MB.'); return; }
      if (info.kind === 'document' && file.size > 2 * 1024 * 1024) { reject('Choose a document smaller than 2 MB.'); return; }
      var name = cleanName(file.name.replace(/\.[A-Za-z0-9]{1,10}$/, '')) || t(info.kind === 'audio' ? 'Untitled audio' : 'Untitled document');
      var job = begin(name, info.kind);
      if (!job) return;
      if (info.kind === 'document') {
        status.textContent = t('Reading document…');
        file.arrayBuffer().then(function (bytes) {
          var text = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
          status.textContent = t('Making audio…');
          return submitText(text, job, info.format);
        }).catch(function () { failed(job, 'That document could not be read. Use UTF-8 text, Markdown or HTML.'); });
        return;
      }
      var xhr = new XMLHttpRequest();
      xhr.open('POST', config.base + '/api/audio?title=' + encodeURIComponent(name));
      xhr.setRequestHeader('Content-Type', info.type); xhr.withCredentials = true;
      xhr.upload.onprogress = function (event) { if (active === job && event.lengthComputable) progress.value = event.loaded / event.total; };
      xhr.onerror = xhr.onabort = function () { failed(job, 'The upload failed. Check your connection and try again.'); };
      xhr.onload = function () {
        var body; try { body = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status === 201 && body && body.ok && body.data && body.data.audio) finished(body.data.audio, job);
        else failed(job, 'The upload failed. Check your connection and try again.');
      };
      xhr.send(file);
    }
    function takeText(text) {
      if (active || !text || !text.trim()) return;
      if (text.length > 400000) { reject('Use a document or paste shorter than 400,000 characters.'); return; }
      var first = text.split(/\r?\n/).find(function (line) { return line.trim(); }) || '';
      var name = cleanName(first.replace(/^\s*#{1,6}\s+/, '')).slice(0, 80) || t('Pasted text');
      var job = begin(name, 'text'); if (job) submitText(text, job);
    }
    function dragKind(data) {
      var files = Array.from(data && data.items || []).filter(function (item) { return item.kind === 'file'; });
      if (files.length > 1) return 'multiple';
      if (files.length) return classify(files[0].type).kind;
      if (Array.from(data && data.types || []).some(function (type) { return type === 'text/plain' || type === 'text/html'; })) return 'text';
      return 'unknown';
    }
    function over(data) { if (active) return; cancelMotion(); setKind(dragKind(data)); zone.dataset.motion = 'over'; }
    zone.addEventListener('click', function () { if (!active) fileInput.click(); });
    fileInput.addEventListener('change', function () { takeFiles(fileInput.files); });
    fileInput.addEventListener('cancel', idle);
    zone.addEventListener('dragenter', function (event) { event.preventDefault(); if (!active) { depth++; over(event.dataTransfer); } });
    zone.addEventListener('dragover', function (event) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = active ? 'none' : 'copy'; over(event.dataTransfer); });
    zone.addEventListener('dragleave', function () { depth = Math.max(0, depth - 1); if (!depth) idle(); });
    zone.addEventListener('drop', function (event) {
      event.preventDefault(); depth = 0;
      if (active || !event.dataTransfer) return;
      if (event.dataTransfer.files.length) takeFiles(event.dataTransfer.files);
      else { var text = event.dataTransfer.getData('text/plain'); if (text.trim()) takeText(text); else idle(); }
    });
    document.addEventListener('paste', function (event) {
      if (event.defaultPrevented || !event.clipboardData) return;
      var path = event.composedPath ? event.composedPath() : [event.target, document.activeElement];
      if (path.some(function (node) { return node instanceof Element && node.closest('input,textarea,select,[contenteditable],dialog,[role="dialog"]'); })) return;
      var files = event.clipboardData.files, text = event.clipboardData.getData('text/plain');
      if (!files.length && !text.trim()) return;
      event.preventDefault(); if (active) return;
      if (files.length) takeFiles(files); else takeText(text);
    });
    window.addEventListener('pagehide', cancelMotion, {once:true});
    setKind('unknown'); zone.dataset.motion = 'idle';
    return {isBusy:function () { return active !== null; }};
  }};
})();
`;
