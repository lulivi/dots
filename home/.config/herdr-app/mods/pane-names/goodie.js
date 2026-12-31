// The picture drawn instead of a pane's program icon, from `holiday-goodies`: { path, width, height }, else
// null for Herdr's own. An agent that has worked for an hour gets the coffee, before the day's goodie.
// The same file is in `tabs-names` and `pane-names`: keep the copies the same.

import { agents, shared } from "herdr";

const HOUR = 60 * 60 * 1000;

export function goodie(pane) {
  const on = shared("holiday-goodies"), icon = pane?.program?.icon;
  if (!on || !icon) return null;
  const since = pane.status === "working" ? agents().find(a => a.address === pane.terminal)?.since : null;
  const long = since != null && Date.now() - since >= HOUR;
  const picture = long && on.coffee?.icons[icon] ? on.coffee : on.day;
  return picture?.icons[icon] ? { path: picture.icons[icon], width: picture.width, height: on.height } : null;
}
