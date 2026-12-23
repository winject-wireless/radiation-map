// Status texts mark a problem with a leading or inline "⚠". On screen that glyph
// is replaced by a drawn warning icon (see .ic-warn in style.css), so texts stay
// plain strings in the code and the tests.
export const WARN = "⚠";

// "⚠ Missing x" -> ["", "Missing x"]: the text parts around each marker, without
// the space that followed the glyph.
export function splitWarnings(text) {
  return String(text).split(WARN).map((part, i) => (i === 0 ? part : part.replace(/^ /, "")));
}

// Sets the text of an element and puts an icon where a "⚠" was.
export function setText(el, text) {
  const parts = splitWarnings(text);
  if (parts.length === 1) {
    el.textContent = text;
    return;
  }
  const nodes = [];
  parts.forEach((part, i) => {
    if (i > 0) {
      const icon = document.createElement("span");
      icon.className = "ic ic-warn";
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", "Warning");
      nodes.push(icon);
    }
    if (part) nodes.push(part);
  });
  el.replaceChildren(...nodes);
}
