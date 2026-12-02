/* For the Certificates pop-up on Tickets (certificates.js).
   A certificate as an unsent email: a .eml file holding the recipient,
   subject, message and the PDF already attached. "X-Unsent: 1" makes
   desktop Outlook open it as a draft to send, not as a received message.
   (A mailto: link can't carry an attachment - the user's option 2,
   2026-11-30.) Nothing is sent from here; whoever opens the file presses Send.

     const blob = certificateEmail({ name, email, course, date }, pdfBytes);  */

const CRLF = "\r\n";
const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
export const validEmail = e => EMAIL.test(String(e || "")) && String(e).length <= 254;

const utf8 = s => new TextEncoder().encode(s);
function b64(bytes){
  let bin = "";
  for(let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const wrap = s => s.replace(/.{1,76}/g, m => m + CRLF);
// A header value that may hold any letters, kept to one line (no header can be slipped in).
const word = s => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(utf8(s))}?=`;
const oneLine = s => String(s || "").replace(/[\r\n]+/g, " ").trim();
// A file name safe on Windows.
export const fileName = s => oneLine(s).replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, " ").slice(0, 120) || "Certificate";

const longDate = iso => new Date(iso + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

// A name as booked, with capitals put right where people typed it all lower
// or ALL UPPER case ("jane o'brien-smith" / "JANE O'BRIEN-SMITH" -> "Jane
// O'Brien-Smith", "mcdonald" -> "McDonald"). Only words in one case change, so
// a name typed with its own capitals ("de Souza", "MacLeod") is kept as it is;
// particles after the first word go lower ("VAN DER BERG" -> "Van der Berg").
const PARTICLES = new Set(["de", "da", "di", "do", "dos", "das", "du", "del", "della", "der", "den", "van", "von", "la", "le", "bin", "binti", "al", "el", "ter", "ten"]);
export function nameCase(name){
  return oneLine(name).replace(/\s+/g, " ").split(" ").map((w, i) => {
    const lower = w.toLocaleLowerCase("en-GB");
    const shouting = w === w.toLocaleUpperCase("en-GB") && (w.match(/\p{L}/gu) || []).length > 1;
    if(w !== lower && !shouting) return w;   // mixed case: typed on purpose
    if(i > 0 && PARTICLES.has(lower)) return lower;
    return lower.replace(/(^|[-'’.])(\p{L})/gu, (m, sep, ch) => sep + ch.toLocaleUpperCase("en-GB"))
      .replace(/^Mc(\p{L})(?=\p{L})/u, (m, ch) => "Mc" + ch.toLocaleUpperCase("en-GB"));
  }).join(" ");
}

export function emailText(person){
  const first = oneLine(person.name).split(" ")[0] || "there";
  return {
    subject: `Your certificate: ${oneLine(person.course)}`,
    body: [
      `Dear ${first},`,
      "",
      `Thank you for attending ${oneLine(person.course)} on ${longDate(person.date)}. Your certificate is attached.`,
      "",
      "Kind regards,",
      "",
      "Simulation and Interactive Learning (SaIL) Centre",
      "Guy's and St Thomas' NHS Foundation Trust",
    ].join(CRLF),
  };
}

export function certificateEmail(person, pdfBytes){
  if(!validEmail(person.email)) throw new Error(`${person.name} has no usable email address.`);
  const { subject, body } = emailText(person);
  const boundary = "sail-cert-" + crypto.getRandomValues(new Uint32Array(2)).join("-");
  const pdfName = fileName(`Certificate - ${person.name}`) + ".pdf";
  const asciiName = pdfName.replace(/[^\x20-\x7e]/g, "_");
  const eml = [
    "X-Unsent: 1",
    `To: ${word(oneLine(person.name).replace(/["\\]/g, ""))} <${person.email}>`,
    `Subject: ${word(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(b64(utf8(body))),
    `--${boundary}`,
    `Content-Type: application/pdf; name="${asciiName}"`,
    `Content-Disposition: attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(pdfName)}`,
    "Content-Transfer-Encoding: base64",
    "",
    wrap(b64(pdfBytes)),
    `--${boundary}--`,
    "",
  ].join(CRLF);
  return new Blob([eml], { type: "message/rfc822" });
}

// Hands a file to the browser as a download.
export function download(blob, name){
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
