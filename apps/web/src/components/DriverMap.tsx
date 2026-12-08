import { LngLatBounds, Map as GlMap, Marker, setWorkerUrl, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { useEffect, useRef, useState } from 'react';
import { journalStyle } from '../lib/mapStyle';

setWorkerUrl(workerUrl);

export interface MapPoint {
  id: string;
  lat: number;
  lng: number;
  label: string;
  kind: 'driver' | 'place';
}

/** Free vector tiles of OpenStreetMap, with no key and no sign-up. */
const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const GHANA: [number, number] = [-1.2, 7.9];
// Closer than this, open country is a blank sheet with no town to place the dot by.
const CLOSEST = 9;

const isDark = () => {
  const chosen = document.documentElement.dataset.theme;
  return chosen ? chosen === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
};

function pin(point: MapPoint): HTMLElement {
  const box = document.createElement('span');
  box.className = `f2m-pin f2m-pin-${point.kind}`;
  const name = document.createElement('span');
  // textContent: a driver's name is never read as markup.
  name.textContent = point.label;
  box.append(name);
  return box;
}

interface Drawn {
  map: GlMap;
  markers: Map<string, Marker>;
  /** Which set of dots the view was last fitted to. */
  framed: string;
  gone: boolean;
}

function place(drawn: Drawn, points: MapPoint[]) {
  const { map, markers } = drawn;
  const live = new Set(points.map((p) => p.id));
  for (const [id, marker] of markers) {
    if (live.has(id)) continue;
    marker.remove();
    markers.delete(id);
  }
  const bounds = new LngLatBounds();
  for (const p of points) {
    bounds.extend([p.lng, p.lat]);
    const marker = markers.get(p.id);
    if (marker) marker.setLngLat([p.lng, p.lat]);
    else markers.set(p.id, new Marker({ element: pin(p) }).setLngLat([p.lng, p.lat]).addTo(map));
  }
  const which = [...live].sort().join();
  // Reframe for a new set of dots, or when one has driven out of sight; otherwise leave the person's own view alone.
  if (which !== drawn.framed || points.some((p) => !map.getBounds().contains([p.lng, p.lat]))) {
    drawn.framed = which;
    // Extra room below: the map credit sits there until the map is first moved.
    map.fitBounds(bounds, { padding: { top: 36, left: 44, right: 44, bottom: 104 }, maxZoom: CLOSEST, duration: 0 });
  }
}

/**
 * A dot for each driver and saved place. Loaded on its own (React.lazy), so
 * nobody pays for it in data until a map is asked for.
 */
export default function DriverMap({ points, label, failed, twoFingers }: { points: MapPoint[]; label: string; failed: string; twoFingers: string }) {
  const box = useRef<HTMLDivElement>(null);
  // A map and its own dots travel together, so a rebuilt map never inherits dead ones.
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    let made: Drawn | null = null;
    let gone = false;
    fetch(STYLE_URL)
      .then((res) => {
        if (!res.ok) throw new Error('style');
        return res.json() as Promise<StyleSpecification>;
      })
      .then((style) => {
        if (gone) return;
        // Throws on a phone that cannot draw it (no WebGL).
        const map = new GlMap({
          container: box.current!,
          style: journalStyle(style, isDark()),
          center: GHANA,
          zoom: 5,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
          // One finger scrolls the page past the map; two move it.
          cooperativeGestures: true,
          locale: {
            'CooperativeGesturesHandler.MobileHelpText': twoFingers,
          },
        });
        map.touchZoomRotate.disableRotation();
        made = { map, markers: new Map(), framed: '', gone: false };
        setDrawn(made);
      })
      .catch(() => {
        if (!gone) setBroken(true);
      });
    return () => {
      gone = true;
      if (made) {
        made.gone = true;
        made.map.remove();
      }
      setDrawn(null);
    };
  }, [twoFingers]);

  useEffect(() => {
    if (!drawn || drawn.gone || points.length === 0) return;
    try {
      place(drawn, points);
    } catch {
      setBroken(true);
    }
  }, [drawn, points]);

  if (broken) {
    return (
      <p role="status" className="text-subhead text-[var(--label-secondary)]">
        {failed}
      </p>
    );
  }
  return <div ref={box} className="f2m-map h-64 w-full" role="region" aria-label={label} />;
}
