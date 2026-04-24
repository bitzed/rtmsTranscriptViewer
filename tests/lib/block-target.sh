#!/usr/bin/env bash
# Shared helpers for RTMS reconnection test scripts.
#
# Expected environment (Ubuntu 24.04):
#   - nftables table `inet rtms_test` with set `rtms_block` / `rtms_block6`
#     pre-created by the one-time setup.
#   - sudoers NOPASSWD entries for /usr/sbin/nft and /usr/bin/dig.
#
# Contract with observer.js:
#   - /tmp/rtms-target-host       (read)  "<host>:<port>" of active media WSS
#   - /tmp/rtms-block-events.log  (write) one line per BLOCK_START / BLOCK_END
#
# Source this file, then call:  run_block_test "T1" 45

set -euo pipefail

TARGET_HOST_FILE="${TARGET_HOST_FILE:-/tmp/rtms-target-host}"
BLOCK_EVENTS_FILE="${BLOCK_EVENTS_FILE:-/tmp/rtms-block-events.log}"
NFT_TABLE="${NFT_TABLE:-inet rtms_test}"
NFT_SET4="${NFT_SET4:-rtms_block}"
NFT_SET6="${NFT_SET6:-rtms_block6}"

NFT_BIN="$(command -v nft || echo /usr/sbin/nft)"
DIG_BIN="$(command -v dig || echo /usr/bin/dig)"

iso_now() { date -u +"%Y-%m-%dT%H:%M:%S.%3NZ"; }

log_event() {
  echo "$(iso_now) $*" >> "$BLOCK_EVENTS_FILE"
}

require_target_host() {
  if [[ ! -s "$TARGET_HOST_FILE" ]]; then
    echo "ERROR: $TARGET_HOST_FILE is missing or empty." >&2
    echo "  Start index.js and observer.js first, and let a meeting establish RTMS" >&2
    echo "  so the media WSS host is written here." >&2
    exit 1
  fi
  head -n1 "$TARGET_HOST_FILE" | tr -d '[:space:]'
}

resolve_v4() {
  sudo -n "$DIG_BIN" +short A "$1" | grep -E '^[0-9.]+$' || true
}
resolve_v6() {
  sudo -n "$DIG_BIN" +short AAAA "$1" | grep -E '^[0-9a-fA-F:]+$' || true
}

block_ips() {
  local ips4="$1" ips6="$2"
  if [[ -n "$ips4" ]]; then
    local csv4
    csv4="$(echo "$ips4" | paste -sd, -)"
    echo "  +add v4 -> $csv4"
    sudo -n "$NFT_BIN" add element $NFT_TABLE "$NFT_SET4" "{ $csv4 }"
  fi
  if [[ -n "$ips6" ]]; then
    local csv6
    csv6="$(echo "$ips6" | paste -sd, -)"
    echo "  +add v6 -> $csv6"
    sudo -n "$NFT_BIN" add element $NFT_TABLE "$NFT_SET6" "{ $csv6 }"
  fi
}

unblock_all() {
  echo "  flushing $NFT_SET4 / $NFT_SET6"
  sudo -n "$NFT_BIN" flush set $NFT_TABLE "$NFT_SET4" 2>/dev/null || true
  sudo -n "$NFT_BIN" flush set $NFT_TABLE "$NFT_SET6" 2>/dev/null || true
}

# $1 = label (e.g. "T1"), $2 = seconds to hold the block
run_block_test() {
  local label="$1"
  local secs="$2"

  local host_port host port
  host_port="$(require_target_host)"
  host="${host_port%:*}"
  port="${host_port##*:}"

  echo "=============================================================="
  echo "Scenario : $label"
  echo "Hold     : ${secs}s"
  echo "Target   : $host  (port $port)"
  echo "Events   : $BLOCK_EVENTS_FILE"
  echo "=============================================================="

  echo "[1/4] Resolving target host..."
  local ips4 ips6
  ips4="$(resolve_v4 "$host")"
  ips6="$(resolve_v6 "$host")"
  if [[ -z "$ips4$ips6" ]]; then
    echo "ERROR: dig returned no A/AAAA records for $host" >&2
    exit 1
  fi
  [[ -n "$ips4" ]] && echo "  v4: $(echo "$ips4" | tr '\n' ' ')"
  [[ -n "$ips6" ]] && echo "  v6: $(echo "$ips6" | tr '\n' ' ')"

  echo "[2/4] Starting countdown (Ctrl-C to abort before block engages)..."
  for i in 5 4 3 2 1; do
    printf "  block in %ds...\r" "$i"
    sleep 1
  done
  printf "\n"

  echo "[3/4] Engaging block for ${secs}s"
  local ips_csv
  ips_csv="$(printf '%s\n%s\n' "$ips4" "$ips6" | grep -v '^$' | paste -sd, -)"
  log_event "BLOCK_START $label ${secs}s host=$host_port ips=$ips_csv"
  trap 'echo "[abort] flushing block on exit"; unblock_all; log_event "BLOCK_END $label (aborted)"; exit 130' INT TERM
  block_ips "$ips4" "$ips6"

  local start_ts end_ts now remain
  start_ts=$(date +%s)
  end_ts=$(( start_ts + secs ))
  while : ; do
    now=$(date +%s)
    remain=$(( end_ts - now ))
    (( remain <= 0 )) && break
    printf "  blocked — %ds remaining       \r" "$remain"
    sleep 1
  done
  printf "\n"

  echo "[4/4] Releasing block"
  unblock_all
  log_event "BLOCK_END $label"
  trap - INT TERM
  echo "Done. Keep watching observer.js tail to see reconnect/recovery behavior."
}
