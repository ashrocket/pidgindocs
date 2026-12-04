# Artifact attributes

This note is the design for attribute-driven artifacts: markup in a rendered artifact carries declarative attributes, and the platform gives those attributes behaviour. The page's own script does not. The first attribute is `autoplay`. The note also fixes the bridge between an artifact and the shell, the viewer preference store, and the contracts for callbacks to code, to a model and to the publishing agent.

Status: phase one is built (see [Phased plan](#phased-plan)). Callbacks are specified here and stubbed in code.

## The problem

An author who wants narration that follows the reader writes it by hand today: an `IntersectionObserver`, a play queue, a toggle, and a "disable autoplay" checkbox. Every page repeats that code, and every page gets one part wrong in the same way. An artifact is served under `sandbox allow-scripts allow-downloads`, so its origin is opaque and `localStorage` throws. A checkbox built inside the page lasts for one visit and never reaches the next artifact.

The viewer wants one setting, **Disable autoplay**, that holds for every artifact and survives a reload. Only the platform can keep that promise, because only the platform has an origin, a session and a database.

## Decisions

| Question | Decision |
| --- | --- |
| Attribute names | `data-<slug>-<name>`. The slug is the edition's (`pidgin` in this core, `duva` on Duva). Every edition also accepts the core spelling. |
| First attribute | `data-duva-autoplay` on any playable: `rendered`, `visible` or `scroll`. |
| Generic binding | `data-duva-on="trigger:action(arg)"`. |
| Where the behaviour runs | A platform script, `/a/assets/attributes.js`, inside the artifact's sandbox. |
| Where trust lives | In the shell: a first-party frame page that hosts the artifact in a sandboxed iframe. |
| Bridge | `postMessage`, one versioned envelope, checked by source window, origin, nonce and shape. |
| Viewer state | Only shell chrome writes it. The artifact frame reads preferences and reports state. |
| Preference store | Table `viewer_preferences`, `GET` and `PUT /api/viewer/preferences`. `localStorage` on the shell's origin for a viewer who is not signed in. |
| Callbacks | Declared when the artifact is published, stored with it, called by name. The shell makes the network call, never the frame. |
| Artifact CSP | Unchanged: no network, inline script and style, `data:` and `blob:` media. |

## How it fits together

```mermaid
flowchart LR
  subgraph Browser
    subgraph Shell["Frame page (first-party origin, nonce CSP)"]
      Bar["Document bar"]
      Media["Media bar: Pause and Disable autoplay"]
      Host["Bridge host"]
    end
    subgraph Frame["Artifact (sandboxed iframe, opaque origin, no network)"]
      Markup["Authored markup with data-duva-* attributes"]
      Runtime["attributes.js (platform runtime)"]
    end
  end
  Server["Worker"]
  DB[("viewer_preferences")]
  Markup --> Runtime
  Runtime <-- "postMessage (artifact-bridge v1)" --> Host
  Host --> Media
  Host -- "same-origin fetch with session cookie" --> Server
  Server --> DB
  Server -. "serves /a/assets/attributes.js" .-> Runtime
```

The artifact never talks to the server. It talks to the shell, and the shell decides what to do.

## Attribute vocabulary

### Namespacing

Attributes are `data-<slug>-<name>`. The slug comes from `editionSlug()`, the same source as `contentAttribute()`. The runtime accepts the core slug `pidgin` on every edition and the edition's own slug as well. A page written with `data-pidgin-autoplay` therefore runs anywhere, and a page written with `data-duva-autoplay` runs on Duva. The examples below use the Duva spelling.

Core code never spells an edition's name. It builds the prefix list from `editionSlug()`.

### Playables and `autoplay`

A **playable** is anything the platform can start and pause. Phase one has one adapter, for `HTMLMediaElement` (`<audio>` and `<video>`). Later adapters (speech synthesis, an animation, a slide sequence) add element kinds without changing the attribute.

`data-duva-autoplay` marks a playable that may start without a gesture on that element. Its value says when:

| Value | The playable starts when | It pauses when |
| --- | --- | --- |
| `rendered` (or empty) | the page has rendered and the shell has sent the preferences | the viewer pauses it |
| `visible` | at least half of the element is inside the frame's viewport | it leaves the viewport |
| `scroll` | its section becomes the reader's current section | another section becomes current |

The same word covers a video, an audio clip and a narration scroller. That is the abstraction: the author states intent, and the adapter and the trigger do the rest.

```html
<video data-duva-autoplay muted playsinline controls src="data:video/mp4;base64,..."></video>

<audio data-duva-autoplay="visible" controls src="data:audio/mpeg;base64,..."></audio>

<h2 id="deploy">Deploy</h2>
<audio data-duva-autoplay="scroll" src="data:audio/mpeg;base64,..."></audio>
<p>...</p>
```

Rules that hold for every value:

- Only one governed playable sounds at a time. When the viewer starts one, the others pause. When the platform starts one, it pauses only what the platform started, and it starts nothing while something the viewer started is playing.
- When triggers compete, the scroller's current section wins over a `visible` playable, which wins over a `rendered` one. A displaced playable stays paused until the viewer plays it or its trigger fires again.
- A media element that a binding plays is governed too, with or without `autoplay`.
- A playable the viewer started (native controls, a `clicked` binding, the shell's Play button) is never paused by the autoplay gate.
- When **Disable autoplay** is on, the platform starts nothing by itself. Everything the viewer starts still works.
- Turning the setting on pauses what the platform started. Turning it off evaluates the triggers again.

### The scroller

Playables with `autoplay="scroll"` form a **scroller**: an ordered list of sections, each with one clip.

- The group is the nearest ancestor with `data-duva-scroller`. With none, the group is the document.
- A clip's **anchor** is, in order: the element named by `data-duva-for="#id"`; the nearest ancestor with `data-duva-section`; the nearest heading (`h1` to `h6`) before the clip in document order; the clip's parent.
- The **current section** is the last anchor whose top edge is at or above 45% of the frame's viewport height. Before the first anchor reaches that line there is no current section.
- The runtime works this out from geometry on scroll, once per animation frame. It does not use `IntersectionObserver`, whose `rootMargin` is ignored for an implicit root inside a cross-origin frame.

The shell's Play button starts the current section's clip. With no current section it resumes what the viewer last paused, and failing that the first playable.

A page that marks its clips `data-autoplay="scroll"` and runs its own observer moves to the platform by renaming the attribute and deleting the script.

### Triggers and actions

`data-duva-on` binds a trigger to an action. `autoplay` is shorthand for the common bindings.

```
data-duva-on = binding *( ";" binding )
binding      = trigger ":" action [ "(" argument ")" ]
```

| Trigger | Fires when |
| --- | --- |
| `rendered` | the runtime has started and the preferences are known |
| `visible` | at least half of the element enters the viewport |
| `hidden` | the element leaves the viewport |
| `clicked` | a trusted click or key activation on the element |
| `scrolled-past` | the element's bottom edge passes above the viewport |
| `ended` | the element (a playable) finishes |

| Action | Does |
| --- | --- |
| `play(selector)`, `pause(selector)`, `toggle(selector)` | Controls a playable. No argument means the element itself. |
| `call(name)` | A code callback. |
| `ask(name)` | A model callback. |
| `notify(name)` | An agent callback. |

```html
<button data-duva-on="clicked:play(#clip-3)">Listen</button>
<button data-duva-on="clicked:ask(explain)" data-duva-target="#answer">Explain this step</button>
<p id="answer" data-duva-output></p>
```

Limits that the grammar enforces:

- An argument is a CSS selector inside the artifact or a declared callback name. It is never a URL.
- `play` from `clicked` counts as started by the viewer. `play` from any other trigger counts as autoplay and passes through the gate.
- `ask` and `notify` bind only to `clicked`. The runtime refuses them on any other trigger, and the shell and the server do not rely on that refusal (see [Security](#security)).

Callback input comes from elements with `data-duva-input="name"` inside the nearest ancestor with `data-duva-scope`, or inside the triggering element. The result goes to the element named by `data-duva-target`. The runtime stamps `data-duva-state` (`idle`, `pending`, `done`, `error`) on the trigger and the target, so the page styles the states with CSS.

## The host bridge

### Why a frame page

An artifact opened in a browser is a top-level document today, sandboxed by its response header. Nothing in that document can hold a preference, and nothing in it can be trusted: the author's script shares a realm with any platform script and can patch whatever the platform script uses.

So an artifact that carries platform attributes is served inside a shell:

- `GET /a/:id` in a browser returns the **frame page**: a first-party page under a nonce CSP. It holds the document bar, the media bar and one iframe.
- The iframe loads `GET /a/:id?frame=<nonce>&v=<version>`, the **framed artifact**. Its content is the artifact as it is served today plus the attribute runtime.

An artifact with no platform attributes is served exactly as before. Native apps, which send an app session and not a cookie, also get the artifact as before; there the runtime finds no parent and falls back (see [Graceful degradation](#graceful-degradation)).

Invariants of the framed variant. Each one has a test:

- The response keeps the `sandbox` CSP header. The framed URL can be opened directly, and without the header the author's script would run on the application's origin.
- Neither the header nor the iframe's `sandbox` attribute ever contains `allow-same-origin`.
- `frame-ancestors` names this deployment's origin, on this variant only. Every other artifact response keeps `'none'`.
- `Cache-Control` is `private, no-store`.
- The sandbox adds nothing beyond `allow-scripts allow-downloads`. Artifacts may not navigate the Duva tab.

The iframe is `sandbox="allow-scripts allow-downloads"` with `allow="autoplay; fullscreen"`.

### What changes for a framed page

- **Scrolling.** The iframe fills the window below the document bar and scrolls inside. The artifact's viewport is the frame, so `visible` and `scroll` mean what the author expects.
- **Links.** A clicked link to `http`, `https` or `mailto` is handed to the shell, which opens it in a new tab with `noopener,noreferrer`. Artifacts cannot open windows or move the Duva tab themselves, so the sandbox gets no popup or top-navigation flags. Fragment links scroll inside the frame.
- **Fragments.** The frame page copies its own `#fragment` onto the iframe URL.
- **Authentication.** The iframe's request is same-site and carries the `SameSite=Lax` session cookie. The frame page passes `v`, `token` and `expires` through, so a signed share link opens the same artifact.
- **Printing.** The browser prints the frame page. Reader view remains the way to print.

### Message envelope

Every message, in both directions, is one JSON object:

```json
{ "channel": "artifact-bridge", "v": 1, "nonce": "<frame nonce>", "type": "<type>" }
```

The channel name carries no product name, so the protocol is the same on every edition.

Frame to host:

| `type` | Fields | Meaning |
| --- | --- | --- |
| `hello` | `runtime: 1`, `features: string[]` | The runtime has started. Sent once. |
| `media.state` | `playables: number`, `playing: boolean`, `blocked: boolean`, `section: { index, count } \| null` | What the governed playables are doing. |
| `callback.request` | `id: string`, `kind: "code" \| "model" \| "agent"`, `name: string`, `inputs: { [name]: string }` | The viewer triggered a declared callback. |
| `open-link` | `href: string` | The viewer clicked a link to `http`, `https` or `mailto`. The shell opens it in a new tab, at most 2048 characters. |

Host to frame:

| `type` | Fields | Meaning |
| --- | --- | --- |
| `wait` | none | The host heard `hello` and is still loading the viewer's preferences. `init` follows. |
| `init` | `prefs: object`, `callbacks: object` | The answer to `hello`: preferences marked for frames, and the callbacks this viewer may use. |
| `prefs` | `prefs: object` | A preference changed, here or in another tab. |
| `media.command` | `action: "play" \| "pause"` | The viewer used the shell's control. |
| `callback.result` | `id`, `ok: boolean`, `output?: { text: string }`, `error?: string` | The outcome of a callback. |

### Checks

The host accepts a message only when all of these hold:

- `event.source` is the iframe's `contentWindow`.
- `event.origin` is `"null"`, the serialised opaque origin of the sandbox.
- `channel`, `v` and `nonce` match.
- `type` is one the host knows, and each field has the right type and a bounded size (the whole message under 16 KiB, at most 16 inputs, each a string).

The frame accepts a message only when `event.source` is `window.parent` and `channel`, `v` and `nonce` match.

Two facts limit what those checks prove:

- The host posts to `"*"`, because an opaque origin cannot be named as a target. No host message carries a secret.
- The author's script can read the nonce and send any frame message. A message from the frame is a request from untrusted code, never proof of what the viewer did.

### Versioning

`v` is an integer and changes only for an incompatible envelope. Both sides ignore a `type` they do not know and fields they do not know, so new messages and fields are added without a new version. The runtime script is cached for an hour, so host and runtime can be one release apart; ignoring the unknown is what makes that safe. Today both sides speak version 1 and ignore any other value. `hello.runtime` names the highest version the runtime speaks, so a later host can answer in the highest version both speak.

### Load and first sound

```mermaid
sequenceDiagram
  participant V as Viewer
  participant S as Shell (frame page)
  participant F as Artifact frame
  participant W as Worker
  V->>W: GET /a/:id
  W-->>S: frame page
  S->>W: GET /api/viewer/preferences
  W-->>S: signed_in, preferences
  S->>F: iframe src = /a/:id?frame=nonce
  F->>S: hello
  opt preferences still loading
    S->>F: wait
  end
  S->>F: init (prefs)
  Note over F: autoplay.disabled is false, so the triggers run
  F->>F: play()
  alt browser allows it
    F->>S: media.state playing
  else browser needs a gesture
    F->>S: media.state blocked
    S->>V: Play button and a hint
    V->>S: clicks Play
    S->>F: media.command play
    Note over F: still refused in some browsers, so the first trusted click or key inside the frame retries
  end
```

The host sends `init` only when the viewer's stored preferences have arrived, failed or timed out after four seconds, so a viewer who disabled autoplay never hears a first second of it. Until then it answers `wait`, and the runtime extends its own fallback from 1.5 to 5 seconds.

Browsers refuse sound until the viewer has acted, so `blocked` is the normal first state for audio. The runtime keeps the refused playable as pending and retries on the first trusted pointer or key event inside the frame. `allow="autoplay"` lets a browser that delegates activation start sound from the shell's Play button. In Chromium a click in the shell marks the frame as activated too (`navigator.userActivation.hasBeenActive` turns true inside it); that was seen while the browser check was built. Real media and other browsers are not verified yet, so the retry inside the frame stays the path that must always work.

### Changing the preference

```mermaid
sequenceDiagram
  participant V as Viewer
  participant S as Shell (frame page)
  participant F as Artifact frame
  participant W as Worker
  V->>S: ticks Disable autoplay
  S->>W: PUT /api/viewer/preferences
  W-->>S: preferences
  S->>S: localStorage mirror
  S->>F: prefs (autoplay.disabled true)
  F->>F: pause what the platform started
  F->>S: media.state
  Note over S: other tabs get the storage event and post prefs to their own frames
```

## Viewer preferences

### Store

```sql
CREATE TABLE viewer_preferences (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, name)
);
```

One row for each preference a person has changed. A missing row means the default.

A registry in `core/viewer-preferences.ts` lists every preference: its name, its type, its default, and whether artifact frames may read it.

| Name | Type | Default | Sent to frames |
| --- | --- | --- | --- |
| `autoplay.disabled` | boolean | `false` | yes |

A new preference is one registry entry. The API refuses a name that is not in the registry, and the shell sends a frame only the entries marked for frames. Likely next entries: reduced motion, captions, narration speed.

### API

| Request | Who | Answer |
| --- | --- | --- |
| `GET /api/viewer/preferences` | anyone | `{ signed_in, preferences }`. Without a session: `signed_in: false` and the defaults. |
| `PUT /api/viewer/preferences` with `{ "preferences": { "autoplay.disabled": true } }` | a web or app session, from this origin | The merged preferences. |

`PUT` refuses an API key (a preference belongs to a person, not to an agent), refuses a cookie sent from another origin (`allowsCredentialWrite`), limits the body to 2 KiB and the rate to 60 writes a minute for each user.

### Local fallback

A viewer with no session keeps preferences in `localStorage` on the shell's origin, one key for each preference: `<slug>.<name>`, for example `duva.autoplay.disabled`. A signed-in viewer's shell mirrors the server's values to the same keys, so another tab learns of a change through the `storage` event. The server's value wins when the two differ.

Nothing is ever stored inside the artifact frame.

## Callbacks

A callback is a named operation that an artifact declares when it is published. The frame can ask for it by name and nothing else. Phase one answers every request with `not_enabled`.

### Declaration

Callbacks join the artifact's existing `capabilities` object, so they inherit its rule that a capability artifact cannot be public:

```json
{
  "capabilities": {
    "callbacks": {
      "explain": {
        "kind": "model",
        "instruction": "Explain the given step in two sentences for a new engineer.",
        "inputs": { "step": { "max_chars": 2000 } },
        "max_output_tokens": 400
      },
      "sign-off": {
        "kind": "agent",
        "signal": "signed-off",
        "inputs": { "note": { "max_chars": 500 } }
      },
      "copy-command": { "kind": "code", "handler": "clipboard.copy" }
    }
  }
}
```

The server reads the declaration from its own store when a callback runs. It never takes an instruction, a model, a recipient or a handler from the frame.

### Code

Two kinds of handler exist, and they differ in privilege.

- A **frame handler** runs inside the sandbox. The platform registers `play`, `pause` and `toggle`. The page's own script may register more; they gain nothing the page's script did not already have.
- A **host handler** runs in the shell with the viewer's origin. Only the platform registers one, or a package that the deployment's owner installed and that is served from `/a/assets/` under a pinned digest, as the diagram renderer is. A host handler has a fixed name (`clipboard.copy`, `download.text`), validates its own input, and states whether it needs a click in shell chrome.

Context: `{ artifactId, version, name, inputs }`. Result: `{ ok, output? }`. No handler takes a URL to fetch or a script to run.

### Model

The server makes the call for the viewer. The frame supplies the callback name and the input values.

- **Who may call.** A signed-in viewer who can read the artifact. Never an anonymous viewer, never a public artifact.
- **Model.** The fast tier, the one `/rt/complete` uses by default. A declaration cannot name a model.
- **Prompt.** A fixed platform preamble, then the publisher's `instruction`, then the inputs as a quoted data block. The preamble tells the model that the block is data. The call has no tools and receives nothing about the viewer.
- **Limits.** `instruction` up to 2,000 characters, inputs up to 8,000 characters in total, `max_output_tokens` up to 1,024 (default 400). Sixty calls an hour for each viewer, shared with `/rt/complete`, and twenty an hour for each viewer on one artifact.
- **Consent.** Before the first call the shell shows a sheet in its own chrome: the callbacks, the publisher's instruction as quoted text, and the hourly limit. The grant is stored for the viewer, the artifact and a digest of the declarations, so a changed declaration asks again.
- **Metering.** Through `reserveEditionUsage` and `editionAiBudgetLeft`, as `/rt/complete` does. Core knows no price.
- **Logging.** One row for each call: artifact, version, callback, viewer, status, input size, output tokens, tier, duration. No prompt text and no answer text.
- **Result.** `{ text }`. The runtime writes it with `textContent`. It is never parsed as HTML and never scanned for attributes.

```mermaid
sequenceDiagram
  participant V as Viewer
  participant F as Artifact frame
  participant S as Shell (frame page)
  participant W as Worker
  participant M as Model
  V->>F: clicks a button bound to ask(explain)
  F->>S: callback.request (name, inputs)
  S->>S: declared for this artifact?
  opt no grant yet
    S->>V: consent sheet in shell chrome
    V->>S: Allow
  end
  S->>W: POST /api/artifacts/:id/callbacks/explain
  W->>W: session, read access, declaration, grant, limits, budget
  W->>M: preamble, instruction, inputs as data
  M-->>W: text
  W-->>S: text
  S->>F: callback.result
  F->>F: target.textContent = text
```

### Agent

An agent callback tells the session that published the artifact that a viewer did something.

- **Transport.** A new event type, `artifact.callback`, through `emitEvent`, scoped to the artifact's team or owner. `actor_ref` is the viewer, `subject_ref` is the artifact, and the payload holds the callback name, the declared `signal`, the inputs, the version and the publishing session (`artifacts.instance_session_id`). Agents receive it through the event tools they already use.
- **Confirmation.** Every send is confirmed in shell chrome, which shows the signal and the inputs. The send is recorded as the viewer's act.
- **Limits.** Inputs as declared; thirty sends an hour for each viewer on one artifact.
- **Result.** `{ ok }`. An agent's answer arrives later as a new artifact version, a board post or a message, not as a callback result.

Event payloads are data to the receiving agent, never instructions. The event tools already say so.

## Security

Artifact text is untrusted data. So is everything the frame sends.

| Threat | Control |
| --- | --- |
| The author's script reads or changes viewer state | The frame has no storage, no cookie and no network. The preference API takes writes only from the shell's origin with a session. |
| The author's script forges a bridge message | The host treats frame messages as requests. Changing a preference, granting consent and confirming a send happen only in shell chrome. |
| A hostile artifact spends the viewer's budget | No model call without a grant given in shell chrome, limits for each viewer and each artifact, the edition's budget check. `ask` from a non-click trigger is refused in the runtime and still counted by the server. |
| A hostile artifact acts as the viewer | An agent callback needs a confirmation in shell chrome for each send. |
| Prompt injection through inputs or page text | The instruction comes from the stored declaration. Inputs are quoted data. The call has no tools and no viewer data, and its answer is rendered as text. |
| Prompt injection into the publishing agent | The event carries a declared signal and bounded strings, marked as data. |
| Exfiltration | `connect-src 'none'` stays. The bridge carries preferences marked for frames and callback results, nothing else. A model answer can only reach the author's script, which has no way out. |
| The framed URL opened directly | It keeps the `sandbox` header. With no parent the runtime falls back. |
| Another site frames the artifact | `frame-ancestors` names this deployment only. |
| Clickjacking the shell's controls | The artifact is confined to its iframe and cannot draw over the shell. The frame page itself has `frame-ancestors 'self'`. |
| A team's access rules | Every server step runs `canReadResource` for the viewer. Callbacks inherit the private-only rule of capabilities. Whether restricted teams may send content to a model at all is the owner's decision (see [Open decisions](#open-decisions)). |

The preference itself is a courtesy, not a control. The author's script can call `play()` after any gesture, as it can today. The setting governs what the platform starts.

## Graceful degradation

| Where the artifact runs | Behaviour |
| --- | --- |
| A file on disk, or any host without the runtime | The attributes are inert. Media with `controls` plays when the viewer presses play. |
| The runtime with no parent (a native app, the framed URL opened directly) | The runtime starts at once with default preferences. Triggers work; the shell's controls and the stored preference are absent, so a native app does not honour **Disable autoplay** until phase two. |
| The runtime with a parent that never answers | The runtime waits 1.5 seconds for `init`, then runs with default preferences. |
| The frame page | Everything in this note. |

Authors should give media native `controls`, and should not combine the native `autoplay` attribute with the platform one. A native `autoplay` fires before any script or preference arrives; a later phase rewrites it at serve time so the gate governs it too.

## Compatibility

**Artifacts published before this change.** None carries a platform attribute, so none is framed, and their responses do not change. The reset, the design-system layer, the diagram renderer, the capability runtime and the document bar stay as they are.

**The capability runtime.** `window.pidgin.complete(prompt)` sends a free prompt from the author's script with a short-lived credential, and that credential sits in the page. A model callback is stricter: a declared instruction, a call made by the shell, a grant from the viewer, and a frame with no network. Both remain. New work should prefer callbacks.

**The embed path.** Message pages that embed an artifact use a separate origin, a signed token and one message, `pidgin:artifact-size`. That path is unchanged and gets no runtime in phase one. Its listener already checks the source window and a nonce; the bridge host uses the same checks and adds the shape checks.

**Prior art.** Claude's artifacts also declare capabilities when a page is published, let a page ask the model through a host object, and ask the viewer before first use. This design shares those three ideas. It differs in what the author writes (attributes, not an API), in what the page may say to the model (a named, declared instruction, not a free prompt), in a preference that spans artifacts, and in a callback to the publishing agent.

## Phased plan

| Phase | Scope |
| --- | --- |
| One (built) | `autoplay` for audio, video and the scroller. `data-<slug>-on` with `play`, `pause` and `toggle`. The frame page, the bridge, the media bar. `viewer_preferences` and its API with the local fallback. Callback requests answered `not_enabled`. |
| Two | Native `autoplay` rewritten at serve time. A fallback control inside the frame when there is no parent. A bridge host in the native apps. The embed path. A signed frame token if a browser withholds the cookie from the framed request. A preferences page in the shell. |
| Three | Code callbacks: host handlers and pinned packages. |
| Four | Model callbacks: declarations at publish, consent, limits, the log. Needs the owner's decisions below. |
| Five | Agent callbacks: the event type, confirmation, the event tools. |

A hosted edition gets each phase when it pins a core version that contains it. Until then its artifacts are served as before, and the attributes are inert.

## Owner decisions

Decided by the owner on 4 December 2026:

- **A public artifact never calls a model.** The `ask` callback refuses for every public artifact. This is a fixed rule: no team or admin setting can turn it on.
- **Restricted team content reaches a model only for an editor.** A callback may send content from a restricted team to a model only when the requesting user has edit permission on that content. Read-only viewers, anonymous viewers and an artifact acting for them cannot. The model router checks this before it picks any model.
- **An agent callback names the viewer.** The event sent to the publishing agent says who the viewer is, not only that a viewer acted.
- **Disable autoplay starts unticked on audio-scroll documents.** A new viewer of a document with section narration hears each section as it scrolls into view, once the browser allows sound, until they tick **Disable autoplay**.
- **Artifacts may not navigate the Duva tab.** Links open in a new tab (owner, 2026-12-04).

## Open decisions

These change who pays or who sees data, so the owner decides them:

- Who pays for a model callback: the artifact's owner, the viewer, or the deployment. `/rt/complete` charges through `reserveEditionUsage` today; this design reuses that call and does not choose the payer.
- Whether a team can turn callbacks off.
- Whether **Disable autoplay** also starts unticked for video and audio outside a scroller. The design says yes.

## Files

| File | Holds |
| --- | --- |
| `server/src/core/artifacts/attributes.ts` | Prefixes, detection, the bridge constants, the script tag. |
| `server/src/core/artifacts/attributes-runtime.ts` | The runtime served at `/a/assets/attributes.js`. |
| `server/src/core/artifacts/frame.ts` | The frame page, its CSP and the bridge host. |
| `server/src/core/viewer-preferences.ts` | The registry and the store. |
| `server/src/core/routes/viewer-preferences.ts` | The API. |
| `server/src/core/migrations/core_20261203_viewer_preferences.sql` | The table. |
| `server/src/__tests__/artifact-attributes.test.ts`, `viewer-preferences.test.ts` | Conformance tests. |
| `scripts/tests/artifact-attributes-browser.test.cjs` | The bridge, the gate and the scroller in a real browser. |
