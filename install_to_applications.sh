#!/bin/bash
set -e
DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
SRC="$DIR/Annotate.app"
DEST="/Applications/Annotate.app"

"$DIR/mac/build_app.sh"

# Notes live in WebKit storage keyed by bundle id. Carry over notes written
# under the old Kichu-na Neural id the first time Annotate is installed.
OLD=~/Library/WebKit/com.kichuna.pdfreader.neural
NEW=~/Library/WebKit/local.annotate.reviewer
if [ -d "$OLD/WebsiteData" ] && [ ! -d "$NEW/WebsiteData" ]; then
    mkdir -p "$NEW" && cp -R "$OLD/WebsiteData" "$NEW/"
    echo "Copied saved notes from Kichu-na Neural."
fi

rm -rf "$DEST"
ditto "$SRC" "$DEST"
echo "Installed $DEST"
