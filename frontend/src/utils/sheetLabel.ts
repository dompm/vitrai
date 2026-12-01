const LIBRARY_LABEL_RE = /^\[([^\]]+)\]\s+\S+\s+(.+)$/;

// Manufacturing and fusibility specs appended to catalog names (primarily Bullseye)
// that add clutter to narrow tabs without helping identify the glass visually.
const SPEC_CLAUSE_RE =
  /^(?:Fusible|Double-rolled|Thin-rolled|Single-rolled|Thin|\d+\s*mm|\d+\+?\s*-?\s*Color Mix)$/i;

// Bullseye appends a tint word (", Iridescent, rainbow|gold|silver") immediately
// after the Iridescent clause; only drop it in that position so standalone color
// names like "Gold" are preserved.
const IRID_TINT_CLAUSE_RE = /^(?:rainbow|gold|silver)$/i;

const TRAILING_MODIFIER_RE =
  /^(?:Irid|Reeded|Accordion|Prismatic|Granite|Ripple|Herringbone|Cascade|Infusion|Graffiti)$/i;

/**
 * Shorten a glass library sheet label for compact tab and menu display while
 * leaving user-authored or uploaded sheet names untouched.
 *
 * Full labels remain stored on `GlassSheet.label` for hover tooltips, the
 * status bar, rename inputs, and printed cut legends.
 */
export function shortenSheetLabel(label: string): string {
  const trimmed = label.trim();
  const match = LIBRARY_LABEL_RE.exec(trimmed);
  if (!match) return trimmed;

  const rawName = match[2].trim();
  let name = rawName
    .replace(/^\d+\s+COE\s+/i, '')
    .replace(/^\d+\s*mm\s+(?:Thin\s+)?/i, '');

  const kept: string[] = [];
  let prevWasIrid = false;

  for (const [idx, rawPart] of name.split(',').entries()) {
    const part = rawPart.trim();
    if (!part) continue;

    if (SPEC_CLAUSE_RE.test(part)) {
      prevWasIrid = false;
      continue;
    }
    if (idx > 0 && prevWasIrid && IRID_TINT_CLAUSE_RE.test(part)) {
      prevWasIrid = false;
      continue;
    }

    const isIridClause = /\bIridescent\b/i.test(part);
    const cleaned = part
      .replace(/\s+\d+\+?\s*-?\s*Color Mix$/i, '')
      .replace(/\s+Texture$/i, '')
      .replace(/\s+(?:Fusers Reserve|LTD)$/i, '')
      .replace(/\bOpalescent\b/g, 'Opal')
      .replace(/\bTransparent\b/g, '')
      .replace(/\bRainbow\s+Iridescent\b/gi, 'Irid')
      .replace(/\bIridescent\b/g, 'Irid')
      .replace(/\s{2,}/g, ' ')
      .trim();

    prevWasIrid = isIridClause;
    if (cleaned) kept.push(cleaned);
  }

  if (kept.length === 0) return rawName;

  const colors: string[] = [];
  const modifiers: string[] = [];
  for (let i = 0; i < kept.length; i++) {
    const part = kept[i];
    if (i > 0 && TRAILING_MODIFIER_RE.test(part)) {
      modifiers.push(part);
    } else {
      colors.push(part);
    }
  }

  const base = colors.join(', ');
  const combined = modifiers.length > 0 ? `${base} ${modifiers.join(' ')}` : base;
  return combined.replace(/\s{2,}/g, ' ').trim();
}
