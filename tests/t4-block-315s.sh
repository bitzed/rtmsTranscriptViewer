#!/usr/bin/env bash
# T4: 315s block — past the 5-minute boundary.
# Expectation: session considered lost; reconnect (if it happens) is treated
# as a brand-new connection, with no cached transcript replay.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$DIR/lib/block-target.sh"
run_block_test "T4" 315
