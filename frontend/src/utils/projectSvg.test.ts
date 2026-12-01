import { describe, expect, it } from 'vitest';
import type { Project } from '../types';
import { parseProject, PROJECT_SCHEMA_VERSION } from '../storage/projectSchema';
import {
  findMatchingProject,
  mergeEditedSvgIntoProject,
  parseVitraiSvg,
  serializeProjectToSvg,
} from './projectSvg';
import { parseSvgDimensions, parseSvgVectors } from './svgImport';

const sampleProject: Project = {
  version: PROJECT_SCHEMA_VERSION,
  name: 'Tulip Window',
  patternImageUrl: '',
  patternWidth: 1000,
  patternHeight: 800,
  patternCrop: { top: 0, left: 0, bottom: 0, right: 0 },
  patternScale: {
    pxPerUnit: 5,
    unit: 'mm',
    line: { x1: 0, y1: 0, x2: 500, y2: 0 },
  },
  solderWidthMM: 4.5,
  solderColor: 'copper',
  sheets: [
    {
      id: 'sheet-cobalt',
      label: 'Cobalt Blue',
      imageUrl: '/assets/glass/blue.jpg',
      crop: { top: 10, left: 10, bottom: 10, right: 10 },
      scale: null,
      swatch: '#2a5da8',
    },
    {
      id: 'sheet-custom',
      label: 'Uploaded Amber',
      imageUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      crop: { top: 0, left: 0, bottom: 0, right: 0 },
      scale: null,
      swatch: '#d97706',
    },
  ],
  pieces: [
    {
      id: 'piece-1',
      label: 'Petal A',
      polygon: [[100, 100], [300, 100], [200, 350]],
      curvePoints: [{ edgeIdx: 0, kind: 'quadratic', ctrl: [200, 40] }],
      glassSheetId: 'sheet-cobalt',
      transform: { x: 250, y: 300, rotation: 0.25, scale: 1.1 },
    },
    {
      id: 'piece-2',
      label: 'Stem',
      polygon: [[400, 100], [500, 100], [500, 600], [400, 600]],
      curvePoints: [{ edgeIdx: 1, kind: 'cubic', ctrl: [540, 250], ctrl2: [540, 450] }],
      glassSheetId: 'sheet-custom',
      transform: { x: 450, y: 350, rotation: 0, scale: 1 },
    },
  ],
};

describe('projectSvg', () => {
  it('round-trips a project losslessly and emits valid physical-scale SVG', () => {
    const svg = serializeProjectToSvg(sampleProject);
    expect(svg).toContain('width="200mm"');
    expect(svg).toContain('height="160mm"');
    expect(svg).toContain('viewBox="0 0 1000 800"');
    expect(svg).toContain('fill="#2a5da8"');
    expect(svg).toContain('fill="#d97706"');
    expect(svg).toContain('stroke="#a05c3f"');
    expect(svg).toContain('id="vitrai-project-Tulip-Window"');
    expect(svg).toContain('id="vitrai-piece-piece-1"');

    const dims = parseSvgDimensions(svg);
    expect(dims.viewBox.width).toBe(1000);
    expect(dims.viewBox.height).toBe(800);
    expect(dims.physicalScale?.unit).toBe('mm');
    expect(dims.physicalScale?.pxPerUnit).toBeCloseTo(5, 6);

    const vectors = parseSvgVectors(svg);
    expect(vectors.pieces).toHaveLength(2);

    const parsed = parseVitraiSvg(svg);
    expect(parsed.kind).toBe('project');
    if (parsed.kind === 'project') {
      expect(parsed.project).toEqual(sampleProject);
      expect(parseProject(parsed.project).ok).toBe(true);
    }
  });

  it('safely escapes CDATA terminators inside project strings', () => {
    const tricky: Project = {
      ...sampleProject,
      name: 'Test ]]> Project',
      pieces: [{ ...sampleProject.pieces[0], label: 'Piece ]]> 1' }],
    };
    const svg = serializeProjectToSvg(tricky);
    const parsed = parseVitraiSvg(svg);
    expect(parsed.kind).toBe('project');
    if (parsed.kind === 'project') {
      expect(parsed.project.name).toBe('Test ]]> Project');
      expect(parsed.project.pieces[0].label).toBe('Piece ]]> 1');
    }
  });

  it('detects Inkscape edits when metadata stays intact but path geometry changes', () => {
    const svg = serializeProjectToSvg(sampleProject);
    const edited = svg.replace('L 200 350', 'L 215 365');
    expect(edited).not.toBe(svg);
    const parsed = parseVitraiSvg(edited);
    expect(parsed.kind).toBe('externally-edited');
    if (parsed.kind === 'externally-edited') {
      expect(parsed.reason).toBe('paths-modified');
    }
  });

  it('tolerates benign XML attribute reordering or whitespace changes', () => {
    const svg = serializeProjectToSvg(sampleProject);
    const reformatted = svg.replace(
      'id="vitrai-piece-piece-1" d="',
      'fill="#2a5da8" id="vitrai-piece-piece-1" d="  ',
    );
    const parsed = parseVitraiSvg(reformatted);
    expect(parsed.kind).toBe('project');
  });

  it('detects Illustrator/Figma re-saves when metadata is stripped but sentinel IDs remain', () => {
    const svg = serializeProjectToSvg(sampleProject);
    const stripped = svg.replace(/<metadata[\s\S]*?<\/metadata>/, '');
    const parsed = parseVitraiSvg(stripped);
    expect(parsed.kind).toBe('externally-edited');
    if (parsed.kind === 'externally-edited') {
      expect(parsed.reason).toBe('metadata-stripped');
    }
  });

  it('classifies plain third-party SVGs as plain-svg', () => {
    const plain = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" fill="#ccc"/></svg>`;
    expect(parseVitraiSvg(plain)).toEqual({ kind: 'plain-svg' });
  });

  it('matches an Illustrator-stripped SVG against local projects and merges edited geometry', () => {
    const svg = serializeProjectToSvg(sampleProject);
    // Simulate Illustrator stripping <metadata>, editing piece-1, and adding a new shape
    const edited = svg
      .replace(/<metadata[\s\S]*?<\/metadata>/, '')
      .replace('L 200 350', 'L 225 380')
      .replace('</g>', '    <rect id="new-accent" x="600" y="100" width="80" height="80" fill="#10b981" />\n  </g>');

    const unrelated: Project = { ...sampleProject, name: 'Other', pieces: [] };
    const matched = findMatchingProject(edited, [unrelated, sampleProject]);
    expect(matched).toBe(sampleProject);

    const vectors = parseSvgVectors(edited, { width: sampleProject.patternWidth, height: sampleProject.patternHeight });
    const merged = mergeEditedSvgIntoProject(sampleProject, vectors.pieces);

    expect(merged.matchedCount).toBe(2);
    expect(merged.addedCount).toBe(1);
    expect(merged.project.pieces).toHaveLength(3);
    // Preserved glass assignments & transforms for matched pieces
    expect(merged.project.pieces[0].id).toBe('piece-1');
    expect(merged.project.pieces[0].glassSheetId).toBe('sheet-cobalt');
    expect(merged.project.pieces[0].transform).toEqual(sampleProject.pieces[0].transform);
    // Updated geometry applied to piece-1
    expect(merged.project.pieces[0].polygon.some(([x, y]) => Math.abs(x - 225) < 1 && Math.abs(y - 380) < 1)).toBe(true);
    expect(merged.project.pieces[1].id).toBe('piece-2');
    expect(merged.project.pieces[1].glassSheetId).toBe('sheet-custom');
    // New piece drawn in Illustrator assigned to default sheet
    expect(merged.project.pieces[2].label).toBe('new-accent');
    expect(merged.project.pieces[2].glassSheetId).toBe('sheet-cobalt');
    expect(parseProject(merged.project).ok).toBe(true);
  });
});
