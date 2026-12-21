#!/bin/sh
# Rebuilds the musculoskeletal body from the bones up, in the one order that works. build-human-body.py rewrites
# body-male.json from scratch, so every later step must follow it; run this, never the body builder alone.
#   sh scripts/build-human-all.sh
set -e
cd "$(dirname "$0")/.."
python3 scripts/build-human-body.py | grep -E "muscle lines|rror" || true
python3 scripts/build-human-volumes.py | tail -2
python3 scripts/build-human-bone-occupancy.py | tail -1
python3 scripts/build-human-rest-routes.py | head -2
node scripts/build-human-pose-library.mjs | tail -1
node scripts/build-human-routes.mjs
node scripts/build-human-muscle-reach.mjs | tail -1
node -e "const b=JSON.parse(require('fs').readFileSync('assets/crew/human-body/body-male.json'));const n=b.muscles.filter(m=>!m.ligament&&!m.route).length;if(n){console.error(n+' muscle lines have no solved route');process.exit(1)}console.log('every muscle line has a solved route')"
