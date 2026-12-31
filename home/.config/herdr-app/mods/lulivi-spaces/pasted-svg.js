const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const badEntity = /&(?!(?:amp|lt|gt|apos|quot|#\d+|#x[0-9a-fA-F]+);)/;

// Read quoted attributes once. A duplicate makes the XML unreadable, and
// looking for xmlns in raw text could match part of an unrelated value.
function attributes(raw) {
  const values = new Map();
  const attr = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  let pos = 0;
  while (pos < raw.length) {
    attr.lastIndex = pos;
    const match = attr.exec(raw);
    if (!match) break;
    const [, name, double, single] = match;
    const value = double ?? single;
    if (values.has(name) || badEntity.test(value)) return null;
    values.set(name, value);
    pos = attr.lastIndex;
  }
  return /^\s*\/?$/.test(raw.slice(pos)) ? values : null;
}

// Accept a single, self-contained SVG. Check the original markup in order.
// Keep comments intact so removing one can never join fragments into a tag.
export function pastedSvg(input, limit = 512 * 1024) {
  if (input.length > limit) return null;
  const source = input.trim();
  if (/<(?:script|foreignObject|iframe|image|object|embed)\b|\son\w+\s*=|@import|url\((?!\s*#)/i.test(source)) return null;
  if (/\b(?:href|src)\s*=\s*["'](?!#)/i.test(source)) return null;

  const stack = [];
  let shape = false, root = -1, needsNamespace = false;
  const tag = /<(\/?)([\w:.-]+)((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/y;
  let pos = /^<\?xml\s[^?<>]*\?>/.exec(source)?.[0].length ?? 0;
  while (pos < source.length) {
    const start = source.indexOf("<", pos);
    if (start < 0) return null;
    const text = source.slice(pos, start);
    if ((!stack.length && text.trim()) || badEntity.test(text)) return null;
    if (source.startsWith("<!--", start)) {
      const end = source.indexOf("--", start + 4);
      if (end < 0 || source[end + 2] !== ">") return null;
      pos = end + 3;
      continue;
    }

    tag.lastIndex = start;
    const match = tag.exec(source);
    if (!match) return null;
    pos = tag.lastIndex;
    const [, closing, name, attrs] = match;
    if (closing) {
      if (attrs.trim() || stack.pop() !== name) return null;
      continue;
    }
    const values = attributes(attrs);
    if (!values) return null;
    if (!stack.length) {
      if (root !== -1 || name !== "svg") return null;
      root = start;
      needsNamespace = !values.has("xmlns");
      if (!needsNamespace && values.get("xmlns") !== SVG_NAMESPACE) return null;
    }
    if (!attrs.endsWith("/")) stack.push(name);
    if (name === "path" && values.get("d")?.trim()) shape = true;
    if (/^(rect|circle|ellipse|line|polyline|polygon|text|use)$/.test(name)) shape = true;
  }
  if (stack.length || !shape) return null;
  if (!needsNamespace) return source;
  const at = root + "<svg".length;
  return source.slice(0, at) + ` xmlns="${SVG_NAMESPACE}"` + source.slice(at);
}
