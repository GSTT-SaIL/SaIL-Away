/* The SaIL course certificate as a PDF, made in the browser with jsPDF
   (js/vendor/jspdf.umd.min.js - certificates.js loads it, as window.jspdf),
   for the Certificates pop-up on Tickets. Images and fonts: assets/certificates/.

   Laid out to the SaIL brand certificate template (sail-brand skill,
   assets/SaIL-certificate-template.pptx), measurements in inches:
   10 x 7.5 landscape; a 2.15in band of blurred photo with a Magenta Deep
   block 6.20in wide and a 9° edge, the reversed SaIL logo 1.30in tall in
   it; the fields centred below; the GSTT logo
   bottom right at 0.95in tall (so the NHS box clears 10mm); no hairline
   across the footer. Arial in the template; here Arimo, an open font with
   Arial's letter widths, embedded so every viewer shows it the same
   (assets/certificates/fonts - Latin letters, including accented ones).

     const doc = await certificatePDF([{ name, course, date }]);
     doc.save("certificates.pdf");

   One page per person. date is "YYYY-MM-DD". No signature, signature line
   or signatory - the user's call (2026-11-30): nobody's signature is held. */

const C = { deep: "#A81765", magenta: "#D22283", text: "#212B32", second: "#4C6272" };
const W = 10, H = 7.5, BAND = 2.15, BLOCK = 6.2, SLANT = 0.1584 * BAND;   // the 9° edge
const MARGIN = 0.75;
const ASSETS = new URL("../../../assets/certificates/", import.meta.url);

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
  // Band: the blurred photo across the top, the magenta block over it.
  doc.addImage(img.band, "JPEG", 0, 0, W, BAND, "band", "FAST");
  doc.setFillColor(C.deep);
  doc.lines([[BLOCK, 0], [-SLANT, BAND], [-(BLOCK - SLANT), 0]], 0, 0, [1, 1], "F", true);
  const logoH = 1.3, logoW = logoH * img.sail.naturalWidth / img.sail.naturalHeight;
  doc.addImage(img.sail, "PNG", MARGIN, (BAND - logoH) / 2, logoW, logoH, "sail", "FAST");

  // The fields.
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

  // Footer: the Trust logo, bottom right.
  const trustH = 0.95, trustW = trustH * img.trust.naturalWidth / img.trust.naturalHeight;
  doc.addImage(img.trust, "PNG", W - MARGIN - trustW, 6.9 - trustH, trustW, trustH, "trust", "FAST");
}

export async function certificatePDF(people){
  const { jsPDF } = window.jspdf;
  const [band, sail, trust, fontFiles] = await Promise.all([
    image(new URL("band.jpg", ASSETS).href), image(new URL("sail-logo-white.png", ASSETS).href),
    image(new URL("gstt-nhs-logo.png", ASSETS).href), fonts(),
  ]);
  const doc = new jsPDF({ orientation: "landscape", unit: "in", format: [H, W], compress: true });
  FONTS.forEach(([file, style], i) => { doc.addFileToVFS(file, fontFiles[i]); doc.addFont(file, FONT, style); });
  doc.setProperties({ title: people.length === 1 ? `Certificate - ${people[0].name}` : "Certificates", author: "SaIL Centre", creator: "SaIL Away" });
  people.forEach((person, i) => {
    if(i) doc.addPage([H, W], "landscape");
    page(doc, { band, sail, trust }, person);
  });
  return doc;
}
