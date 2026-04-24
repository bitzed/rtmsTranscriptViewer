#!/usr/bin/env bash
# T2: 75s block — just past the 60s boundary, inside the under-5-min gray zone.
# Expectation: documented behavior is unclear; observe whether partial cache
# replay occurs, or whether gaps appear in the count-up transcript.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$DIR/lib/block-target.sh"
run_block_test "T2" 75
