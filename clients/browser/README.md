# Browser extension

One extension for Chrome and Safari. It connects to a workspace's MCP address and uses the same tools as an agent:

- **Save** the page text, a selection or a link, with a note, for yourself or for a project. The right-click menu saves for you alone.
- **Inbox** shows recent messages and marks the questions that wait for your answer.
- **Search** finds documents.

It has English, Russian, Swedish and Spanish labels.

## Build and try it

```sh
cd clients/browser
npm ci
npm test
npm run build
```

- **Chrome:** open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick `dist/extension`.
- **Safari on a Mac with Xcode 26:** run `./package-safari.sh`, open the project in `dist/safari` and run it. In Safari, turn on **Settings > Developer > Allow unsigned extensions**, then turn the extension on under **Settings > Extensions**.
- **Safari without Xcode:** upload `dist/extension.zip` to the [Safari Web Extension Packager](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect) in App Store Connect and test with TestFlight.

`dist/extension.zip` is also the file for the Chrome Web Store.

## How it works

| File | Job |
| --- | --- |
| `src/background.js` | Keeps the connection, makes every server call, runs the right-click menus |
| `src/oauth.js` | Discovery, client registration, PKCE sign-in and token refresh |
| `src/mcp.js` | One MCP tool call |
| `src/capture.js` | Turns the page or selection into Markdown, in the page |
| `src/save.js` | The tool call for each kind of save |
| `src/popup.*` | The popup |
| `brand/` | Name, addresses, colors and icons. Everything else is the same for each product built from this source |

Safari has no `identity` API, so sign-in uses an ordinary tab in both browsers. The server sends the tab back to its own `/mcp` address, and the background script reads the code there. PKCE makes the code useless to anyone else.

The server must accept `chrome-extension://` and `safari-web-extension://` origins on `/mcp`; see `originRefusal` in `server/src/core/mcp-protocol.ts`.

## Permissions

| Permission | Reason |
| --- | --- |
| `activeTab`, `scripting` | Read the current page, only when you open the popup or use the menu |
| `contextMenus` | The right-click items |
| `storage` | Keep the connection in this browser |
| Host access | Talk to your workspace. Any other address is asked for when you type it |

Page text goes only to the workspace you connected, and only when you save. There is no analytics.
