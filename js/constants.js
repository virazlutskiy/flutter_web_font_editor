export const UPM = 1000;
// Fontello em: the icon square hangs 15% below the alphabetic baseline.
// ascent 850 + descent 150 = 1000, so Icon(size) still matches the viewBox.
export const ASCENT = Math.round(UPM * 0.85);
export const DESCENT = ASCENT - UPM;
export const WEIGHT_MIN = 1;
export const WEIGHT_DEFAULT = 1.25;
export const WEIGHT_MAX = 2;
export const START_CODEPOINT = 0xe000;

export function formatAxis(value) {
  return String(Math.round(Number(value) * 1000) / 1000);
}

export const FORMAT = "web-font-editor";
export const FORMAT_VERSION = 1;
