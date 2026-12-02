import type { VectorStyle } from "@artish-io/cesium-vector-tiles"

/** Label languages to switch between; "" shows each place's local name. */
export const LANGUAGES: Record<string, string> = {
  Local: "",
  English: "en",
  German: "de",
  French: "fr",
  Spanish: "es",
  Japanese: "ja",
  Russian: "ru",
}

const ENGLISH = JSON.stringify(["get", "name:en"])
const CHOSEN = ["get", ["concat", "name:", ["global-state", "lang"]]]

function rewrite(value: unknown): unknown {
  if (JSON.stringify(value) === ENGLISH) return CHOSEN
  if (Array.isArray(value)) return value.map(rewrite)
  return value
}

/**
 * Makes a style's label language a `global-state` value: every
 * `["get", "name:en"]` reads `name:<lang>` instead, so changing `lang` only
 * refreshes the labels. Styles that don't read `name:en` are unchanged.
 */
export function withLanguageState(
  style: VectorStyle,
  lang: string,
): VectorStyle {
  return {
    ...style,
    state: { ...style.state, lang: { default: lang } },
    layers: style.layers.map((layer) => {
      if (layer.type !== "symbol" || !layer.layout?.["text-field"]) return layer
      return {
        ...layer,
        layout: {
          ...layer.layout,
          "text-field": rewrite(layer.layout["text-field"]) as never,
        },
      }
    }),
  }
}
