import { describe, expect, it } from 'vitest';

import { GeoJsonParseError, parseGeoJsonOverlay, cartoPrompt } from '@/core/geojson-parser';

describe('geojson parser', () => {
  it('normalizes Carto-style GeoJSON lines and polygons into 0..1000 canvas space', () => {
    const geojson = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { layer: 'road_highway' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [100, 200],
              [300, 400],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { layer: 'water_river' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [100, 200],
                [200, 200],
                [200, 300],
                [100, 200],
              ],
            ],
          },
        },
      ],
    };

    const overlay = parseGeoJsonOverlay(JSON.stringify(geojson), 'carto.geojson');
    expect(overlay.featureCount).toBe(2);
    expect(overlay.lines[0]?.kind).toBe('road');
    expect(overlay.polygons[0]?.kind).toBe('water');
    for (const pt of overlay.lines[0]!.points) {
      expect(pt.x).toBeGreaterThanOrEqual(0);
      expect(pt.x).toBeLessThanOrEqual(1000);
      expect(pt.y).toBeGreaterThanOrEqual(0);
      expect(pt.y).toBeLessThanOrEqual(1000);
    }
  });

  it('throws GeoJsonParseError on empty FeatureCollection', () => {
    expect(() =>
      parseGeoJsonOverlay(
        JSON.stringify({ type: 'FeatureCollection', features: [] }),
        'empty.json',
      ),
    ).toThrow(GeoJsonParseError);
  });
});

it('bounds Carto prompt size and excludes source names and original coordinates', () => {
  const line = Array.from({ length: 100 }, (_, i) => [100000 + i, 200000 - i]);
  const data = parseGeoJsonOverlay(
    JSON.stringify({ type: 'MultiLineString', coordinates: Array(50).fill(line) }),
    'river.geojson',
  );
  const prompt = cartoPrompt(data);
  expect(prompt).not.toContain('river.geojson');
  expect(prompt).not.toContain('100000');
  const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
  expect(payload.total).toEqual(50);
  expect(payload.lines).toHaveLength(24);
  expect(payload.lines[0][1]).toHaveLength(12);
});
