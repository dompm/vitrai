import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { ScaleUnit } from '../types';

function formatInitial(v: number): string {
  return parseFloat(v.toPrecision(4)).toString();
}

interface Props {
  screenX: number;
  screenY: number;
  pixelLength: number;
  initialValue?: number;
  initialUnit?: ScaleUnit;
  onConfirm: (realLength: number, unit: ScaleUnit) => void;
  onCancel: () => void;
}

export function MeasureInput({ screenX, screenY, pixelLength, initialValue, initialUnit, onConfirm, onCancel }: Props) {
  const { t } = useTranslation();
  
  const units: { id: ScaleUnit; label: string }[] = [
    { id: 'mm', label: t('unit_mm') },
    { id: 'cm', label: t('unit_cm') },
    { id: 'in', label: t('unit_in') },
  ];

  const [value, setValue] = useState(() => initialValue != null ? formatInitial(initialValue) : '');
  const [unit, setUnit] = useState<ScaleUnit>(initialUnit ?? 'in');
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (typeof window !== 'undefined' && !window.matchMedia('(pointer: coarse)').matches) {
      inputRef.current?.select();
    }
  }, []);
  useEffect(() => () => clearTimeout(debounceRef.current), []);

  const tryConfirm = useCallback((v: string, u: ScaleUnit) => {
    const n = parseFloat(v);
    if (n > 0) onConfirm(n, u);
  }, [onConfirm]);

  function handleValueChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = e.target.value;
    setValue(v);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => tryConfirm(v, unit), 300);
  }

  function handleUnitChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const u = e.target.value as ScaleUnit;
    setUnit(u);
    clearTimeout(debounceRef.current);
    tryConfirm(value, u); // unit change is a discrete action, no debounce needed
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') onCancel();
  }

  return (
    <div
      className="measure-input-anchor"
      style={{
        position: 'absolute',
        left: Math.round(screenX),
        top: Math.round(screenY) - 16,
        transform: 'translate(-50%, -100%)',
        zIndex: 20,
        pointerEvents: 'none',
      }}
    >
      <div className="measure-input-card" style={{ pointerEvents: 'auto', background: 'var(--paper)', border: '1px solid var(--hairline-2)', borderRadius: 8, padding: '6px 10px 8px 10px', boxShadow: '0 4px 16px rgba(40,30,15,0.18)', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 170 }}>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 11, color: 'var(--text-dim)', fontWeight: 600 }}>
            {Math.round(pixelLength)} px =
          </span>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('cancel', 'Cancel')}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-dim)',
              fontSize: 16,
              lineHeight: 1,
              cursor: 'pointer',
              padding: '2px 4px',
            }}
          >
            ×
          </button>
        </div>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <input
          ref={inputRef}
          type="number"
          inputMode="decimal"
          min="0.01"
          step="any"
          placeholder={t('lengthPlaceholder')}
          value={value}
          onChange={handleValueChange}
          onKeyDown={handleKeyDown}
          className="measure-input-field"
          style={{
            flex: 1,
            padding: '3px 6px',
            border: '1px solid var(--hairline-2)',
            borderRadius: 4,
            fontSize: 13,
            outline: 'none',
            minWidth: 0,
            background: 'var(--paper)',
            color: 'var(--text-bright)',
            fontFamily: 'inherit',
          }}
        />
        <select
          value={unit}
          onChange={handleUnitChange}
          className="measure-input-select"
          style={{
            padding: '3px 4px',
            border: '1px solid var(--hairline-2)',
            borderRadius: 4,
            fontSize: 13,
            background: 'var(--paper)',
            color: 'var(--text-bright)',
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          {units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
        </select>
      </div>
    </div>
  </div>
  );
}
