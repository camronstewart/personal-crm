#!/bin/zsh
# Personal CRM — Mac Read-Only Timestamp Sync & Apple Contacts Shortlist Extractor
# 0 MB built-in macOS tools only: /bin/zsh, /usr/bin/sqlite3, /usr/bin/osascript (JXA), /usr/bin/curl
#
# Privacy guarantee (Q-03):
# - Reads timestamps, handles, call metadata, Apple Contacts basic fields, and (v2 bounded)
#   at most the 5 newest 1:1 iMessage snippets (<=240 chars) per active curated contact.
# - NEVER reads group chat bodies, attachments, call names/locations, or contact notes.
# - Copies SQLite DBs (+ -wal/-shm) into a private 0700 temp dir, opens with -readonly and
#   PRAGMA query_only = ON, and deletes the temp dir on EXIT/INT/TERM.

set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
SQLITE3_BIN="${CRM_SQLITE3_BIN:-/usr/bin/sqlite3}"
OSASCRIPT_BIN="${CRM_OSASCRIPT_BIN:-/usr/bin/osascript}"
CURL_BIN="${CRM_CURL_BIN:-/usr/bin/curl}"
TMP_ROOT="${CRM_TMP_ROOT:-/tmp}"

# ---------------------------------------------------------------------------
# Strict read-only SQL constants (verified by Q-03 unit test)
# ---------------------------------------------------------------------------
SQL_MESSAGES_1TO1='SELECT h.id, m.date, m.is_from_me, m.service, m.associated_message_type
FROM message m
JOIN handle h ON h.ROWID = m.handle_id
JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
JOIN chat c ON c.ROWID = cmj.chat_id
WHERE c.style = 45
  AND (SELECT COUNT(*) FROM chat_handle_join chj WHERE chj.chat_id = c.ROWID) = 1
  AND COALESCE(m.item_type, 0) = 0
  AND (COALESCE(m.associated_message_type, 0) < 3000 OR COALESCE(m.associated_message_type, 0) >= 4000)
  AND m.date > 0;'

SQL_MESSAGES_CONTEXT_1TO1='SELECT m.ROWID AS rowid, m.guid AS guid, h.id AS handle_id, m.is_from_me AS is_from_me, m.date AS date, m.text AS text,
       CASE WHEN (m.text IS NULL OR length(trim(m.text)) = 0) THEN hex(m.attributedBody) ELSE NULL END AS attr_hex
FROM message m
JOIN handle h ON h.ROWID = m.handle_id
JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
JOIN chat c ON c.ROWID = cmj.chat_id
WHERE c.style = 45
  AND (SELECT COUNT(*) FROM chat_handle_join chj WHERE chj.chat_id = c.ROWID) = 1
  AND COALESCE(m.item_type, 0) = 0
  AND (COALESCE(m.associated_message_type, 0) < 2000 OR COALESCE(m.associated_message_type, 0) >= 4000)
  AND m.date > 0
  AND ((m.text IS NOT NULL AND length(trim(m.text)) > 0) OR m.attributedBody IS NOT NULL)
ORDER BY m.date DESC
LIMIT 5000;'

SQL_AB_RECORDS='SELECT Z_PK, ZFIRSTNAME, ZLASTNAME, ZORGANIZATION, ZBIRTHDAY, ZUNIQUEID, ZLINKID AS ZPERSONLINK
FROM ZABCDRECORD
WHERE Z_ENT = 22;'

SQL_AB_PHONES='SELECT ZOWNER, ZFULLNUMBER
FROM ZABCDPHONENUMBER
WHERE ZFULLNUMBER IS NOT NULL;'

SQL_AB_EMAILS='SELECT ZOWNER, ZADDRESSNORMALIZED
FROM ZABCDEMAILADDRESS
WHERE ZADDRESSNORMALIZED IS NOT NULL;'

SQL_AB_RELATED='SELECT ZOWNER, ZLABEL, ZNAME
FROM ZABCDRELATEDNAME
WHERE ZNAME IS NOT NULL;'

SQL_AB_DATES='SELECT ZOWNER, ZLABEL, ZDATE
FROM ZABCDCUSTOMDATE
WHERE ZDATE IS NOT NULL;'

# ---------------------------------------------------------------------------
# CLI argument parsing
# ---------------------------------------------------------------------------
usage() {
  cat >&2 <<'EOF'
Usage:
  crm_mac_sync.sh sync [--dry-run] [--days N] [--config PATH]
  crm_mac_sync.sh shortlist [--dry-run | --push] [--config PATH]
EOF
  exit 1
}

if [ "$#" -lt 1 ]; then
  usage
fi

MODE="$1"
shift

case "$MODE" in
  sync|shortlist) ;;
  *) usage ;;
esac

CONFIG_PATH="$HOME/PersonalCRM/config.json"
DRY_RUN="0"
PUSH_FLAG="0"
DAYS_OVERRIDE=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN="1"
      shift
      ;;
    --push)
      PUSH_FLAG="1"
      shift
      ;;
    --days)
      [ "$#" -ge 2 ] || usage
      DAYS_OVERRIDE="$2"
      shift 2
      ;;
    --config)
      [ "$#" -ge 2 ] || usage
      CONFIG_PATH="$2"
      shift 2
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage
      ;;
  esac
done

# ---------------------------------------------------------------------------
# Stale temp dir cleanup (> 60 min) + private 0700 working temp dir
# ---------------------------------------------------------------------------
find "$TMP_ROOT" -maxdepth 1 -type d -name 'crm_*' -mmin +60 -exec rm -rf {} + 2>/dev/null || true

WORKDIR="$(mktemp -d "${TMP_ROOT%/}/crm_XXXXXX")"
chmod 700 "$WORKDIR"

kill_descendants() {
  parent="$1"
  for child in $(pgrep -P "$parent" 2>/dev/null); do
    kill_descendants "$child"
    kill "$child" 2>/dev/null || true
  done
}

cleanup() {
  # Stop sqlite3/curl/JXA children first so an interrupted child cannot recreate the temp dir.
  kill_descendants "$$"
  rm -rf "$WORKDIR"
}
trap cleanup EXIT
trap 'cleanup; trap - EXIT; exit 130' INT
trap 'cleanup; trap - EXIT; exit 143' TERM

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
# Run an external command in the background and `wait` for it. zsh defers signal traps
# until a foreground command finishes, so this lets INT/TERM traps run immediately and
# clean up the private temp dir.
run_wait() {
  "$@" &
  wait $!
}

run_jxa() {
  if [ -n "${CRM_NODE_BIN:-}" ]; then
    run_wait "$CRM_NODE_BIN" "$SCRIPT_DIR/crm_jxa.js" "$SCRIPT_DIR" "$@"
  else
    run_wait "$OSASCRIPT_BIN" -l JavaScript "$SCRIPT_DIR/crm_jxa.js" "$SCRIPT_DIR" "$@"
  fi
}

LOG_DIR=""
WEB_APP_URL=""
HAS_SYNC_KEY="0"
FDA_FAILED_DBS=""

append_log() {
  msg="$1"
  if [ -n "$LOG_DIR" ]; then
    mkdir -p "$LOG_DIR"
    ts="$(run_jxa now-mt-iso 2>/dev/null || date -u +"%Y-%m-%dT%H:%M:%SZ")"
    printf '[%s] %s\n' "$ts" "$msg" >> "$LOG_DIR/sync.log"
  fi
}

api_post() {
  payload_path="$1"
  curl_cfg_path="$2"
  out_resp_path="$3"
  chmod 600 "$payload_path" "$curl_cfg_path"
  "$CURL_BIN" -K "$curl_cfg_path" -o "$out_resp_path" -w "%{http_code}" > "$curl_cfg_path.code" &
  wait $! || true
  http_code="$(cat "$curl_cfg_path.code" 2>/dev/null || true)"
  rm -f "$curl_cfg_path.code"
  case "$http_code" in
    2??) return 0 ;;
    *)
      echo "ERROR: API POST returned HTTP $http_code" >&2
      return 1
      ;;
  esac
}

report_error_to_api() {
  err_code="$1"
  if [ -n "$WEB_APP_URL" ] && [ "$HAS_SYNC_KEY" = "1" ] && [ "$DRY_RUN" != "1" ]; then
    if run_jxa build-error-report "$CONFIG_PATH" "$HOME" "$err_code" "$WORKDIR/err_payload.json" "$WORKDIR/err_curl.cfg" >/dev/null 2>&1; then
      api_post "$WORKDIR/err_payload.json" "$WORKDIR/err_curl.cfg" "$WORKDIR/err_resp.json" >/dev/null 2>&1 || true
    fi
  fi
}

exit_fda_error() {
  db_list="$1"
  msg="Full Disk Access missing (exit code 2) — unreadable: $db_list"
  echo "ERROR: $msg" >&2
  echo "Grant Full Disk Access in System Settings -> Privacy & Security -> Full Disk Access:" >&2
  echo "  - For manual / Sync Personal CRM.command runs: Terminal (or /bin/zsh)" >&2
  echo "  - For scheduled LaunchAgent runs: /bin/zsh" >&2
  append_log "ERROR: $msg"
  report_error_to_api "FDA_MISSING"
  exit 2
}

is_perm_error_file() {
  err_file="$1"
  grep -qiE 'Operation not permitted|Permission denied|authorization denied|unable to open database' "$err_file" 2>/dev/null
}

DB_COPY_SEQ=0
query_db_readonly() {
  src_db="$1"
  db_label="$2"
  sql_query="$3"
  out_json="$4"

  # Distinguish "really missing" from "hidden by missing Full Disk Access":
  # without FDA, macOS TCC makes stat/ls fail with "Operation not permitted",
  # and `[ -e ]` is then false. Treat a permission error as FDA missing (exit 2).
  stat_err="$(LC_ALL=C ls -ld "$src_db" 2>&1 >/dev/null)" || true
  if [ ! -e "$src_db" ]; then
    if printf '%s' "$stat_err" | grep -qiE 'Operation not permitted|Permission denied|authorization denied'; then
      FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }$db_label ($src_db)"
      return 2
    fi
    printf '[]\n' > "$out_json"
    return 0
  fi

  if [ ! -r "$src_db" ]; then
    FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }$db_label ($src_db)"
    return 2
  fi

  DB_COPY_SEQ=$((DB_COPY_SEQ + 1))
  copy_dir="$WORKDIR/db_${DB_COPY_SEQ}"
  mkdir -p "$copy_dir"
  chmod 700 "$copy_dir"

  base_name="$(basename "$src_db")"
  dst_db="$copy_dir/$base_name"
  cp_err="$copy_dir/cp.err"

  if ! cp -p "$src_db" "$dst_db" 2>"$cp_err"; then
    if is_perm_error_file "$cp_err"; then
      FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }$db_label ($src_db)"
      rm -rf "$copy_dir"
      return 2
    fi
    cat "$cp_err" >&2
    rm -rf "$copy_dir"
    return 1
  fi

  for suffix in -wal -shm; do
    sidecar="${src_db}${suffix}"
    if [ -e "$sidecar" ]; then
      if ! cp -p "$sidecar" "${dst_db}${suffix}" 2>"$cp_err"; then
        if is_perm_error_file "$cp_err"; then
          FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }$db_label ($sidecar)"
          rm -rf "$copy_dir"
          return 2
        fi
      fi
    fi
  done

  sql_err="$copy_dir/sql.err"
  "$SQLITE3_BIN" -readonly -json "$dst_db" "PRAGMA query_only = ON; $sql_query" > "$out_json" 2>"$sql_err" &
  if ! wait $!; then
    if is_perm_error_file "$sql_err"; then
      FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }$db_label ($src_db)"
      rm -rf "$copy_dir"
      return 2
    fi
    cat "$sql_err" >&2
    rm -rf "$copy_dir"
    return 1
  fi

  rm -rf "$copy_dir"
  return 0
}

# ---------------------------------------------------------------------------
# Load config
# ---------------------------------------------------------------------------
if [ ! -f "$CONFIG_PATH" ]; then
  echo "ERROR: Config not found at $CONFIG_PATH" >&2
  exit 1
fi

run_jxa read-config "$CONFIG_PATH" "$HOME" "$WORKDIR/cfg_paths.txt" >/dev/null
{
  IFS= read -r WEB_APP_URL || true
  IFS= read -r CHAT_DB || true
  IFS= read -r CALL_DB || true
  IFS= read -r AB_ROOT || true
  IFS= read -r LOG_DIR || true
  IFS= read -r HAS_SYNC_KEY || true
} < "$WORKDIR/cfg_paths.txt"

# ---------------------------------------------------------------------------
# Mode: sync
# ---------------------------------------------------------------------------
if [ "$MODE" = "sync" ]; then
  run_jxa build-lookup-req "$CONFIG_PATH" "$HOME" "$WORKDIR/lookup_req.json" "$WORKDIR/lookup_curl.cfg" >/dev/null
  if ! api_post "$WORKDIR/lookup_req.json" "$WORKDIR/lookup_curl.cfg" "$WORKDIR/lookup_resp.json"; then
    append_log "ERROR: sync.lookup HTTP failure"
    exit 1
  fi

  if ! run_jxa compute-since "$WORKDIR/lookup_resp.json" "$DAYS_OVERRIDE" "$WORKDIR/since.txt" >/dev/null; then
    append_log "ERROR: sync.lookup failed"
    exit 1
  fi
  {
    IFS= read -r SINCE_ISO || true
    IFS= read -r SINCE_APPLE_S || true
    IFS= read -r NOW_ISO || true
    IFS= read -r CONTACT_COUNT || true
  } < "$WORKDIR/since.txt"

  SQL_CALLS="SELECT hex(ZADDRESS) AS ZADDRESS_HEX, ZDATE, ZDURATION, ZORIGINATED, ZANSWERED, ZCALLTYPE, ZSERVICE_PROVIDER
FROM ZCALLRECORD
WHERE ZDATE > ${SINCE_APPLE_S};"

  rc_msg=0
  query_db_readonly "$CHAT_DB" "Messages chat.db" "$SQL_MESSAGES_1TO1" "$WORKDIR/msgs.json" || rc_msg=$?
  rc_ctx=0
  query_db_readonly "$CHAT_DB" "Messages chat.db (context)" "$SQL_MESSAGES_CONTEXT_1TO1" "$WORKDIR/msgs_ctx.json" || rc_ctx=$?
  rc_call=0
  query_db_readonly "$CALL_DB" "CallHistory.storedata" "$SQL_CALLS" "$WORKDIR/calls.json" || rc_call=$?

  if [ "$rc_msg" -eq 2 ] || [ "$rc_ctx" -eq 2 ] || [ "$rc_call" -eq 2 ]; then
    exit_fda_error "$FDA_FAILED_DBS"
  fi
  if [ "$rc_msg" -ne 0 ] || [ "$rc_ctx" -ne 0 ] || [ "$rc_call" -ne 0 ]; then
    append_log "ERROR: SQLite query failed (msg=$rc_msg ctx=$rc_ctx call=$rc_call)"
    report_error_to_api "SQLITE_ERROR"
    exit 1
  fi

  summary="$(run_jxa process-sync "$CONFIG_PATH" "$HOME" "$WORKDIR/lookup_resp.json" "$WORKDIR/msgs.json" "$WORKDIR/calls.json" "$SINCE_ISO" "$NOW_ISO" "$DRY_RUN" "$WORKDIR/push_req.json" "$WORKDIR/push_curl.cfg")"
  echo "$summary"
  append_log "$summary"

  ctx_summary="$(run_jxa process-context "$CONFIG_PATH" "$HOME" "$WORKDIR/lookup_resp.json" "$WORKDIR/msgs_ctx.json" "$DRY_RUN" "$WORKDIR/ctx_req.json" "$WORKDIR/ctx_curl.cfg")"
  echo "$ctx_summary"
  append_log "$ctx_summary"

  if [ "$DRY_RUN" = "1" ]; then
    exit 0
  fi

  if ! api_post "$WORKDIR/push_req.json" "$WORKDIR/push_curl.cfg" "$WORKDIR/push_resp.json"; then
    append_log "ERROR: sync.push_touches HTTP failure"
    exit 1
  fi

  check_out="$(run_jxa check-api-ok "$WORKDIR/push_resp.json")"
  ok_flag="$(printf '%s' "$check_out" | cut -f1)"
  resp_body="$(printf '%s' "$check_out" | cut -f2-)"
  echo "push_touches: $resp_body"
  append_log "push_result=$ok_flag"

  ctx_ok="1"
  if api_post "$WORKDIR/ctx_req.json" "$WORKDIR/ctx_curl.cfg" "$WORKDIR/ctx_resp.json"; then
    ctx_check="$(run_jxa check-api-ok "$WORKDIR/ctx_resp.json")"
    ctx_ok="$(printf '%s' "$ctx_check" | cut -f1)"
    ctx_resp_body="$(printf '%s' "$ctx_check" | cut -f2-)"
    echo "push_context: $ctx_resp_body"
    append_log "push_context_result=$ctx_ok"
  else
    ctx_ok="0"
    append_log "ERROR: sync.push_context HTTP failure"
  fi

  # v3: Opportunistically extract & push curated birthday/anniversary dates from AddressBook (fill-blank-only)
  if [ -d "$AB_ROOT" ] && [ -r "$AB_ROOT" ]; then
    SYNC_AB_LIST="$WORKDIR/sync_ab_dbs.txt"
    SYNC_AB_MANIFEST="$WORKDIR/sync_ab_manifest.tsv"
    : > "$SYNC_AB_LIST"
    : > "$SYNC_AB_MANIFEST"
    if [ -e "$AB_ROOT/AddressBook-v22.abcddb" ]; then
      printf '%s\n' "$AB_ROOT/AddressBook-v22.abcddb" >> "$SYNC_AB_LIST"
    fi
    if [ -d "$AB_ROOT/Sources" ]; then
      find "$AB_ROOT/Sources" -maxdepth 3 -name 'AddressBook-v22.abcddb' -print 2>/dev/null >> "$SYNC_AB_LIST" || true
    fi
    sab_idx=0
    while IFS= read -r sab_path; do
      [ -n "$sab_path" ] || continue
      sab_copy="$WORKDIR/sync_ab_${sab_idx}.abcddb"
      if safe_copy_db "$sab_path" "$sab_copy" 2>/dev/null; then
        sqlite_json_query "$sab_copy" "$SQL_AB_RECORDS" "$WORKDIR/sab_${sab_idx}_rec.json" 2>/dev/null || printf '[]' > "$WORKDIR/sab_${sab_idx}_rec.json"
        sqlite_json_query "$sab_copy" "$SQL_AB_PHONES" "$WORKDIR/sab_${sab_idx}_ph.json" 2>/dev/null || printf '[]' > "$WORKDIR/sab_${sab_idx}_ph.json"
        sqlite_json_query "$sab_copy" "$SQL_AB_EMAILS" "$WORKDIR/sab_${sab_idx}_em.json" 2>/dev/null || printf '[]' > "$WORKDIR/sab_${sab_idx}_em.json"
        sqlite_json_query "$sab_copy" "$SQL_AB_DATES" "$WORKDIR/sab_${sab_idx}_dt.json" 2>/dev/null || printf '[]' > "$WORKDIR/sab_${sab_idx}_dt.json"
        printf 'ab_%s\t%s\t%s\t%s\t%s\n' "$sab_idx" "$WORKDIR/sab_${sab_idx}_rec.json" "$WORKDIR/sab_${sab_idx}_ph.json" "$WORKDIR/sab_${sab_idx}_em.json" "$WORKDIR/sab_${sab_idx}_dt.json" >> "$SYNC_AB_MANIFEST"
        sab_idx=$((sab_idx + 1))
      fi
    done < "$SYNC_AB_LIST"
    if [ "$sab_idx" -gt 0 ]; then
      dates_summary="$(run_jxa process-dates "$CONFIG_PATH" "$HOME" "$WORKDIR/lookup_resp.json" "$SYNC_AB_MANIFEST" "$DRY_RUN" "$WORKDIR/dates_req.json" "$WORKDIR/dates_curl.cfg")"
      append_log "$dates_summary"
      if [ "$DRY_RUN" = "0" ] && [ -s "$WORKDIR/dates_req.json" ]; then
        if api_post "$WORKDIR/dates_req.json" "$WORKDIR/dates_curl.cfg" "$WORKDIR/dates_resp.json"; then
          d_check="$(run_jxa check-api-ok "$WORKDIR/dates_resp.json")"
          echo "push_dates: $(printf '%s' "$d_check" | cut -f2-)"
          append_log "push_dates_result=$(printf '%s' "$d_check" | cut -f1)"
        fi
      fi
    fi
  fi

  [ "$ok_flag" = "1" ] && [ "$ctx_ok" = "1" ] && exit 0 || exit 1
fi

# ---------------------------------------------------------------------------
# Mode: shortlist
# ---------------------------------------------------------------------------
if [ "$MODE" = "shortlist" ]; then
  if [ "$DRY_RUN" = "1" ]; then
    DO_PUSH="0"
  elif [ "$PUSH_FLAG" = "1" ]; then
    DO_PUSH="1"
  else
    DO_PUSH="0"
  fi

  # Discover AddressBook DBs
  AB_LIST="$WORKDIR/ab_dbs.txt"
  : > "$AB_LIST"
  ab_root_err="$(LC_ALL=C ls -ld "$AB_ROOT" 2>&1 >/dev/null)" || true
  if [ ! -d "$AB_ROOT" ] && printf '%s' "$ab_root_err" | grep -qiE 'Operation not permitted|Permission denied|authorization denied'; then
    FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }AddressBook ($AB_ROOT)"
  elif [ -d "$AB_ROOT" ]; then
    if [ ! -r "$AB_ROOT" ]; then
      FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }AddressBook ($AB_ROOT)"
    else
      if [ -e "$AB_ROOT/AddressBook-v22.abcddb" ]; then
        printf '%s\n' "$AB_ROOT/AddressBook-v22.abcddb" >> "$AB_LIST"
      fi
      if [ -d "$AB_ROOT/Sources" ]; then
        if [ ! -r "$AB_ROOT/Sources" ]; then
          FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }AddressBook Sources ($AB_ROOT/Sources)"
        else
          find "$AB_ROOT/Sources" -maxdepth 2 -type f -name 'AddressBook-v22.abcddb' 2>"$WORKDIR/ab_find.err" | sort >> "$AB_LIST" || true
          if is_perm_error_file "$WORKDIR/ab_find.err"; then
            FDA_FAILED_DBS="${FDA_FAILED_DBS:+$FDA_FAILED_DBS, }AddressBook Sources ($AB_ROOT/Sources)"
          fi
        fi
      fi
    fi
  fi

  AB_MANIFEST="$WORKDIR/ab_manifest.tsv"
  : > "$AB_MANIFEST"
  ab_idx=0
  rc_ab=0
  while IFS= read -r ab_db || [ -n "$ab_db" ]; do
    [ -n "$ab_db" ] || continue
    ab_idx=$((ab_idx + 1))
    ab_name="$(basename "$(dirname "$ab_db")")_$(basename "$ab_db")"
    f_rec="$WORKDIR/ab_${ab_idx}_rec.json"
    f_ph="$WORKDIR/ab_${ab_idx}_ph.json"
    f_em="$WORKDIR/ab_${ab_idx}_em.json"
    f_rel="$WORKDIR/ab_${ab_idx}_rel.json"

    r1=0; query_db_readonly "$ab_db" "AddressBook" "$SQL_AB_RECORDS" "$f_rec" || r1=$?
    if [ "$r1" -eq 2 ]; then rc_ab=2; continue; fi
    if [ "$r1" -ne 0 ]; then rc_ab=$r1; continue; fi

    r2=0; query_db_readonly "$ab_db" "AddressBook" "$SQL_AB_PHONES" "$f_ph" || r2=$?
    r3=0; query_db_readonly "$ab_db" "AddressBook" "$SQL_AB_EMAILS" "$f_em" || r3=$?
    r4=0; query_db_readonly "$ab_db" "AddressBook" "$SQL_AB_RELATED" "$f_rel" || r4=$?
    if [ "$r2" -eq 2 ] || [ "$r3" -eq 2 ] || [ "$r4" -eq 2 ]; then rc_ab=2; continue; fi
    if [ "$r2" -ne 0 ] || [ "$r3" -ne 0 ] || [ "$r4" -ne 0 ]; then rc_ab=1; continue; fi

    printf '%s\t%s\t%s\t%s\t%s\n' "$ab_name" "$f_rec" "$f_ph" "$f_em" "$f_rel" >> "$AB_MANIFEST"
  done < "$AB_LIST"

  run_jxa compute-shortlist-since "$WORKDIR/sl_since.txt" >/dev/null
  IFS= read -r SL_SINCE_APPLE_S < "$WORKDIR/sl_since.txt"

  SQL_CALLS_SL="SELECT hex(ZADDRESS) AS ZADDRESS_HEX, ZDATE, ZDURATION, ZORIGINATED, ZANSWERED, ZCALLTYPE, ZSERVICE_PROVIDER
FROM ZCALLRECORD
WHERE ZDATE > ${SL_SINCE_APPLE_S};"

  rc_msg=0
  query_db_readonly "$CHAT_DB" "Messages chat.db" "$SQL_MESSAGES_1TO1" "$WORKDIR/msgs.json" || rc_msg=$?
  rc_call=0
  query_db_readonly "$CALL_DB" "CallHistory.storedata" "$SQL_CALLS_SL" "$WORKDIR/calls.json" || rc_call=$?

  if [ -n "$FDA_FAILED_DBS" ] || [ "$rc_ab" -eq 2 ] || [ "$rc_msg" -eq 2 ] || [ "$rc_call" -eq 2 ]; then
    exit_fda_error "$FDA_FAILED_DBS"
  fi
  if [ "$rc_ab" -ne 0 ] || [ "$rc_msg" -ne 0 ] || [ "$rc_call" -ne 0 ]; then
    append_log "ERROR: Shortlist SQLite query failed (ab=$rc_ab msg=$rc_msg call=$rc_call)"
    report_error_to_api "SQLITE_ERROR"
    exit 1
  fi

  summary="$(run_jxa process-shortlist "$CONFIG_PATH" "$HOME" "$AB_MANIFEST" "$WORKDIR/msgs.json" "$WORKDIR/calls.json" "$DO_PUSH" "$WORKDIR/sl_req.json" "$WORKDIR/sl_curl.cfg")"
  echo "$summary"
  append_log "$summary"

  if [ "$DO_PUSH" != "1" ]; then
    echo "Dry run complete (pass --push after Camron approves to write Shortlist_Review)."
    exit 0
  fi

  if ! api_post "$WORKDIR/sl_req.json" "$WORKDIR/sl_curl.cfg" "$WORKDIR/sl_resp.json"; then
    append_log "ERROR: shortlist.push HTTP failure"
    exit 1
  fi

  check_out="$(run_jxa check-api-ok "$WORKDIR/sl_resp.json")"
  ok_flag="$(printf '%s' "$check_out" | cut -f1)"
  resp_body="$(printf '%s' "$check_out" | cut -f2-)"
  echo "shortlist.push: $resp_body"
  append_log "shortlist_push_ok=$ok_flag"
  [ "$ok_flag" = "1" ] && exit 0 || exit 1
fi
