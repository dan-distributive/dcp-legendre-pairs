#!/bin/bash
# Regression test against Blackthorn (2026), LP(117): census, classes, and the single pair class.
set -euo pipefail
cd "$(dirname "$0")"
./lp9p parents 13 reps13.txt 2> parents13.log
grep -q "normalized parent pairs: 3360 (Y column 0 (-1,1,1): 2448, (-3,1,3): 912)" parents13.log
grep -q "equivalence classes: 356 ( 152 of size 6 204 of size 12" parents13.log
./lp9p lifts 13 reps13.txt pairs13.txt 2> lifts13.log
grep -q "Legendre pairs found 1$" lifts13.log
test "$(cut -d' ' -f1 pairs13.txt)" = 187
echo "PASS: 3360 normalized parents, 356 classes, one pair, in class 187"
