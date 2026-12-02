/* Saving a certificate: a safe file name, and handing a file to the browser
   as a download. Shared by the Tickets Certificates pop-up
   (js/views/eventbrite/certificates.js) and the SaIL certificate app
   (apps/sail-certificate/). */

// A file name safe on Windows.
export const fileName = s => String(s || "").replace(/[\r\n]+/g, " ").trim()
  .replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, " ").slice(0, 120) || "Certificate";

// Hands a file to the browser as a download.
export function download(blob, name){
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
