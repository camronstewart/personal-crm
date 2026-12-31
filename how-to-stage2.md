# Personal CRM — Stage 2 iPhone PWA Guide

**Live app:** https://camronstewart.github.io/personal-crm/

## 1. Install on your iPhone Home Screen
1. Open **https://camronstewart.github.io/personal-crm/** in **Safari** on your iPhone.
2. Tap the **Share** button (square with up arrow) at the bottom of Safari.
3. Scroll down and tap **Add to Home Screen**.
4. Confirm the name **Personal CRM** and tap **Add**.
5. Launch **Personal CRM** from your Home Screen icon — it opens full-screen like a native app.

## 2. Sign in (one-time per device)
You have two ways to sign in (90-day sliding session per device):

- **Option A — Google Sign-In (recommended):**
  1. Create an OAuth 2.0 **Web application** Client ID in Google Cloud Console with Authorized JavaScript origin `https://camronstewart.github.io`.
  2. Paste that Client ID into Apps Script **Project Settings → Script Properties → `OAUTH_CLIENT_ID`**.
  3. Paste the same Client ID into `config.js` (`OAUTH_CLIENT_ID`) in the `personal-crm` GitHub repo.
  4. Reload the iPhone app and tap **Sign in with Google**.

- **Option B — One-time Pairing Code (works right away):**
  1. Enter a one-time pairing code generated in Apps Script (`PAIR_CODES`), name your device (e.g., `iPhone`), and tap **Sign in**.

## 3. Daily 1-tap workflow
- **Today tab:** Shows birthdays, holidays, and overdue check-ins in priority order.
  - Filter the queue by tag chips such as **BYU football** or **Church**.
  - If a contact has recent conversation context, tap **Last talked about (N)** to expand up to 5 snippets (collapsed by default).
  - An **AI draft** badge appears when the drafting bot wrote the message; **Edited** appears after you save a manual change.
  - Tap any draft message to edit it inline before sending. **Reset to template** restores the warm template for AI or edited drafts.
  - Tap **Open in iMessage** to launch the native 1:1 thread with your draft pre-filled (nothing is auto-sent). When you switch back, tap **✓ Mark sent** (or let the next Mac sync auto-close it).
  - For Gmail contacts, tap **Open Gmail draft** to create/update a draft in Gmail Drafts (never sent automatically).
  - Tap **📞 Logged call** or **🤝 Saw in person** for 1-tap touch logging.
  - Tap **Snooze 1w** / **1m** or **⋯** (Copy draft, Edit contact, Dismiss, Mute). You have **10 seconds to Undo** queue actions.
- **Contacts tab:** Search, filter by tier (`Inner`, `Close`, `Pro`, `Occ`) or by tag, toggle **Show muted**, add new contacts, edit details/holiday overrides, view **Last talked about** snippets when available, and view each person's last 5 touches.
  - Open a contact to edit **Things to remember**: spouse name, kids, how you know each other, and what you talk about. Tap tag chips or add a new tag inline.
  - Use **Add note** for a dated entry such as `12/31: Their son just left on a mission`. Long notes stay collapsed until you tap **Show more**.
  - **Suggested facts** from a bot stay separate until you tap **Accept** (moves the fact into notes) or **Dismiss**.
  - Tap **Import contacts** to paste several people at once — one name per line. Optional phone, email, or a short note on the same line are picked up. You can also paste vCard text or choose a `.vcf` file shared from iPhone Contacts. Review and edit the preview, then save them in one tap. Likely duplicates of people already in the CRM are flagged.
- **Log tab:** Quickly log a phone call or in-person catch-up with an optional 1-line note.
- **Settings tab:** Adjust tier cadences, birthday heads-up days, Calendar matching, trigger Gmail/Calendar sync or queue rebuild, and manage/revoke signed-in devices.
