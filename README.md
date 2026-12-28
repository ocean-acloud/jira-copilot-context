# Jira Copilot Context

Lightweight Chrome/Edge **Manifest V3** Side Panel extension built with **React, TypeScript, Radix UI (headless), Tailwind CSS v4, and Vite** that captures full Jira Cloud / JSM ticket context (REST API, paginated comments/changelog, intercepted GraphQL/HTTP responses, and all ticket images) and works seamlessly with **Microsoft 365 Copilot** in a pinned background tab.

## Features

- **Zero-refresh Jira Cloud / JSM capture**
  - Automatically fetches issue details, custom fields, **paginated** comments (public + internal, up to 1,000), **paginated** JSM comments, **paginated** changelog, remote links, current user (`/rest/api/3/myself`), and reporter metadata.
  - Captures relevant live GraphQL/HTTP responses (`MAIN` world interceptor) and **all ticket images** (attachments + `media-cdn.atlassian.com` inline images).
- **Hands-free background Microsoft 365 Copilot**
  - Automatically connects in a **pinned, inactive background tab** (`copilot.cloud.microsoft` / `m365.cloud.microsoft` / `copilot.microsoft.com`).
  - Uses unthrottled service worker polling (`COPILOT_SUBMIT` + synchronous `COPILOT_POLL`) and **real DOM completion-signal detection** (Stop button gone + feedback/Copy Response bar mounted) for instant responses.
  - Always attaches all ticket images on the first turn of each ticket.
  - Reuses **1 single Copilot chat** across all tickets and **My Tickets**, remembering every sent scope in `chrome.storage.session` so switching back skips resending context and images. Auto-rotates only at 12 turns, slow replies (≥90s after 3+ turns), or errors.
- **aCloud Support Email Templates** (prefills Jira's **Reply to customer** ProseMirror tab using structural HTML selectors only — **never clicks Save/Send**)
  - **1st Response** (AI; probing questions/resolution toggle **off by default**)
  - **1st Follow Up** (Instant — no Copilot needed)
  - **2nd Follow Up** (Instant — no Copilot needed)
  - **3rd Follow Up** (AI; no closing signature/regards)
  - **CX Confirmed Closure** (AI)
  - **Wrong Ticket Reopen - Process Email** (Instant — no Copilot needed)
  - Automatically tags the customer (`@mention`) via native Atlaskit mention HTML paste with interactive `@email` picker fallback.
- **Internal Note Generator (`Note` tab)**
  - Drafts a structured engineering note (**Summary**, **Key Findings**, **Actions Taken**, **Next Steps**) using full ticket context + images (or reusing the existing chat on follow-ups), with optional extra engineer notes.
  - Automatically selects Jira's **Add internal note** tab (`#comment-editor-container-tabs-0`) and prefills formatted HTML into `#ak-editor-textarea` (**never clicks Save**).
- **My Tickets**
  - Fetches all tickets assigned to you (`assignee = currentUser() ORDER BY updated DESC`, paginated via `/rest/api/3/search/jql` with legacy fallback) from any `*.atlassian.net` tab.
- **Clean, Locked Side Panel UI**
  - Markdown rendering (`react-markdown` + `remark-gfm`) with **Copy MD** and **Clear** buttons, full remaining viewport height, `Enter` to send / `Shift+Enter` for newline, auto-clear input on reply.
  - Strict input locking across all processing/checking/loading states.
  - **System / Light / Dark theming** (defaults to `system`) via the header theme button or Settings.
  - **🐛 Copy Logs** button in the header (works even while busy) for instant diagnostic snapshots.

## Project Structure

```text
public/
  manifest.json            MV3 manifest
  icons/                   Extension icons (16/32/48/128)
scripts/
  build-extension.mjs      Multi-pass Vite build (Side Panel + SW + IIFE content scripts)
  generate-icons.mjs       Zero-dependency PNG icon generator
src/
  background/
    service-worker.ts      Lock coordinator, session persistence, polling & logger
  content/
    jira-interceptor.ts    MAIN-world fetch/XHR interceptor for Jira Cloud
    jira-bridge.ts         ISOLATED-world paginated Jira fetcher & ProseMirror reply filler
    copilot-bridge.ts      M365 Copilot / Work IQ submit, image upload & sync DOM poller
  shared/
    context-formatter.ts   URL/HAR filters, ADF text, Markdown cleaner, robust JSON parser
    email-templates.ts     6 aCloud Support templates + AI prompt/render helpers
    presets.ts             Ticket & My Tickets prompt builders
    storage.ts             Typed chrome.storage wrappers
    types.ts               Shared TypeScript contracts
  sidepanel/               React + Radix UI + Tailwind v4 Side Panel
```

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

## Load Unpacked in Chrome / Edge

1. Run `npm run build`.
2. Open `chrome://extensions` or `edge://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the `dist/` folder.
4. Sign in to Microsoft 365 Copilot if prompted, then open any Jira Cloud (`*.atlassian.net`) tab and launch the **Jira Copilot Context** Side Panel.
