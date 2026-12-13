// Run: node tests/strip_check.js — saved PDFs must lose JavaScript/auto-run actions.
const assert = require('assert'), fs = require('fs');
const PDFLib = require(require("path").join(__dirname, "..", "libs", "pdf-lib.min.js"));
// pull stripActiveContent out of app.js verbatim
const src = fs.readFileSync(require("path").join(__dirname, "..", "app.js"), 'utf8');
const fn = src.slice(src.indexOf('function stripActiveContent'), src.indexOf('async function saveAnnotatedDocument'));
const stripActiveContent = new Function('PDFLib', fn + 'return stripActiveContent;')(PDFLib);
(async () => {
  const { PDFDocument, PDFName, PDFString } = PDFLib;
  const doc = await PDFDocument.create(); const page = doc.addPage();
  const ctx = doc.context;
  const js = ctx.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') });
  doc.catalog.set(PDFName.of('OpenAction'), js);
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ JavaScript: ctx.obj({}) }));
  page.node.set(PDFName.of('AA'), ctx.obj({ O: js }));
  const evil = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0,0,10,10], A: ctx.obj({ S: 'Launch', F: PDFString.of('x.exe') }) });
  const ok = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0,0,10,10], A: ctx.obj({ S: 'URI', URI: PDFString.of('https://doi.org') }) });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(evil), ctx.register(ok)]));
  const re = await PDFDocument.load(await doc.save());
  stripActiveContent(re);
  const out = Buffer.from(await re.save({ useObjectStreams: false })).toString('latin1');
  for (const bad of ['/OpenAction', '/JavaScript', '/Launch', '/AA']) assert(!out.includes(bad), bad + ' survived');
  assert(out.includes('/URI'), 'safe link removed');
  console.log('strip ok');
})().catch(e => { console.error(e); process.exit(1); });
