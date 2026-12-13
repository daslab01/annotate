# Annotate

- A quiet macOS PDF reader for thesis examiners and journal reviewers.
- Select a passage to quote it in a note. Mark notes Major or Minor.
- Group notes by chapter, search the PDF, and pick up where you left off.
- Export a Word or plain-text reviewer report, or save a separate annotated PDF.
- PDFs and notes are processed locally. The native reader blocks network requests.

## Build and open

- Requires macOS 15 or newer and Apple's Command Line Tools (`xcode-select --install`).
- Run `bash mac/build_app.sh`, then `open Annotate.app`.
- The app is signed locally with an ad-hoc signature. Build it on the Mac where you use it.
- The built-in sample lets you try commenting, searching and exporting.

## Review shortcuts

- **C** comments on selected text. Option-click adds a note at a point.
- **⌘F** searches. **⌘G** jumps to the next match.
- **⌘E** exports Word. **⇧⌘E** exports plain text.
- **⌘S** saves an annotated copy. The comments appear at the end of the PDF.
- **+ Chapter** adds a chapter at the current reading position.

## Notes and privacy

- Annotation text is saved in the app and, when the folder is writable, in a nearby `<paper>.annotate.json` file. Word files use `<filename>.docx.annotate.json` or `<filename>.doc.annotate.json`.
- Keep the notes file with the original to move a review between Macs. A revised manuscript saved at the same path can have a separate notes file. It contains the review text. Share the annotated PDF or report when you intend to share the comments.
- PDFs up to 128 MB and 5,000 pages are supported. Password-protected PDFs require an unlocked copy.
- Word import is best suited to text-focused documents. Formatting and pagination may differ.
- Optional **Read Aloud** uses a local Kokoro engine. See [speech setup](tts/README.md).

## Tests and license

- Run `node tests/docx_check.js` and `node tests/strip_check.js`.
- Run `bash tests/macos.sh` from a signed-in macOS desktop session for the WebKit smoke tests.
- Annotate uses [AGPL-3.0](LICENSE), the same license as [Pear](https://github.com/daslab01/pear/blob/main/LICENSE).
- [PDF.js 6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) and [pdf-lib 1.17.1](https://github.com/Hopding/pdf-lib/tree/v1.17.1) are bundled. Their license notices are in [libs](libs/).
