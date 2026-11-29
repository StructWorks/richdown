// Color values written as inline code (`#ff8800`, `rgb(0 0 0)`).
//
// The editor decorations and the inline previews used by tables, details and
// callouts both show a swatch beside such code, so they share one notion of
// what counts as a color.

// Returns the color to preview for the text inside an inline-code span, or
// null when it is not a color.
export function findInlineCodeColor(code) {
  const value = code.trim();
  if (isHexColorCode(value)) {
    return value;
  }
  if (!isFunctionalColorCode(value)) {
    return null;
  }
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") {
    return null;
  }
  return CSS.supports("color", value) ? value : null;
}

function isHexColorCode(value) {
  return /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value);
}

function isFunctionalColorCode(value) {
  return /^(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(/i.test(value);
}
