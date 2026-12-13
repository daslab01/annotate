/**
 * Minimal .docx writer — no dependencies.
 *
 * A .docx is a zip of three XML files. Stored (uncompressed) entries keep the
 * zip writer to a few lines; a review's comments are a few KB anyway.
 *
 *   buildDocx([{ text, bold, italic, size, indent }]) -> Uint8Array
 *
 * Exposed as window.ReviewDocx, and as module.exports for the Node self-check.
 */
(function (root) {
  'use strict';

  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(b) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // files: [{ name, data: Uint8Array }] -> zip bytes (method 0 = stored)
  function zip(files) {
    const enc = new TextEncoder();
    const local = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true);
      h.setUint16(4, 20, true);
      h.setUint16(12, 0x21, true);            // date: 1980-01-01
      h.setUint32(14, crc, true);
      h.setUint32(18, n, true);
      h.setUint32(22, n, true);
      h.setUint16(26, name.length, true);
      local.push(new Uint8Array(h.buffer), name, f.data);

      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(14, 0x21, true);
      c.setUint32(16, crc, true);
      c.setUint32(20, n, true);
      c.setUint32(24, n, true);
      c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + n;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true);
    e.setUint32(16, offset, true);

    const parts = [...local, ...central, new Uint8Array(e.buffer)];
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }

  // Text from the PDF and from notes is untrusted: escape markup and drop the
  // control characters XML forbids (one stray \x0B makes Word refuse the file).
  function xmlText(s) {
    return String(s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function para(p) {
    const rpr = (p.bold ? '<w:b/>' : '') + (p.italic ? '<w:i/>' : '') +
                (p.color ? `<w:color w:val="${p.color}"/>` : '') +
                (p.size ? `<w:sz w:val="${p.size * 2}"/>` : '');
    const ppr = (p.indent ? `<w:ind w:left="${p.indent * 20}"/>` : '') +
                `<w:spacing w:after="${p.after == null ? 120 : p.after * 20}"/>`;
    return `<w:p><w:pPr>${ppr}</w:pPr><w:r><w:rPr>${rpr}</w:rPr>` +
           `<w:t xml:space="preserve">${xmlText(p.text)}</w:t></w:r></w:p>`;
  }

  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

  function buildDocx(paragraphs) {
    const enc = new TextEncoder();
    const doc = HEAD +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      paragraphs.map(para).join('') +
      '<w:sectPr><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>';
    const types = HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>';
    const rels = HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>';
    return zip([
      { name: '[Content_Types].xml', data: enc.encode(types) },
      { name: '_rels/.rels', data: enc.encode(rels) },
      { name: 'word/document.xml', data: enc.encode(doc) }
    ]);
  }

  const api = { buildDocx, crc32, xmlText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReviewDocx = api;
})(this);
