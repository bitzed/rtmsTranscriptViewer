#!/usr/bin/env bash
# T3: 245s block — still inside the under-5-min gray zone but near the upper edge.
# Expectation: documented behavior is unclear; check whether session is still
# resumed once unblocked, or whether Zoom has already torn down state.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$DIR/lib/block-target.sh"
run_block_test "T3" 245
