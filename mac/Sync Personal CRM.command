#!/bin/zsh
# Double-click manual trigger for Personal CRM catch-up sync (OC-1 locked)
# Uses 0 MB built-in macOS tools only (zsh, sqlite3, osascript JXA, curl)
set -euo pipefail
echo "=== Personal CRM Catch-Up Sync (Read-Only Timestamps) ==="
/bin/zsh "$HOME/PersonalCRM/crm_mac_sync.sh" sync
echo ""
echo "Done! You can close this window."
read -r "?Press Enter to close..."
