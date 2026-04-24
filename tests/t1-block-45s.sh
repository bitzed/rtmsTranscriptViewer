#!/usr/bin/env bash
# T1: 45s block — below the 60s cache-recovery boundary.
# Expectation: transcript continuity preserved, no gaps on the receive side.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$DIR/lib/block-target.sh"
run_block_test "T1" 45
