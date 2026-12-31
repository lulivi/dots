// Scale 1 draws one available preview pixel (or SVG unit) per logical pane pixel.
const STOPS = [0.05, 0.08, 0.1, 0.125, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 6, 8];
const DESCENDING = [...STOPS].reverse();
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const panLimit = (extent, viewport) => Math.max(0, (extent - viewport) / 2);

export function dimensions(kind, media) {
  if (kind === "svg") {
    const hasIntrinsicSize = Boolean(media.width > 0 && media.height > 0);
    return { width: hasIntrinsicSize ? media.width : 300, height: hasIntrinsicSize ? media.height : 150,
      hasIntrinsicSize, viewBox: Boolean(media.viewBox), basis: hasIntrinsicSize ? "svg" : "fit" };
  }
  if (kind === "pdf") return { width: media.width || 300, height: media.height || 150,
    hasIntrinsicSize: Boolean(media.width && media.height), basis: "rendered" };
  const width = media.displayWidth || media.width, height = media.displayHeight || media.height;
  const downsampled = Boolean(media.width && media.height && media.displayWidth && media.displayHeight
    && (media.displayWidth < media.width || media.displayHeight < media.height));
  return { width: width || 300, height: height || 150, sourceWidth: media.width || width || 300,
    sourceHeight: media.height || height || 150, hasIntrinsicSize: Boolean(width && height),
    downsampled, basis: downsampled ? "preview" : "image" };
}

export function layout(size, viewport, view = {}) {
  const vw = viewport.width, vh = viewport.height;
  const fit = Math.min(Math.max(1, vw - 24) / size.width, Math.max(1, vh - 24) / size.height, size.basis === "fit" ? Infinity : 1);
  const minScale = Math.min(fit, 0.1);
  const maxScale = Math.max(size.basis === "image" || size.basis === "fit" ? 8 : 4, fit * 4);
  const mode = view.mode ?? "fit", scale = mode === "fit" ? fit : clamp(view.scale, minScale, maxScale);
  const width = size.width * scale, height = size.height * scale;
  const maxPanX = panLimit(width, vw), maxPanY = panLimit(height, vh);
  const panX = mode === "fit" ? 0 : clamp(view.panX ?? 0, -maxPanX, maxPanX);
  const panY = mode === "fit" ? 0 : view.alignTop ? maxPanY : clamp(view.panY ?? 0, -maxPanY, maxPanY);
  return { size, vw, vh, mode, fit, minScale, maxScale, scale, width, height, maxPanX, maxPanY, panX, panY,
    left: (vw - width) / 2 + panX, top: (vh - height) / 2 + panY, canPan: width > vw + 0.5 || height > vh + 0.5 };
}

export function zoomAt(current, target, point) {
  const scale = clamp(target, current.minScale, current.maxScale);
  if (current.mode === "fit" && scale === current.scale) return { mode: "fit" };
  const ratio = scale / current.scale;
  // The same spot in the picture stays under the pointer until an edge reaches the frame.
  const rx = point ? point.x - current.vw / 2 : 0, ry = point ? point.y - current.vh / 2 : 0;
  const maxX = panLimit(current.size.width * scale, current.vw);
  return { mode: "custom", scale, panX: clamp(rx - (rx - current.panX) * ratio, -maxX, maxX),
    panY: clampPanY(current, ry - (ry - current.panY) * ratio, current.size.height * scale) };
}

export function stepScale(current, direction) {
  const unit = current.size.basis === "fit" ? current.fit : 1, value = current.scale / unit;
  let next = direction > 0 ? value * 1.25 : value / 1.25;
  if (value >= STOPS[0] && value <= DESCENDING[0]) {
    const stop = direction > 0 ? STOPS.find(stop => stop > value * 1.08) : DESCENDING.find(stop => stop < value / 1.08);
    if (stop !== undefined) next = stop;
  }
  return clamp(next * unit, current.minScale, current.maxScale);
}

export function doubleClick(current, point) {
  if (current.mode === "custom") return { mode: "fit" };
  const target = current.size.hasIntrinsicSize && current.fit < 0.75 ? 1
    : Math.max(current.size.hasIntrinsicSize ? 2 : 0, current.fit * 2);
  return zoomAt(current, target, point);
}

export function labels(current) {
  const { size, scale, fit, vw } = current, { width, height, basis } = size;
  const percent = 100 * (basis === "fit" ? scale / fit : scale);
  const pct = percent < 1 ? "<1%" : `${Math.round(percent)}%`;
  const pixels = `${width} × ${height}`;
  const detail = basis === "fit" ? "fit (SVG has no declared dimensions)"
    : basis === "svg" ? `SVG (${pixels} ${size.viewBox ? "viewBox" : "px"})`
    : basis === "rendered" ? `rendered page (${pixels} px)`
    : basis === "preview" ? `preview (${pixels} px, downsampled from ${size.sourceWidth} × ${size.sourceHeight} px)`
    : `image (${pixels} px)`;
  const beyond = scale > 1.005 && basis !== "fit" ? ` · magnified beyond ${basis === "svg" ? "rendered SVG" : basis} pixels` : "";
  const actual = !size.hasIntrinsicSize ? null
    : (basis === "preview" && vw >= 310) || (basis === "rendered" && vw >= 440) ? "1:1 preview" : "1:1";
  const resolution = basis === "preview" && vw >= 380 ? `Preview ${pixels}`
    : basis === "rendered" && vw >= 520 && size.hasIntrinsicSize ? `Rendered ${pixels}` : null;
  return { pct, tip: `${pct} of ${detail} · click to fit${beyond}`, actual, actualTip: `100% of ${detail}`,
    actualOn: current.mode === "custom" && Math.abs(scale - 1) <= 0.005, resolution };
}

// Position the current page relative to the frame centre. Unlike image pan,
// a scroll can carry the centre through the gap and onto another page.
const GAP = 14;
// A page with a neighbour can move to the middle of the gap on that side.
// At the ends of the document keep the usual single-image limits.
export function clampPanY(at, y, height = at.height) {
  const edge = panLimit(height, at.vh), gap = (height + GAP) / 2;
  return clamp(y, at.hasNext ? -gap : -edge, at.hasPrevious ? gap : edge);
}

export function pageLayout(media, page, viewport, view, flowY) {
  const tile = media.cache.get(page);
  const at = layout(dimensions("pdf", tile?.asset ? tile : media), viewport, view);
  at.hasPrevious = page > 1;
  at.hasNext = page < media.pages;
  const y = view?.mode === "custom" && !view.alignTop ? view.panY : at.panY;
  at.panY = clampPanY(at, flowY ?? y ?? 0);
  at.top = (at.vh - at.height) / 2 + at.panY;
  return at;
}

export function scrollPages(d, viewport, dx, dy) {
  const m = d.media;
  let page = m.page, at = pageLayout(m, page, viewport, d.mediaView, d.flowY);
  let y = at.panY + dy;
  const pending = d.pendingScroll;
  // A resize remeasures the current page with no vertical input. Keep any
  // movement waiting for the next page, bounded by the new viewport.
  if (dy) d.pendingScroll = null;
  else if (pending) pending.dy = clamp(pending.dy, -viewport.height, viewport.height);
  const direction = dy < 0 ? 1 : -1;
  while (-direction * y > (at.height + GAP) / 2) {
    const next = page + direction;
    if (next < 1 || next > m.pages) break;
    if (!m.cache.get(next)?.asset) {
      // Keep the edge on screen until the neighbour arrives.
      const limit = -direction * (at.height + GAP) / 2;
      if (!m.cache.get(next)?.failed) {
        const carried = pending?.page === next && pending.dy * dy > 0 ? pending.dy : 0;
        d.pendingScroll = { page: next, dy: clamp(carried + y - limit, -viewport.height, viewport.height) };
      }
      y = limit;
      break;
    }
    const before = at.height;
    page = next;
    at = pageLayout(m, page, viewport, d.mediaView);
    y += direction * ((before + at.height) / 2 + GAP);
  }
  y = clampPanY(at, y);
  if (page !== m.page) {
    Object.assign(m, m.cache.get(page), { page });
    d.page = page;
    d.thumbY = null;
  }
  d.flowY = y;
  if (at.mode === "custom") {
    d.mediaView = { mode: "custom", scale: at.scale,
      panX: clamp(at.panX + dx, -at.maxPanX, at.maxPanX), panY: y };
  }
}

export function visiblePages(d, viewport, current) {
  const m = d.media, top = current.top;
  const items = [{ page: m.page, at: current, top }];
  for (const dir of [-1, 1]) {
    let edge = dir < 0 ? top : top + current.height;
    for (let i = 1; i <= 12; i++) {
      const page = m.page + dir * i;
      if (page < 1 || page > m.pages) break;
      const at = pageLayout(m, page, viewport, d.mediaView);
      const y = dir < 0 ? edge - GAP - at.height : edge + GAP;
      items.push({ page, at, top: y });
      edge = dir < 0 ? y : y + at.height;
      if (dir < 0 ? y < 0 : edge > current.vh) break;
    }
  }
  return items;
}
