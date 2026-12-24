# Personal CRM — Mac Read-Only Sync Setup (0 MB Built-In macOS Tools, OC-1 Locked)

## Zero-Install Architecture
Uses **only built-in macOS 14+ tools (0 MB extra install — no Xcode Command Line Tools or Python required)**:
- `/bin/zsh` (`crm_mac_sync.sh`) — safe temp-dir SQLite copy, CLI, LaunchAgent entrypoint
- `/usr/bin/sqlite3` (`-readonly -json`, `PRAGMA query_only = ON`) — read-only timestamp & metadata queries
- `/usr/bin/osascript -l JavaScript` (JXA, `crm_jxa.js` + `crm_core.js`) — E.164 normalization, DST-accurate `America/Denver` conversion, deduplication, shortlist scoring
- `/usr/bin/curl` (`-K` private `0600` config file inside `0700` temp dir) — HTTPS POST to Apps Script `/exec` (sync key never appears in process args)

## Privacy & Safety (Q-03 / Q-06)
- Reads **timestamps and metadata only** from `~/Library/Messages/chat.db`, `~/Library/Application Support/CallHistoryDB/CallHistory.storedata`, and (during shortlist mode only) `AddressBook-v22.abcddb`.
- **Zero message bodies, attachments, subjects, call names/locations, or Apple Contacts notes** are ever read or transmitted.
- Copies each SQLite file (+ `-wal`/`-shm`) to a private `0700` temp directory, opens with `-readonly` and `PRAGMA query_only = ON`, and deletes the temp directory on `EXIT`/`INT`/`TERM`.

## Install Steps (only after Camron approves)
1. Create `~/PersonalCRM/` (`chmod 700 ~/PersonalCRM`) and copy `crm_mac_sync.sh`, `crm_jxa.js`, `crm_core.js`, and `Sync Personal CRM.command` there (`chmod +x ~/PersonalCRM/crm_mac_sync.sh ~/PersonalCRM/"Sync Personal CRM.command"`).
2. Create `~/PersonalCRM/config.json` from `config.example.json` with the Apps Script `/exec` URL and the plaintext sync key from `/home/box/private/personal-crm-sync-key.txt`, then `chmod 600 ~/PersonalCRM/config.json`.
3. Grant **Full Disk Access** once in **System Settings → Privacy & Security → Full Disk Access**:
   - Add **Terminal** (for manual runs / `Sync Personal CRM.command`) and **`/bin/zsh`** (for scheduled LaunchAgent runs; press `Cmd+Shift+G` in the file picker to select `/bin/zsh`).
4. Test dry runs first:
   - `/bin/zsh ~/PersonalCRM/crm_mac_sync.sh shortlist --dry-run`
   - After Camron approves: `/bin/zsh ~/PersonalCRM/crm_mac_sync.sh shortlist --push`
   - After Camron reviews & commits `Shortlist_Review`: `/bin/zsh ~/PersonalCRM/crm_mac_sync.sh sync --dry-run`
5. Install the twice-weekly LaunchAgent (Sun & Wed 09:00 MT, runs on wake):
   - Replace `__HOME__` in `com.camron.personalcrm.sync.plist` with `$HOME`, copy to `~/Library/LaunchAgents/`, and run `launchctl load ~/Library/LaunchAgents/com.camron.personalcrm.sync.plist`.
6. Anytime catch-up: double-click `~/PersonalCRM/Sync Personal CRM.command`.
7. Verify FaceTime `ZCALLTYPE` mapping (8 = video, 16 = audio) against a known Recents call during the first dry run and note any macOS difference here.
