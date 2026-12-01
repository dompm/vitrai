export interface TextureTransform {
  x: number;        // outline center x on glass sheet (glass sheet pixels)
  y: number;        // outline center y on glass sheet (glass sheet pixels)
  rotation: number; // rotation in radians
  scale: number;    // glass pixels per pattern pixel
}

export interface Crop {
  top: number;    // pixels to hide from top
  left: number;
  bottom: number; // pixels to hide from bottom
  right: number;  // pixels to hide from right
}

export type ScaleUnit = 'mm' | 'cm' | 'in';
export interface Scale {
  pxPerUnit: number;
  unit: ScaleUnit;
  line: { x1: number; y1: number; x2: number; y2: number };
}

export interface BoundingBox {
  x1: number; y1: number;
  x2: number; y2: number;
}

export interface PromptPoint {
  x: number;
  y: number;
  label: 1 | 0; // 1 for positive, 0 for negative
}

/**
 * Parametric curve metadata for the edge that starts at `polygon[edgeIdx]`.
 *
 * Older projects only contain `edgeIdx` and `ctrl`; those entries are
 * quadratic Bezier curves. Cubic edges keep the first control point in
 * `ctrl` for source compatibility and add `ctrl2` for the second handle.
 */
export interface CurvePoint {
  edgeIdx: number;
  ctrl: [number, number];
  kind?: 'quadratic' | 'cubic';
  ctrl2?: [number, number];
}

export interface Piece {
  id: string;
  label: string;
  polygon: [number, number][]; // clean vertex skeleton — never grows from curve edits
  curvePoints?: CurvePoint[];  // parametric curves on edges; absent = all straight
  anchorTypes?: ('corner' | 'smooth')[]; // per polygon vertex; explicit Pen handle behavior
  glassSheetId: string;
  transform: TextureTransform;
  promptBox?: BoundingBox;
  promptPoints?: PromptPoint[];
  tierIndex?: number;          // if present, this piece belongs to a lamp tier
  facetIndex?: number;         // column index for symmetry mirroring
  symmetryGroupId?: string;    // links symmetrical duplicates
}

export interface GlassSheet {
  id: string;
  label: string;
  imageUrl: string;
  crop: Crop;
  scale: Scale | null;
  naturalWidth?: number;
  naturalHeight?: number;
  swatch?: string; // dominant color, e.g. "#3a6da8"
}

export type SolderColor = 'black' | 'silver' | 'copper';

export interface LampProfilePoint {
  r: number;
  y: number;
}

export interface LampConfig {
  facetCount: number;
  profilePoints: LampProfilePoint[];
  activeTierIndex: number;
  // When true, the lamp surface is treated as continuous: each tier unrolls to
  // its true smooth shape (rectangle for a cylinder, annular sector for a cone)
  // instead of N flat facets. `facetCount` is ignored except for visualization.
  smooth?: boolean;
}

export interface Project {
  /** Schema version this project's shape conforms to; see storage/projectSchema.ts. */
  version: number;
  name: string;
  patternImageUrl: string;
  patternWidth: number;
  patternHeight: number;
  patternCrop: Crop;
  patternScale: Scale | null;
  pieces: Piece[];
  sheets: GlassSheet[];
  solderWidthMM?: number;
  solderColor?: SolderColor;
  projectType?: 'flat' | 'lamp';
  lampConfig?: LampConfig;
  ignoredGapIds?: string[];
}
