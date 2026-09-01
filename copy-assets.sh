#!/usr/bin/env bash
# Copies the NLA brand assets from the main Results Desk app into this site.
# Run from THIS folder, passing the path to the app repo:
#
#   ./copy-assets.sh ~/code/nlaemailblast
#
set -e
APP="${1:?Usage: ./copy-assets.sh /path/to/nlaemailblast}"
SRC="$APP/public/assets"
[ -d "$SRC" ] || { echo "Not found: $SRC"; exit 1; }

mkdir -p assets/playway

# NLA logo + the six game logos (the same files the email uses)
for f in nla.png playway.png pick3.png cash4.png cashpop.png lotto.png super6.png; do
  if [ -f "$SRC/$f" ]; then
    cp "$SRC/$f" assets/ && echo "  copied $f"
  else
    echo "  MISSING $f"
  fi
done

# The 36 Play Way chart symbols
if [ -d "$SRC/playway" ]; then
  cp "$SRC"/playway/*.png assets/playway/ 2>/dev/null || true
  echo "  copied $(ls assets/playway 2>/dev/null | wc -l | tr -d ' ') Play Way symbols"
else
  echo "  MISSING playway/ symbol folder"
fi

echo
echo "Done. Commit and push:"
echo "  git add assets && git commit -m 'Add brand assets' && git push"
