// Asking for font files on the computer (S4.2): a hidden file input, so it works in every
// browser. TrueType, OpenType, WOFF and WOFF2; several at once.

import type { ProjectFonts } from "./project-fonts";

export const FONT_FILE_TYPES = ".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2";

export function pickFontFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = FONT_FILE_TYPES;
    input.addEventListener("change", () => resolve([...(input.files ?? [])]), { once: true });
    input.addEventListener("cancel", () => resolve([]), { once: true });
    input.click();
  });
}

declare global {
  interface Window {
    /** Dev builds only: the open project's fonts, for the end-to-end checks. */
    renderlyFonts?: ProjectFonts;
  }
}
