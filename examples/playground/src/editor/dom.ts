export type Child = Node | string | false | null | undefined

/**
 * Creates an element. `props` set properties when the element has them
 * (`value`, `checked`, `title`…), `on<event>` adds listeners, `class` sets
 * the class name, and anything else becomes an attribute.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue
    if (key === "class") element.className = String(value)
    else if (key.startsWith("on") && typeof value === "function")
      element.addEventListener(key.slice(2), value as EventListener)
    else if (key in element)
      (element as unknown as Record<string, unknown>)[key] = value
    else element.setAttribute(key, String(value))
  }
  for (const child of children) if (child) element.append(child)
  return element
}

/** A small icon-like button. */
export function iconButton(
  label: string,
  title: string,
  onclick: () => void,
): HTMLButtonElement {
  return h(
    "button",
    { type: "button", class: "icon", title, "aria-label": title, onclick },
    label,
  )
}

/** Whether a key event comes from somewhere the user is typing. */
export function isTyping(event: Event): boolean {
  const target = event.target
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest("input, textarea, select, .cm-editor") !== null)
  )
}
