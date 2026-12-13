#!/bin/bash
# Double-click to rebuild Annotate from this folder and reinstall it.
cd "$( dirname "${BASH_SOURCE[0]}" )" || exit 1
osascript -e 'tell application "Annotate" to quit' >/dev/null 2>&1
sleep 1
./install_to_applications.sh && open "/Applications/Annotate.app"
echo
echo "Done. You can close this window."
