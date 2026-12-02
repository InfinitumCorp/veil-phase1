# Chrome parity in VEIL Browser

VEIL Browser is Tor Browser (Firefox ESR), so most Chrome staples already exist in the base.
This table says where each one stands, and what VEIL deliberately does not copy because it would
weaken anonymity. "Patch" is the VEIL patch that adds or changes it.

| Chrome staple | VEIL | Notes |
| --- | --- | --- |
| Tabs, tab groups, pinned tabs, reopen closed tab (Ctrl+Shift+T), drag out a tab | Base | Firefox ESR. |
| Omnibox: one box for addresses and search | Base + patch 0010 | Search goes to Google only; no engine picker (VeilSearch). |
| `chrome://settings`, `/history`, `/downloads`, `/bookmarks`, `/extensions`, `/flags`, `/version`, `/inspect` ... | Patch 0011 | Typed Chrome names open the VEIL page that does the same job. Allowlist only; the browser's own `chrome://` resources are untouched. |
| Bookmarks, bookmarks bar (Ctrl+Shift+B), bookmark manager (Ctrl+Shift+O) | Base | Same keys as Chrome. |
| History (Ctrl+H), clear data (Ctrl+Shift+Del) | Base | Same keys. Tor Browser also clears on New Identity. |
| Downloads (Ctrl+J) | Base | Same key. |
| Find (Ctrl+F), find next (Ctrl+G) | Base | Same keys. |
| Zoom (Ctrl +, Ctrl -, Ctrl 0) | Base | Same keys. Letterboxing rounds window size (Tor). |
| Print (Ctrl+P), save as PDF | Base | |
| DevTools (F12, Ctrl+Shift+I), view source (Ctrl+U) | Base | Firefox DevTools. |
| Settings page | Base | `about:preferences`, trimmed by Tor Browser. |
| Extensions surface | Base | `about:addons`. Only extensions from VEIL's own list; the Chrome Web Store is not used (patch 0011 says so if typed). |
| Profiles (profile picker, many profiles) | **Not copied** | One profile. Many profiles would let sites link identities; New Identity gives a clean one. |
| Password manager and autofill of saved logins | **Not copied** | A stored login links visits that New Identity keeps apart. `chrome://password-manager` explains this. Sign-in to Infinitum apps uses Cumulus://ID. |
| Chrome Sync, Google account in the browser | **Not copied** | Nothing about browsing is synced. `chrome://sync-internals` explains this. |
| Translate, Lens, Chrome AI features | **Not copied** | They send page text or images to Google outside the search box. |
| Safe Browsing | **Not copied** | It sends hashes of visited addresses to Google. |

Reading the table: "Base" means nothing was needed; the feature is what Chrome users expect and the
keys match. Nothing marked "Not copied" is a gap to fill: each one would break the guarantee that
VEIL always runs over Tor and leaves nothing that links sessions.
