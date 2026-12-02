/* The SaIL course certificate as a PDF, made in the browser with jsPDF
   (js/vendor/jspdf.umd.min.js, as window.jspdf - the page loads it). Shared
   by the Certificates pop-up on Tickets (js/views/eventbrite/certificates.js)
   and the SaIL certificate app (apps/sail-certificate/), so the two always
   make the same certificate. Images and fonts: assets/certificates/.

   Laid out to the SaIL brand certificate template (sail-brand skill,
   assets/SaIL-certificate-template.pptx), measurements in inches:
   10 x 7.5 landscape; a 2.15in band of blurred photo with a Magenta Deep
   block with a 9° edge ending mid-page, the reversed SaIL logo 1.30in tall in
   it; the fields centred below; the GSTT logo
   bottom right at 0.95in tall (so the NHS box clears 10mm); no hairline
   across the footer. Arial in the template; here Arimo, an open font with
   Arial's letter widths, embedded so every viewer shows it the same
   (assets/certificates/fonts - Latin letters, including accented ones).

     const doc = await certificatePDF([{ name, course, date, details }]);   // details optional
     doc.save("certificates.pdf");

   One page per person. date is "YYYY-MM-DD". No signature, signature line
   or signatory - the user's call (2026-11-30): nobody's signature is held. */

const C = { deep: "#A81765", magenta: "#D22283", text: "#212B32", second: "#4C6272" };
const W = 10, H = 7.5, BAND = 2.15, SLANT = 0.1584 * BAND;   // the 9° edge
// The magenta block's slanted edge is centred on the middle of the page (the
// user's call, 2026-12-02 - the template's 6.20in reached too far right).
const BLOCK = W / 2 + SLANT / 2;
const MARGIN = 0.75;
const ASSETS = new URL("../../assets/certificates/", import.meta.url);

const images = {};
async function image(src){
  if(!images[src]){
    images[src] = (async () => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.src = src;
      await im.decode();
      return im;
    })();
  }
  return images[src];
}

// The fonts, fetched once and added to each new PDF.
let fontData = null;
const FONTS = [["Arimo-Regular.ttf", "normal"], ["Arimo-Bold.ttf", "bold"]];
async function fonts(){
  fontData ??= Promise.all(FONTS.map(async ([file]) => {
    const buf = new Uint8Array(await (await fetch(new URL("fonts/" + file, ASSETS))).arrayBuffer());
    let bin = "";
    for(let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }));
  return fontData;
}
const FONT = "Arimo";

const longDate = iso => new Date(iso + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

// Text centred across the page (or a box), middle of the line at y.
function centred(doc, text, y, { size, bold = false, color = C.second, x = MARGIN, w = W - 2 * MARGIN } = {}){
  doc.setFont(FONT, bold ? "bold" : "normal").setFontSize(size).setTextColor(color);
  doc.text(text, x + w / 2, y, { align: "center", baseline: "middle" });
}

// Largest size from `sizes` at which the text fits in `lines` lines of width w.
function fit(doc, text, w, lines, sizes, bold){
  for(const size of sizes){
    doc.setFont(FONT, bold ? "bold" : "normal").setFontSize(size);
    const split = doc.splitTextToSize(text, w);
    if(split.length <= lines) return { size, split };
  }
  const size = sizes[sizes.length - 1];
  doc.setFontSize(size);
  return { size, split: doc.splitTextToSize(text, w).slice(0, lines) };
}

function page(doc, img, person){
  return person.details?.length ? pageWithDetails(doc, img, person) : plainPage(doc, img, person);
}

// The band's left part: the magenta block with the SaIL logo.
function sailBlock(doc, img){
  doc.setFillColor(C.deep);
  doc.lines([[BLOCK, 0], [-SLANT, BAND], [-(BLOCK - SLANT), 0]], 0, 0, [1, 1], "F", true);
  const logoH = 1.3, logoW = logoH * img.sail.naturalWidth / img.sail.naturalHeight;
  doc.addImage(img.sail, "PNG", MARGIN, (BAND - logoH) / 2, logoW, logoH, "sail", "FAST");
}

// The certificate as it's always been: the photo band, the fields centred,
// the Trust logo bottom right.
function plainPage(doc, img, person){
  doc.addImage(img.band, "JPEG", 0, 0, W, BAND, "band", "FAST");
  sailBlock(doc, img);
  centred(doc, "This is to certify that", 2.69, { size: 15 });
  const name = fit(doc, person.name, W - 2 * MARGIN, 1, [36, 32, 28, 24], true);
  centred(doc, name.split[0], 3.27, { size: name.size, bold: true, color: C.text });
  doc.setFillColor(C.magenta).rect(4.4, 3.73, 1.2, 0.055, "F");
  centred(doc, "has attended", 4.09, { size: 15 });
  const course = fit(doc, person.course, 7.8, 2, [22, 20, 18, 16], true);
  const lh = course.size / 72 * 1.2;
  course.split.forEach((line, i) =>
    centred(doc, line, 4.72 + (i - (course.split.length - 1) / 2) * lh, { size: course.size, bold: true, color: C.deep, x: 1.1, w: 7.8 }));
  centred(doc, "on " + longDate(person.date), 5.31, { size: 15 });

  const trustH = 0.95, trustW = trustH * img.trust.naturalWidth / img.trust.naturalHeight;
  doc.addImage(img.trust, "PNG", W - MARGIN - trustW, 6.9 - trustH, trustW, trustH, "trust", "FAST");
  return { fits: true };
}

/* With custom details (the user's design, 2026-12-02): the band's right
   part NHS Blue with the Trust logo in white, top right, instead of the
   photo; the certificate's fields on the left; a divider; the details
   on the right. (The brand keeps NHS Blue for the
   Trust logo and the white logo for magenta - the user's call to use them
   here.) */
const NHS_BLUE = "#005EB8", DIVIDER = "#D8DDE0";
// The divider at 6in, so the certificate's own wording gets the wider part,
// centred between the page edge and the divider (the user's calls,
// 2026-12-02); the details keep 0.25in clear of it.
const DIVIDE_X = 6, GAP = 0.25;
const LEFT_X = MARGIN, LEFT_W = DIVIDE_X - 2 * MARGIN;
const RIGHT_X = DIVIDE_X + GAP, RIGHT_W = W - MARGIN - RIGHT_X;
function pageWithDetails(doc, img, person){
  doc.setFillColor(NHS_BLUE).rect(0, 0, W, BAND, "F");
  sailBlock(doc, img);
  const trustH = 0.85, trustW = trustH * img.trustWhite.naturalWidth / img.trustWhite.naturalHeight;
  doc.addImage(img.trustWhite, "PNG", W - MARGIN - trustW, (BAND - trustH) / 2, trustW, trustH, "trustWhite", "FAST");

  // Left half: the fields, centred in it and in the space below the band.
  const opts = { x: LEFT_X, w: LEFT_W };
  const name = fit(doc, person.name, LEFT_W, 2, [30, 26, 22, 20], true);
  const nameLh = name.size / 72 * 1.15;
  const course = fit(doc, person.course, LEFT_W, 3, [20, 18, 16, 14], true);
  const courseLh = course.size / 72 * 1.2;
  const blockH = 0.45 + name.split.length * nameLh + 0.8 + course.split.length * courseLh + 0.35;
  let y = BAND + (H - BAND - blockH) / 2;
  centred(doc, "This is to certify that", y, { size: 14, ...opts });
  y += 0.45 + nameLh / 2;
  name.split.forEach((line, i) => centred(doc, line, y + i * nameLh, { size: name.size, bold: true, color: C.text, ...opts }));
  y += (name.split.length - 1) * nameLh + nameLh / 2 + 0.18;
  doc.setFillColor(C.magenta).rect(LEFT_X + LEFT_W / 2 - 0.5, y, 1, 0.05, "F");
  y += 0.32;
  centred(doc, "has attended", y, { size: 14, ...opts });
  y += 0.3 + courseLh / 2;
  course.split.forEach((line, i) => centred(doc, line, y + i * courseLh, { size: course.size, bold: true, color: C.deep, ...opts }));
  y += (course.split.length - 1) * courseLh + courseLh / 2 + 0.35;
  centred(doc, "on " + longDate(person.date), y, { size: 14, ...opts });

  // The divider, then the details on the right.
  doc.setFillColor(DIVIDER).rect(DIVIDE_X - 0.01, BAND + 0.5, 0.02, H - BAND - 1, "F");
  const fits = details(doc, person.details, { x: RIGHT_X, w: RIGHT_W, top: BAND + 0.5, bottom: H - 0.5 });
  return { fits };
}

/* Custom details (the SaIL certificate app's "Add custom details", the user's
   ask 2026-12-02): lines of text, some of them bullets, with bold words -
     [{ bullet: true, runs: [{ text: "Airway ", bold: true }, { text: "management", bold: false }] }]
   Set left-aligned in a column (x, w), centred between top and bottom, at
   the largest size that fits. Returns false when it still doesn't fit at
   the smallest size (the rest is cut off). */
const DETAIL_SIZES = [14, 13, 12, 11, 10, 9, 8];
function details(doc, items, { x: left, w, top, bottom }){
  let size, lines, lineH;
  for(size of DETAIL_SIZES){
    lines = wrapDetails(doc, items, size, w);
    lineH = size / 72 * 1.35;
    if(lines.length * lineH <= bottom - top) break;
  }
  const room = Math.max(1, Math.floor((bottom - top) / lineH + 1e-6));
  const fits = lines.length <= room;
  lines = lines.slice(0, room);
  const y0 = top + (bottom - top - lines.length * lineH) / 2;
  lines.forEach((l, i) => {
    const y = y0 + i * lineH + size / 72;   // baseline
    let x = left + l.indent;
    if(l.bullet) doc.setFillColor(C.magenta).circle(left + l.indent * 0.35, y - size / 72 * 0.3, size / 72 * 0.11, "F");
    for(const seg of l.segs){
      doc.setFont(FONT, seg.bold ? "bold" : "normal").setFontSize(size).setTextColor(seg.bold ? C.text : C.second);
      if(seg.text.trim()) doc.text(seg.text, x, y);
      x += doc.getTextWidth(seg.text);
    }
  });
  return fits;
}

// Wraps the details to width w at one size: each line's pieces of
// regular and bold text, its width and indent (bullets hang).
function wrapDetails(doc, items, size, w){
  const width = (text, bold) => { doc.setFont(FONT, bold ? "bold" : "normal").setFontSize(size); return doc.getTextWidth(text); };
  const out = [];
  for(const item of items){
    const indent = item.bullet ? size / 72 * 1.1 : 0, maxW = w - indent;
    // Words, each made of pieces that may differ in boldness ("**Skill**s").
    const words = [[]];
    for(const r of item.runs) r.text.split(/(\s+)/).forEach((part, i) => {
      if(i % 2) { if(words[words.length - 1].length) words.push([]); }
      else if(part) words[words.length - 1].push({ text: part, bold: r.bold });
    });
    if(!words[words.length - 1].length) words.pop();
    let line = { bullet: item.bullet, indent, segs: [], width: 0 };
    for(const w of words){
      const ww = w.reduce((n, p) => n + width(p.text, p.bold), 0);
      const space = line.segs.length ? width(" ", false) : 0;
      if(line.segs.length && line.width + space + ww > maxW){
        out.push(line);
        line = { bullet: false, indent, segs: [], width: 0 };
      }
      if(line.segs.length) { line.segs.push({ text: " ", bold: false }); line.width += width(" ", false); }
      line.segs.push(...w); line.width += ww;
    }
    if(line.segs.length) out.push(line);
  }
  return out;
}

// The pictures a certificate needs (the white Trust logo only with details).
async function pictures(withDetails){
  const [band, sail, trust, trustWhite] = await Promise.all([
    image(new URL("band.jpg", ASSETS).href), image(new URL("sail-logo-white.png", ASSETS).href),
    image(new URL("gstt-nhs-logo.png", ASSETS).href), withDetails ? image(new URL("gstt-nhs-logo-white.png", ASSETS).href) : null,
  ]);
  return { band, sail, trust, trustWhite };
}

export async function certificatePDF(people){
  const { jsPDF } = window.jspdf;
  const [img, fontFiles] = await Promise.all([pictures(people.some(p => p.details?.length)), fonts()]);
  const doc = new jsPDF({ orientation: "landscape", unit: "in", format: [H, W], compress: true });
  FONTS.forEach(([file, style], i) => { doc.addFileToVFS(file, fontFiles[i]); doc.addFont(file, FONT, style); });
  doc.setProperties({ title: people.length === 1 ? `Certificate - ${people[0].name}` : "Certificates", author: "SaIL Centre", creator: "SaIL Away" });
  people.forEach((person, i) => {
    if(i) doc.addPage([H, W], "landscape");
    page(doc, img, person);
  });
  return doc;
}

/* The same page drawn on a <canvas>, for live previews (the certificate
   app) - browsers don't all show a PDF in a frame.
   A stand-in for the few jsPDF calls page() makes, so the layout code above
   is the only copy of the design.

     const { fits } = await certificateCanvas(canvas, { name, course, date, details });   */
export async function certificateCanvas(canvas, person){
  const [img] = await Promise.all([pictures(!!person.details?.length), webFonts()]);
  const k = canvas.width / W;                       // pixels per inch
  canvas.height = Math.round(H * k);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  let size = 12, style = "normal";
  const font = () => { ctx.font = `${style === "bold" ? "700" : "400"} ${size / 72 * k}px ${FONT}`; };
  const doc = {
    setFont(_, st){ style = st || "normal"; font(); return doc; },
    setFontSize(n){ size = n; font(); return doc; },
    setTextColor(c){ ctx.fillStyle = c; return doc; },
    setFillColor(c){ ctx.fillStyle = c; return doc; },
    text(t, x, y, { align = "left", baseline = "alphabetic" } = {}){ ctx.textAlign = align; ctx.textBaseline = baseline; ctx.fillText(t, x * k, y * k); return doc; },
    rect(x, y, w, h){ ctx.fillRect(x * k, y * k, w * k, h * k); return doc; },
    lines(segs, x, y){
      ctx.beginPath(); ctx.moveTo(x * k, y * k);
      for(const [dx, dy] of segs){ x += dx; y += dy; ctx.lineTo(x * k, y * k); }
      ctx.closePath(); ctx.fill(); return doc;
    },
    addImage(img, _, x, y, w, h){ ctx.drawImage(img, x * k, y * k, w * k, h * k); return doc; },
    circle(x, y, r){ ctx.beginPath(); ctx.arc(x * k, y * k, r * k, 0, 2 * Math.PI); ctx.fill(); return doc; },
    getTextWidth(t){ return ctx.measureText(t).width / k; },
    splitTextToSize(t, w){
      const out = []; let line = "";
      for(const word of String(t).split(/\s+/).filter(Boolean)){
        const next = line ? line + " " + word : word;
        if(line && ctx.measureText(next).width > w * k){ out.push(line); line = word; } else line = next;
      }
      return line ? [...out, line] : out;
    },
  };
  return page(doc, img, person);
}

// The certificate fonts for the canvas, loaded once into the page.
let webFontsReady = null;
function webFonts(){
  webFontsReady ??= Promise.all(FONTS.map(async ([file, style]) => {
    const f = new FontFace(FONT, `url(${new URL("fonts/" + file, ASSETS).href})`, { weight: style === "bold" ? "700" : "400" });
    document.fonts.add(await f.load());
  }));
  return webFontsReady;
}
