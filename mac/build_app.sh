#!/bin/bash
set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
APP_NAME="Annotate"
BUNDLE_ID="local.annotate.reviewer"

# The speech engine stays in tts/ (350 MB, not bundled). Its location and the
# hash of kokoro_server.py go into the signed Info.plist; the app refuses to
# run a server script that no longer matches.
TTS_DIR="$DIR/tts"
TTS_SHA=""
[ -f "$TTS_DIR/kokoro_server.py" ] && TTS_SHA=$(shasum -a 256 "$TTS_DIR/kokoro_server.py" | cut -d" " -f1)
APP_BUNDLE="$DIR/$APP_NAME.app"
CONTENTS="$APP_BUNDLE/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"

echo "🔨 Building $APP_NAME for macOS..."

rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS"
mkdir -p "$RESOURCES"

# Compile Native Wrapper
clang -mmacosx-version-min=15.0 -fobjc-arc -framework Cocoa -framework WebKit -framework UniformTypeIdentifiers -O2 -Wall "$DIR/mac/main.m" -o "$MACOS/$APP_NAME"

# Copy Icon
if [ -f "$DIR/mac/AppIcon.icns" ]; then
    cp "$DIR/mac/AppIcon.icns" "$RESOURCES/AppIcon.icns"
fi

# Create Info.plist
cat << PLIST > "$CONTENTS/Info.plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>$APP_NAME</string>
    <key>CFBundleIdentifier</key>
    <string>$BUNDLE_ID</string>
    <key>CFBundleName</key>
    <string>$APP_NAME</string>
    <key>CFBundleDisplayName</key>
    <string>$APP_NAME</string>
    <key>TTSDirectory</key>
    <string></string>
    <key>TTSServerSHA256</key>
    <string></string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>1.3</string>
    <key>CFBundleVersion</key>
    <string>4</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>CFBundleDocumentTypes</key>
    <array>
        <dict>
            <key>CFBundleTypeName</key>
            <string>PDF document</string>
            <key>CFBundleTypeRole</key>
            <string>Editor</string>
            <key>LSHandlerRank</key>
            <string>Alternate</string>
            <key>LSItemContentTypes</key>
            <array>
                <string>com.adobe.pdf</string>
            </array>
        </dict>
        <dict>
            <key>CFBundleTypeName</key>
            <string>Word document</string>
            <key>CFBundleTypeRole</key>
            <string>Viewer</string>
            <key>LSHandlerRank</key>
            <string>Alternate</string>
            <key>LSItemContentTypes</key>
            <array>
                <string>org.openxmlformats.wordprocessingml.document</string>
                <string>com.microsoft.word.doc</string>
            </array>
        </dict>
    </array>
    <key>LSMinimumSystemVersion</key>
    <string>15.0</string>
</dict>
</plist>
PLIST
if [ -z "${ANNOTATE_PORTABLE_BUILD:-}" ]; then
    plutil -replace TTSDirectory -string "$TTS_DIR" "$CONTENTS/Info.plist"
    plutil -replace TTSServerSHA256 -string "$TTS_SHA" "$CONTENTS/Info.plist"
fi

# Copy Web App Resources
for f in pdfjs/pdf.min.mjs pdfjs/pdf.worker.min.mjs pdf-lib.min.js; do
    [ -s "$DIR/libs/$f" ] || { echo "Missing dependency: libs/$f" >&2; exit 1; }
done
cp "$DIR/index.html" "$DIR/styles.css" "$DIR/app.js" "$DIR/docx.js" "$DIR/LICENSE" "$RESOURCES/"
cp -R "$DIR/libs" "$RESOURCES/"

# Ad-hoc sign with the hardened runtime: library injection is blocked and
# edits to the bundle break the signature (anyone with write access can
# re-sign it, though — this is not a Developer ID signature).
codesign --force --options runtime --sign - "$APP_BUNDLE"

echo "✅ Successfully built: $APP_BUNDLE"
