// Inputs in a link: <page>#s=<base64url of JSON>. Browsers do not send the part after # to
// the server. The JSON is the one kept in the browser, see workspace.mjs.
import { VERSION } from "./workspace.mjs?v=share";
const NAME = "s=";

// About 1 cm for coordinates, so links do not carry digits without a meaning.
const short = (key, value) =>
  typeof value === "number" && !Number.isInteger(value) ? +value.toFixed(7) : value;

export function encodeState(state) {
  const bytes = new TextEncoder().encode(JSON.stringify({ ...state, version: VERSION }, short));
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
export const shareLink = (state, page) =>
  page.replace(/[?#].*$/s, "") + "#" + NAME + encodeState(state);

// The encoded part of a hash like "#s=...", or null if there is none.
export const sharedPart = (hash) =>
  hash.startsWith("#" + NAME) ? hash.slice(1 + NAME.length) : null;

// The state in a link, or in its encoded part alone. Takes both base64 alphabets, with or
// without padding, and spaces and line breaks from copying. Throws an Error to show.
export function decodeLink(text) {
  const at = text.indexOf("#"),
    part = at < 0 ? text.trim() : sharedPart(text.slice(at).trim());
  if (!part) throw Error("This link has no inputs in it.");
  let state;
  try {
    const code = decodeURIComponent(part)
      .replace(/[\s=]/g, "")
      .replaceAll("-", "+")
      .replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(code), (c) => c.charCodeAt(0));
    state = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw Error("This link is incomplete or damaged.");
  }
  if (state?.version > VERSION) throw Error("This link needs a newer version of the app.");
  if (state?.version !== VERSION || !Array.isArray(state.stations) || state.stations.length < 2)
    throw Error("This link has no stations in it.");
  return state;
}
