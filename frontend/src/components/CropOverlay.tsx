import { Group, Rect, Line, Text as KonvaText } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { Crop, Scale } from '../types';

interface Props {
  imageWidth: number;
  imageHeight: number;
  crop: Crop;
  effectiveScale: number;
  onCropChange: (c: Partial<Crop>, skipHistory?: boolean) => void;
  hasImage?: boolean;
  scale?: Scale | null;
}

const IS_TOUCH = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
const DIM = 'rgba(0,0,0,0.42)';
const STROKE = '#C48820';
const EDGE_HIT = IS_TOUCH ? 44 : 28;   // edge hit zone in display px
const ARM = 22;                        // corner L-handle arm length in display px
const ARM_W = 4;                       // corner arm thickness in display px
const CORNER_HIT = IS_TOUCH ? 36 : 20; // hit padding around each arm of the L in display px

interface CornerHandleProps {
  x: number;
  y: number;
  es: number;
  flipX: boolean;
  flipY: boolean;
  cursor: string;
  onDragMove: (e: KonvaEventObject<DragEvent>) => void;
  onDragEnd: (e: KonvaEventObject<DragEvent>) => void;
  onCursorChange: (e: KonvaEventObject<MouseEvent>, cursor: string) => void;
}

function CornerHandle({ x, y, es, flipX, flipY, cursor, onDragMove, onDragEnd, onCursorChange }: CornerHandleProps) {
  const arm = ARM / es;
  const w = ARM_W / es;
  const pad = CORNER_HIT / es;
  const sx = flipX ? -1 : 1;
  const sy = flipY ? -1 : 1;

  return (
    <Group
      x={x} y={y}
      draggable
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onMouseEnter={e => onCursorChange(e, cursor)}
      onMouseLeave={e => onCursorChange(e, 'default')}
    >
      {/* Horizontal arm hit area — follows the arm, doesn't bleed along the edge */}
      <Rect
        x={flipX ? -arm : 0}
        y={-pad / 2}
        width={arm}
        height={pad}
        fill="transparent"
      />
      {/* Vertical arm hit area — follows the arm, doesn't bleed along the edge */}
      <Rect
        x={-pad / 2}
        y={flipY ? -arm : 0}
        width={pad}
        height={arm}
        fill="transparent"
      />
      {/* L-shape: horizontal arm */}
      <Line
        points={[0, 0, sx * arm, 0]}
        stroke={STROKE}
        strokeWidth={w}
        lineCap="square"
        listening={false}
      />
      {/* L-shape: vertical arm */}
      <Line
        points={[0, 0, 0, sy * arm]}
        stroke={STROKE}
        strokeWidth={w}
        lineCap="square"
        listening={false}
      />
    </Group>
  );
}

export function CropOverlay({ imageWidth: W, imageHeight: H, crop, effectiveScale: es, onCropChange, hasImage = true, scale }: Props) {
  const ix = crop.left;
  const iy = crop.top;
  const iw = Math.max(20, W - crop.left - crop.right);
  const ih = Math.max(20, H - crop.top - crop.bottom);

  // Dim bands only cover positive insets (area inside the image but outside
  // the crop rect). Negative crop values extend the canvas past the image and
  // those extension regions stay bright so the user sees the new canvas area.
  const insetTop = Math.max(0, crop.top);
  const insetBottom = Math.max(0, crop.bottom);
  const middleY = insetTop;
  const middleH = Math.max(0, H - insetTop - insetBottom);

  const hasScale = Boolean(scale && scale.pxPerUnit > 0);
  const dimText = hasScale
    ? `${(iw / scale!.pxPerUnit).toFixed(1)} × ${(ih / scale!.pxPerUnit).toFixed(1)} ${scale!.unit}`
    : `${Math.round(iw)} × ${Math.round(ih)} px`;
  const pillFontSize = 11 / es;
  const pillW = Math.max(82, dimText.length * 6.5 + 16) / es;
  const pillH = 22 / es;
  const pillX = ix + iw / 2 - pillW / 2;
  const pillY = iy + ih + 10 / es;

  function setCursor(e: KonvaEventObject<MouseEvent>, cursor: string) {
    const c = e.target.getStage()?.container();
    if (c) c.style.cursor = cursor;
  }

  return (
    <Group>
      {/* Dim bands — only positive insets over an existing image */}
      {hasImage && crop.top > 0 && (
        <Rect x={0} y={0} width={W} height={crop.top} fill={DIM} listening={false} />
      )}
      {hasImage && crop.bottom > 0 && (
        <Rect x={0} y={H - crop.bottom} width={W} height={crop.bottom} fill={DIM} listening={false} />
      )}
      {hasImage && crop.left > 0 && (
        <Rect x={0} y={middleY} width={crop.left} height={middleH} fill={DIM} listening={false} />
      )}
      {hasImage && crop.right > 0 && (
        <Rect x={W - crop.right} y={middleY} width={crop.right} height={middleH} fill={DIM} listening={false} />
      )}

      {/* Edge handles — span the active crop bounds [ix..ix+iw, iy..iy+ih] */}
      <Line
        x={ix} y={crop.top}
        points={[0, 0, iw, 0]}
        stroke={STROKE} strokeWidth={2 / es} hitStrokeWidth={EDGE_HIT / es}
        draggable
        onDragMove={e => {
          const y = Math.min(H - crop.bottom - 20, e.target.y());
          e.target.x(ix); e.target.y(y);
          onCropChange({ top: Math.round(y) }, true);
        }}
        onDragEnd={e => {
          const y = Math.min(H - crop.bottom - 20, e.target.y());
          e.target.x(ix); e.target.y(y);
          onCropChange({ top: Math.round(y) }, false);
        }}
        onMouseEnter={e => setCursor(e, 'ns-resize')}
        onMouseLeave={e => setCursor(e, 'default')}
      />
      <Line
        x={ix} y={H - crop.bottom}
        points={[0, 0, iw, 0]}
        stroke={STROKE} strokeWidth={2 / es} hitStrokeWidth={EDGE_HIT / es}
        draggable
        onDragMove={e => {
          const y = Math.max(crop.top + 20, e.target.y());
          e.target.x(ix); e.target.y(y);
          onCropChange({ bottom: Math.round(H - y) }, true);
        }}
        onDragEnd={e => {
          const y = Math.max(crop.top + 20, e.target.y());
          e.target.x(ix); e.target.y(y);
          onCropChange({ bottom: Math.round(H - y) }, false);
        }}
        onMouseEnter={e => setCursor(e, 'ns-resize')}
        onMouseLeave={e => setCursor(e, 'default')}
      />
      <Line
        x={crop.left} y={iy}
        points={[0, 0, 0, ih]}
        stroke={STROKE} strokeWidth={2 / es} hitStrokeWidth={EDGE_HIT / es}
        draggable
        onDragMove={e => {
          const x = Math.min(W - crop.right - 20, e.target.x());
          e.target.x(x); e.target.y(iy);
          onCropChange({ left: Math.round(x) }, true);
        }}
        onDragEnd={e => {
          const x = Math.min(W - crop.right - 20, e.target.x());
          e.target.x(x); e.target.y(iy);
          onCropChange({ left: Math.round(x) }, false);
        }}
        onMouseEnter={e => setCursor(e, 'ew-resize')}
        onMouseLeave={e => setCursor(e, 'default')}
      />
      <Line
        x={W - crop.right} y={iy}
        points={[0, 0, 0, ih]}
        stroke={STROKE} strokeWidth={2 / es} hitStrokeWidth={EDGE_HIT / es}
        draggable
        onDragMove={e => {
          const x = Math.max(crop.left + 20, e.target.x());
          e.target.x(x); e.target.y(iy);
          onCropChange({ right: Math.round(W - x) }, true);
        }}
        onDragEnd={e => {
          const x = Math.max(crop.left + 20, e.target.x());
          e.target.x(x); e.target.y(iy);
          onCropChange({ right: Math.round(W - x) }, false);
        }}
        onMouseEnter={e => setCursor(e, 'ew-resize')}
        onMouseLeave={e => setCursor(e, 'default')}
      />

      {/* Corner handles — drag both axes simultaneously */}
      <CornerHandle
        x={ix} y={iy} es={es} flipX={false} flipY={false} cursor="nwse-resize"
        onCursorChange={setCursor}
        onDragMove={e => {
          const x = Math.min(W - crop.right - 20, e.target.x());
          const y = Math.min(H - crop.bottom - 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ left: Math.round(x), top: Math.round(y) }, true);
        }}
        onDragEnd={e => {
          const x = Math.min(W - crop.right - 20, e.target.x());
          const y = Math.min(H - crop.bottom - 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ left: Math.round(x), top: Math.round(y) }, false);
        }}
      />
      <CornerHandle
        x={ix + iw} y={iy} es={es} flipX={true} flipY={false} cursor="nesw-resize"
        onCursorChange={setCursor}
        onDragMove={e => {
          const x = Math.max(crop.left + 20, e.target.x());
          const y = Math.min(H - crop.bottom - 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ right: Math.round(W - x), top: Math.round(y) }, true);
        }}
        onDragEnd={e => {
          const x = Math.max(crop.left + 20, e.target.x());
          const y = Math.min(H - crop.bottom - 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ right: Math.round(W - x), top: Math.round(y) }, false);
        }}
      />
      <CornerHandle
        x={ix} y={iy + ih} es={es} flipX={false} flipY={true} cursor="nesw-resize"
        onCursorChange={setCursor}
        onDragMove={e => {
          const x = Math.min(W - crop.right - 20, e.target.x());
          const y = Math.max(crop.top + 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ left: Math.round(x), bottom: Math.round(H - y) }, true);
        }}
        onDragEnd={e => {
          const x = Math.min(W - crop.right - 20, e.target.x());
          const y = Math.max(crop.top + 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ left: Math.round(x), bottom: Math.round(H - y) }, false);
        }}
      />
      <CornerHandle
        x={ix + iw} y={iy + ih} es={es} flipX={true} flipY={true} cursor="nwse-resize"
        onCursorChange={setCursor}
        onDragMove={e => {
          const x = Math.max(crop.left + 20, e.target.x());
          const y = Math.max(crop.top + 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ right: Math.round(W - x), bottom: Math.round(H - y) }, true);
        }}
        onDragEnd={e => {
          const x = Math.max(crop.left + 20, e.target.x());
          const y = Math.max(crop.top + 20, e.target.y());
          e.target.x(x); e.target.y(y);
          onCropChange({ right: Math.round(W - x), bottom: Math.round(H - y) }, false);
        }}
      />

      {/* Live CAD dimension readout pill centered below the active frame */}
      <Group x={pillX} y={pillY} listening={false}>
        <Rect
          width={pillW}
          height={pillH}
          fill="#292524"
          cornerRadius={4 / es}
        />
        <KonvaText
          width={pillW}
          height={pillH}
          text={dimText}
          fontSize={pillFontSize}
          fontFamily='"Inter Tight", system-ui, -apple-system, sans-serif'
          fontStyle="600"
          fill="#ffffff"
          align="center"
          verticalAlign="middle"
        />
      </Group>
    </Group>
  );
}
