import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { shortenSheetLabel } from './sheetLabel';

interface RegistryEntry {
  manufacturer: string;
  base_sku: string;
  name: string;
}

describe('shortenSheetLabel', () => {
  it('leaves user-authored and default labels untouched', () => {
    expect(shortenSheetLabel('Orange')).toBe('Orange');
    expect(shortenSheetLabel('Leaf Green')).toBe('Leaf Green');
    expect(shortenSheetLabel('  My Custom Glass  ')).toBe('My Custom Glass');
    expect(shortenSheetLabel('sunset_sheet_01')).toBe('sunset_sheet_01');
    expect(shortenSheetLabel('')).toBe('');
  });

  it('shortens Bullseye single-color, textured, iridescent, and multi-color labels', () => {
    expect(
      shortenSheetLabel('[Bullseye] 000024-0030-F-1010 Tomato Red Opalescent, Double-rolled, 3 mm, Fusible'),
    ).toBe('Tomato Red Opal');

    expect(
      shortenSheetLabel('[Bullseye] 000100-0031-F-1010 Black Opalescent, Double-rolled, Iridescent, rainbow, 3 mm, Fusible'),
    ).toBe('Black Opal Irid');

    expect(
      shortenSheetLabel('[Bullseye] 000100-0044-F-1010 Black Opalescent, Reeded Texture, Iridescent, rainbow, 3 mm, Fusible'),
    ).toBe('Black Opal Reeded Irid');

    expect(
      shortenSheetLabel('[Bullseye] 001101-0030-F-1010 Clear Transparent, Double-rolled, 3 mm, Fusible'),
    ).toBe('Clear');

    expect(
      shortenSheetLabel('[Bullseye] 002237-0030-F-1010 Warm White Opalescent, Light Amber Transparent 2-Color Mix, Double-rolled, 3 mm, Fusible'),
    ).toBe('Warm White Opal, Light Amber');
  });

  it('shortens Oceanside, Wissmach, and Youghiogheny labels cleanly', () => {
    expect(shortenSheetLabel('[Oceanside] OF1009S 96 COE Black Opal')).toBe('Black Opal');
    expect(shortenSheetLabel('[Oceanside] OF1009ST 96 COE 2mm Thin Black')).toBe('Black');
    expect(shortenSheetLabel('[Oceanside] OFR92 96 COE Sherwood Forest Fusers Reserve')).toBe('Sherwood Forest');
    expect(shortenSheetLabel('[Wissmach] EM4134 Tulip English Muffle')).toBe('Tulip English Muffle');
    expect(shortenSheetLabel('[Wissmach] WF197D 96 COE  Dark Blue and Medium Green Opal')).toBe('Dark Blue and Medium Green Opal');
    expect(shortenSheetLabel('[Youghiogheny] Y1000HS White Opal High Strike')).toBe('White Opal High Strike');
    expect(shortenSheetLabel('[Youghiogheny] YF999 96 COE Gold')).toBe('Gold');
  });

  it('produces clean, non-empty short labels across the entire glass swatch catalog', () => {
    const registryPath = resolve(__dirname, '../../public/assets/glass_swatch_registry.json');
    const catalog = JSON.parse(readFileSync(registryPath, 'utf8')) as RegistryEntry[];
    expect(catalog.length).toBeGreaterThan(1000);

    const bullseyeLengths: number[] = [];

    for (const item of catalog) {
      const full = `[${item.manufacturer}] ${item.base_sku} ${item.name}`;
      const short = shortenSheetLabel(full);

      expect(short.length, `empty or tiny label for ${full}`).toBeGreaterThanOrEqual(3);
      expect(short, `residual bracket/spec in ${full}`).not.toMatch(
        /^\[|Fusible|Double-rolled|Thin-rolled|Single-rolled|96 COE|Color Mix/i,
      );
      expect(short, `malformed punctuation in ${full}`).not.toMatch(/,,|\s,|,$|^,|\s{2,}/);

      if (item.manufacturer === 'Bullseye') {
        bullseyeLengths.push(short.length);
      }
    }

    bullseyeLengths.sort((a, b) => a - b);
    const medianBullseye = bullseyeLengths[Math.floor(bullseyeLengths.length / 2)];
    expect(medianBullseye).toBeLessThanOrEqual(20);
  });
});
