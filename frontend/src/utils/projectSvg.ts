import type { Piece, Project, Scale, SolderColor } from '../types';
import { pieceToSvgPath } from './geometry';
import type { SvgImportedPiece } from './svgImport';

const METADATA_ID = 'vitrai-project';
const FORMAT_ID = 'vitrai-svg';
const FORMAT_VERSION = 1;
const DEFAULT_UNASSIGNED_FILL = '#e8e3d9';
const DEFAULT_SOLDER_WIDTH_MM = 4.5;

const SOLDER_COLORS: Record<SolderColor, string> = {
  black: '#1a1a1a',
  silver: '#7a828e',
  copper: '#a05c3f',
};

interface VitraiSvgMetadataEnvelope {
  format: typeof FORMAT_ID;
  version: number;
  pathsHash: string;
  project: Project;
}

export type VitraiSvgParseResult =
  | { kind: 'project'; project: Project }
  | { kind: 'externally-edited'; reason: 'paths-modified' | 'metadata-stripped'; project?: Project }
  | { kind: 'plain-svg' };

function fmt(n: number): string {
  return String(Number(n.toFixed(3)));
}

function sanitizeXmlId(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function toVitraiProjectGroupId(projectName: string): string {
  return `vitrai-project-${sanitizeXmlId(projectName, 'pattern')}`;
}

export function toVitraiPieceElementId(pieceId: string, fallbackIndex: number): string {
  return `vitrai-piece-${sanitizeXmlId(pieceId, String(fallbackIndex))}`;
}

function getSolderStrokeWidth(scale: Scale | null, width: number, customWidthMM?: number): number {
  const target = customWidthMM ?? DEFAULT_SOLDER_WIDTH_MM;
  if (!scale || scale.pxPerUnit <= 0) {
    const ratio = target / DEFAULT_SOLDER_WIDTH_MM;
    return Math.max(2, width * 0.006 * ratio);
  }
  if (scale.unit === 'mm') return target * scale.pxPerUnit;
  if (scale.unit === 'cm') return (target / 10) * scale.pxPerUnit;
  return (target / 25.4) * scale.pxPerUnit;
}

/** Deterministic FNV-1a 32-bit hash over normalized path `d` strings. */
function hashPathList(paths: string[]): string {
  let hash = 0x811c9dc5;
  const normalized = paths.map(d => d.trim().replace(/\s+/g, ' ')).join('\n');
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function extractPathDValues(svgText: string): string[] {
  const out: string[] = [];
  const pathTagRe = /<path\b([^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = pathTagRe.exec(svgText)) !== null) {
    const attrs = tagMatch[1];
    const dMatch = /\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (dMatch) {
      out.push(dMatch[1] ?? dMatch[2] ?? '');
    }
  }
  return out;
}

function isValidProject(value: unknown): value is Project {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.name === 'string' &&
    Array.isArray(obj.pieces) &&
    Array.isArray(obj.sheets)
  );
}

/**
 * Serialize a Vitrai project into a self-contained, standard SVG file.
 *
 * The visible SVG contains flat swatch-colored `<path>` elements with solder
 * strokes and physical dimensions (when calibrated) so it previews cleanly in
 * Finder/browsers and opens cleanly in Illustrator, Inkscape, and Cricut.
 * Full project state is embedded inside `<metadata id="vitrai-project">` so
 * Vitrai can re-open the file losslessly on any device.
 */
export function serializeProjectToSvg(project: Project): string {
  const width = project.patternWidth > 0 ? project.patternWidth : 1200;
  const height = project.patternHeight > 0 ? project.patternHeight : 1200;

  let widthAttr = fmt(width);
  let heightAttr = fmt(height);
  if (project.patternScale && project.patternScale.pxPerUnit > 0) {
    const { pxPerUnit, unit } = project.patternScale;
    widthAttr = `${fmt(width / pxPerUnit)}${unit}`;
    heightAttr = `${fmt(height / pxPerUnit)}${unit}`;
  }

  const swatchBySheetId = new Map<string, string>();
  for (const sheet of project.sheets) {
    if (sheet.swatch) swatchBySheetId.set(sheet.id, sheet.swatch);
  }

  const strokeColor = SOLDER_COLORS[project.solderColor ?? 'black'] ?? SOLDER_COLORS.black;
  const strokeWidth = fmt(getSolderStrokeWidth(project.patternScale, width, project.solderWidthMM));

  const pathElements: string[] = [];
  const pathDValues: string[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < project.pieces.length; i++) {
    const piece = project.pieces[i];
    if (!piece.polygon || piece.polygon.length < 3) continue;
    const d = pieceToSvgPath(piece.polygon, piece.curvePoints);
    if (!d) continue;

    let pieceId = toVitraiPieceElementId(piece.id, i + 1);
    if (usedIds.has(pieceId)) {
      pieceId = `${pieceId}-${i + 1}`;
    }
    usedIds.add(pieceId);

    const fill = swatchBySheetId.get(piece.glassSheetId) ?? DEFAULT_UNASSIGNED_FILL;
    pathDValues.push(d);
    pathElements.push(
      `    <path id="${pieceId}" d="${d}" fill="${fill}" stroke="${strokeColor}" stroke-width="${strokeWidth}" stroke-linejoin="round" />`
    );
  }

  const envelope: VitraiSvgMetadataEnvelope = {
    format: FORMAT_ID,
    version: FORMAT_VERSION,
    pathsHash: hashPathList(pathDValues),
    project,
  };

  // Escape any `]]>` sequence inside JSON using valid JSON unicode escape so CDATA cannot terminate early.
  const safeJson = JSON.stringify(envelope).replace(/]]>/g, ']]\\u003e');
  const projectGroupId = toVitraiProjectGroupId(project.name);

  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthAttr}" height="${heightAttr}" viewBox="0 0 ${fmt(width)} ${fmt(height)}">`,
    `  <metadata id="${METADATA_ID}" type="application/json"><![CDATA[${safeJson}]]></metadata>`,
    `  <g id="${projectGroupId}">`,
    ...pathElements,
    `  </g>`,
    `</svg>`,
  ];

  return lines.join('\n') + '\n';
}

/**
 * Inspect an SVG string to determine whether it is an unmodified Vitrai project,
 * a Vitrai-exported SVG that was edited in an external vector app, or a plain SVG.
 */
export function parseVitraiSvg(svgText: string): VitraiSvgParseResult {
  const metadataRe = /<metadata\b[^>]*\bid\s*=\s*(?:"vitrai-project"|'vitrai-project')[^>]*>([\s\S]*?)<\/metadata>/i;
  const metaMatch = metadataRe.exec(svgText);

  if (metaMatch) {
    let raw = metaMatch[1].trim();
    if (raw.startsWith('<![CDATA[') && raw.endsWith(']]>')) {
      raw = raw.slice(9, -3);
    }
    try {
      const parsed = JSON.parse(raw) as Partial<VitraiSvgMetadataEnvelope>;
      if (parsed.format === FORMAT_ID && isValidProject(parsed.project)) {
        if (typeof parsed.pathsHash === 'string') {
          const currentHash = hashPathList(extractPathDValues(svgText));
          if (currentHash !== parsed.pathsHash) {
            return {
              kind: 'externally-edited',
              reason: 'paths-modified',
              project: parsed.project,
            };
          }
        }
        return { kind: 'project', project: parsed.project };
      }
    } catch {
      // Malformed metadata — fall through to sentinel ID check.
    }
  }

  // Detect SVGs exported from Vitrai whose <metadata> was stripped by Illustrator/Figma/Affinity.
  const sentinelRe = /\bid\s*=\s*(?:"vitrai-(?:project|piece)-[^"]*"|'vitrai-(?:project|piece)-[^']*')/i;
  if (sentinelRe.test(svgText)) {
    return { kind: 'externally-edited', reason: 'metadata-stripped' };
  }

  return { kind: 'plain-svg' };
}

function extractSentinelIds(svgText: string): { projectGroupIds: Set<string>; pieceIds: Set<string> } {
  const projectGroupIds = new Set<string>();
  const pieceIds = new Set<string>();
  const idRe = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match: RegExpExecArray | null;
  while ((match = idRe.exec(svgText)) !== null) {
    const id = match[1] ?? match[2] ?? '';
    if (id.startsWith('vitrai-project-')) projectGroupIds.add(id);
    else if (id.startsWith('vitrai-piece-')) pieceIds.add(id);
  }
  return { projectGroupIds, pieceIds };
}

/**
 * Find the best matching local project for an externally edited Vitrai SVG
 * (e.g. one whose `<metadata>` was stripped by Illustrator/Figma) by matching
 * `vitrai-piece-*` and `vitrai-project-*` sentinel IDs.
 */
export function findMatchingProject(svgText: string, candidates: Project[]): Project | null {
  const { projectGroupIds, pieceIds } = extractSentinelIds(svgText);
  if (projectGroupIds.size === 0 && pieceIds.size === 0) return null;

  let best: Project | null = null;
  let bestScore = 0;

  for (const candidate of candidates) {
    let pieceOverlap = 0;
    const usedIds = new Set<string>();
    for (let i = 0; i < candidate.pieces.length; i++) {
      let elemId = toVitraiPieceElementId(candidate.pieces[i].id, i + 1);
      if (usedIds.has(elemId)) elemId = `${elemId}-${i + 1}`;
      usedIds.add(elemId);
      if (pieceIds.has(elemId)) pieceOverlap++;
    }
    const groupMatch = projectGroupIds.has(toVitraiProjectGroupId(candidate.name)) ? 1 : 0;
    const score = pieceOverlap * 10 + groupMatch;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

export interface MergedSvgProjectResult {
  project: Project;
  matchedCount: number;
  addedCount: number;
}

/**
 * Merge edited SVG piece geometry back into a known base project, preserving
 * glass sheets, crops, calibration, solder settings, and per-piece glass
 * assignments/transforms for every piece whose `vitrai-piece-*` ID matches.
 */
export function mergeEditedSvgIntoProject(
  base: Project,
  importedPieces: SvgImportedPiece[],
): MergedSvgProjectResult {
  const pieceByElemId = new Map<string, Piece>();
  const usedIds = new Set<string>();
  for (let i = 0; i < base.pieces.length; i++) {
    const piece = base.pieces[i];
    let elemId = toVitraiPieceElementId(piece.id, i + 1);
    if (usedIds.has(elemId)) elemId = `${elemId}-${i + 1}`;
    usedIds.add(elemId);
    pieceByElemId.set(elemId, piece);
  }

  const consumed = new Set<string>();
  const defaultSheetId = base.sheets[0]?.id ?? '';
  const nextPieces: Piece[] = [];
  let matchedCount = 0;
  let addedCount = 0;

  for (let i = 0; i < importedPieces.length; i++) {
    const imported = importedPieces[i];
    const key = imported.label;
    const matched = key && !consumed.has(key) ? pieceByElemId.get(key) : undefined;

    if (matched && key) {
      consumed.add(key);
      matchedCount++;
      const { anchorTypes: _dropAnchorTypes, ...rest } = matched;
      nextPieces.push({
        ...rest,
        polygon: imported.polygon,
        curvePoints: imported.curvePoints,
      });
    } else {
      addedCount++;
      const cleanLabel = imported.label && !imported.label.startsWith('vitrai-piece-')
        ? imported.label
        : String(nextPieces.length + 1);
      nextPieces.push({
        id: `svg-${Date.now()}-${i}`,
        label: cleanLabel,
        polygon: imported.polygon,
        curvePoints: imported.curvePoints,
        glassSheetId: defaultSheetId,
        transform: { x: 200, y: 200, rotation: 0, scale: 1 },
      });
    }
  }

  return {
    project: {
      ...base,
      pieces: nextPieces,
    },
    matchedCount,
    addedCount,
  };
}
