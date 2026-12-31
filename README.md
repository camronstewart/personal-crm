# Personal CRM

Private, iPhone-first relationship reminder and 1-tap touch-logging PWA backed by a private Google Sheet and standalone Google Apps Script API.

## Architecture
- **Static PWA (GitHub Pages):** Vanilla HTML/CSS/JS (`index.html`, `ui.css`, `api.js`, `import-parse.js`, `app.js`, `config.js`, `sw.js`, `manifest.webmanifest`). No build step, no third-party tracker, and zero personal data in this repository.
- **Private Backend (`apps-script/`):** Standalone Google Apps Script Web App talking to a private Google Sheet. All API calls use `POST` JSON (`Content-Type: text/plain`) with device sessions or scoped sync keys.
- **Local Mac Sync (`mac/`):** Read-only timestamp sync for 1:1 iMessage and Call History metadata (zero message bodies are ever read or transmitted).

## Privacy & Safety
- This repository contains **zero** contact data, sheet IDs, emails, phone numbers, or API tokens.
- `config.js` holds only `WEB_APP_URL` and `OAUTH_CLIENT_ID`.
- No automated sending: iMessage links open the native Messages composer (`sms:`) and Gmail links create a draft in Gmail Drafts only.
- v2 Today cards can show a collapsed **Last talked about** strip from recent conversation snippets, a subtle **AI draft** badge when `draft_source` is `ai_bot`, an **Edited** mark after a manual save, and a **Reset to template** button. Drafts stay draft-and-approve only.
- Per-contact **Things to remember** (spouse, kids, how you know them, free-text notes), **tags**, dated notes, and pending AI-suggested facts live only in the private Sheet. See `docs/notes-and-tags.md` for the bot write format.
