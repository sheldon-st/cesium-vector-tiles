/** Basemap styles and places to try. */

export interface StylePreset {
  label: string
  styleUrl: string
  /** Raster tiles without labels to compare against, where there are any. */
  raster?: string
}

/** Attribution for CARTO's raster tiles; vector styles carry their own. */
export const CARTO_CREDIT = "© OpenStreetMap contributors © CARTO"

function carto(label: string, gl: string, raster: string): StylePreset {
  return {
    label,
    styleUrl: `https://basemaps.cartocdn.com/gl/${gl}-gl-style/style.json`,
    raster: `https://{s}.basemaps.cartocdn.com/${raster}/{z}/{x}/{y}@2x.png`,
  }
}

/**
 * OpenFreeMap: tiles in the OpenMapTiles schema and styles for them, served
 * without an API key. A different schema and style family from CARTO's, so
 * these exercise other parts of the renderer.
 */
function openFreeMap(label: string, name: string): StylePreset {
  return {
    label: `${label} (OpenFreeMap)`,
    styleUrl: `https://tiles.openfreemap.org/styles/${name}`,
  }
}

export const STYLES: Record<string, StylePreset> = {
  positron: carto("Positron", "positron", "light_nolabels"),
  voyager: carto("Voyager", "voyager", "rastertiles/voyager_nolabels"),
  "dark-matter": carto("Dark Matter", "dark-matter", "dark_nolabels"),
  "ofm-liberty": openFreeMap("Liberty", "liberty"),
  "ofm-bright": openFreeMap("Bright", "bright"),
}

const CARTO_KEY = (
  import.meta.env.VITE_CARTO_API_KEY as string | undefined
)?.trim()

/** True when raster CARTO tiles can be compared (they need an API key). */
export const HAS_CARTO_KEY = Boolean(CARTO_KEY)

/** Adds the optional CARTO key to CARTO URLs; other URLs pass through. */
export function withCartoKey(url: string): string {
  if (
    !CARTO_KEY ||
    !/^https:\/\/(?:[^/]+\.)?basemaps\.cartocdn\.com\//.test(url)
  )
    return url
  const separator = url.includes("?") ? "&" : "?"
  return `${url}${separator}key=${encodeURIComponent(CARTO_KEY)}`
}

/** Camera positions: longitude, latitude (degrees), height (m). */
export const PLACES: Record<string, [number, number, number]> = {
  World: [10, 25, 22_000_000],
  London: [-0.1, 51.51, 12_000],
  "New York": [-73.98, 40.75, 14_000],
  Tokyo: [139.76, 35.68, 16_000],
  Paris: [2.34, 48.86, 9_000],
  "Rio de Janeiro": [-43.2, -22.95, 30_000],
  "Bay Area": [-122.3, 37.75, 120_000],
  Alps: [8.2, 46.4, 400_000],
  "Fiji (antimeridian)": [179.9, -17.5, 900_000],
}
