import type { StyleSpecification } from 'maplibre-gl';

/*
 * Repaints the OpenFreeMap "liberty" style in the journal's colours, light or
 * dark, and drops what a delivery map does not need (shop names, icons, 3D
 * buildings, rail, borders). The idea is CampusLink's lib/map-style.ts, cut
 * down to towns and roads.
 */

const LIGHT = { land: '#f4efe3', green: '#dfe6cd', water: '#b9d3d6', road: '#ffffff', major: '#f2d39b', casing: '#d8ceb8', label: '#3c372d', halo: '#f4efe3' };
const DARK = { land: '#171c18', green: '#1e2a1f', water: '#16313a', road: '#3a433c', major: '#8f7140', casing: '#101410', label: '#d9d3c5', halo: '#171c18' };

type Layer = Record<string, unknown> & { id: string; type: string; 'source-layer'?: string; paint?: Record<string, unknown>; layout?: Record<string, unknown> };

const DROPPED = new Set(['poi', 'aeroway', 'aerodrome_label', 'boundary', 'mountain_peak', 'housenumber', 'building']);

export function journalStyle(input: StyleSpecification, dark: boolean): StyleSpecification {
  const c = dark ? DARK : LIGHT;
  const layers: Layer[] = [];
  for (const original of input.layers as unknown as Layer[]) {
    const from = original['source-layer'] ?? '';
    if (DROPPED.has(from) || ['raster', 'hillshade', 'fill-extrusion'].includes(original.type)) continue;
    if (/rail|transit|one_way|ferry|aerialway|shield/.test(original.id)) continue;
    // Park borders read as roads at country zoom.
    if (from === 'park' && original.type === 'line') continue;
    const layer: Layer = { ...original, paint: { ...original.paint }, layout: { ...original.layout } };
    const paint = layer.paint!;
    // The sprite patterns would bring the original colours back.
    delete paint['fill-pattern'];
    if (layer.type === 'background') paint['background-color'] = c.land;
    else if (layer.type === 'symbol') {
      delete layer.layout!['icon-image'];
      Object.assign(paint, { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 1.4 });
    } else if (from === 'water') paint['fill-color'] = c.water;
    else if (from === 'waterway' && layer.type === 'line') paint['line-color'] = c.water;
    else if (['park', 'landcover', 'landuse'].includes(from) && layer.type === 'fill') {
      Object.assign(paint, { 'fill-color': c.green, 'fill-opacity': from === 'landuse' ? 0.35 : 0.8 });
      delete paint['fill-outline-color'];
    } else if (from === 'transportation' && layer.type === 'line') {
      const major = /motorway|trunk|primary|secondary/.test(layer.id);
      paint['line-color'] = layer.id.includes('casing') ? c.casing : major ? c.major : c.road;
    } else if (from === 'transportation' && layer.type === 'fill') paint['fill-color'] = c.road;
    layers.push(layer);
  }
  return { ...input, layers: layers as unknown as StyleSpecification['layers'] };
}
