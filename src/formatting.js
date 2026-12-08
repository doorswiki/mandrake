// Text helpers shared across the app (platform-independent).
import path from "node:path";
import { fileURLToPath } from "node:url";

// Image-like links (pic previews / tweet photo pages): the image is uploaded with
// the message, so the link itself is redundant and removed from the text.
const MEDIA_LINK_PAT = /^https?:\/\/pic\.twitter\.com\/|\/status\/\d+\/photo/;

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function expandTcoLinks(text, urlEntities = {}) {
  let out = text ?? "";
  for (const [tco, expanded] of Object.entries(urlEntities ?? {})) {
    if (!tco || !out.includes(tco)) continue;
    if (MEDIA_LINK_PAT.test(expanded ?? "")) {
      out = out.replace(new RegExp(`[ \\t]*${escapeRegExp(tco)}`), "");
    } else {
      out = out.split(tco).join(expanded || tco);
    }
  }
  return out.trim();
}

export function isValidHandle(handle) {
  return /^[A-Za-z0-9_]{1,15}$/.test(handle ?? "");
}

export function fileUrl(importMetaUrl) {
  return path.dirname(fileURLToPath(importMetaUrl));
}
