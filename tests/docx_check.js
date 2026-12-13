// Run: node tests/docx_check.js   (then optionally: textutil -convert txt -stdout "$TMPDIR/review-docx-check.docx")
const assert = require('assert');
const fs = require('fs');
const { buildDocx, crc32, xmlText } = require(require("path").join(__dirname, "..", "docx.js"));
assert.strictEqual(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
assert.strictEqual(xmlText('a<b>&"\u000Bz\uD800'), 'a&lt;b&gt;&amp;"z');
const bytes = buildDocx([
  { text: 'Comments on paper.pdf', bold: true, size: 16 },
  { text: '#1  Page 3, line 120', bold: true },
  { text: '"…matched pairs <nested> & cohort…"', italic: true, indent: 18 },
  { text: 'Why paired design? Ünïcødé — ok 🙂', indent: 18 },
]);
fs.writeFileSync(require("path").join(require("os").tmpdir(), "review-docx-check.docx"), bytes);
console.log('ok', bytes.length);
