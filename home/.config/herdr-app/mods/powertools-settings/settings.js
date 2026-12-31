// Embedded in Power Tools Settings. A standalone Agent Usage installation
// wraps these same controls in its own dialog. Neither starts a collector.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, settings, theme } from "herdr";
import * as C from "./controls.js";
import { segmented } from "./settings-ui.js";
import { subscriptionSettings } from "./settings-subscriptions.js";
import { collectionSettings } from "./settings-collection.js";
import ForecastSettings from "./settings-forecast.js";
import ModelSettings from "./settings-models.js";
import { usesOtherRules } from "./usage-agents.js";

const tabs = [["subscriptions", "Subscriptions"], ["collection", "Collection"], ["models", "Models"], ["forecast", "Forecast"]];

export default class UsageSettings {
  init(p, cx, handle = null) {
    this.overlay = p.overlay;
    this.usageOverlay = p.usageOverlay;
    this.tab = tabs.some(([id]) => id === p.tab) ? p.tab : "subscriptions";
    this.setup = ["claude", "pi", "devcontainers"].includes(p.setup) ? p.setup : null;
    this.guide = this.tab === "subscriptions" && p.setup === "statusline";
    this.handle = handle ?? cx.focus_handle();
    if (!handle) this.handle.focus();
    this.models = new ModelSettings();
    this.models.init();
    if (this.tab === "models" && usesOtherRules(p.agent) && typeof p.model === "string" && p.model) {
      this.models.openModel(p.agent, p.model, cx);
    }
  }

  select(tab, cx) {
    this.tab = tab;
    this.guide = false;
    this.setup = null;
    this.linking = null;
    this.naming = null;
    this.handle.focus();
    cx.notify();
  }

  back(cx) {
    if (this.tab === "forecast" && this.forecast?.day != null) this.forecast.cancel(cx);
    else if (this.asks()) this.forecast.asking = false;
    else if (this.guide) this.guide = false;
    else if (this.linking) this.linking = null;
    else if (this.setup) this.setup = null;
    else if (this.naming) this.naming = null;
    else return false;
    this.handle.focus();
    cx.notify();
    return true;
  }

  // Whether Escape goes back a step before it closes the dialog. "devcontainers" only puts that
  // section first in Collection: there is no page to leave.
  hasStep() { return this.asks() || Boolean(this.naming) || (this.setup !== "devcontainers" && this.pageId() !== this.tab); }

  // The question on the Forecast page. It is no page of its own: the list stays under it.
  asks() { return this.tab === "forecast" && Boolean(this.forecast?.asks()); }

  pageId() {
    if (this.tab === "forecast" && this.forecast?.day != null) return "forecast-edit";
    return this.linking ? "link" : this.guide ? "statusline" : this.setup || this.tab;
  }

  tabs(t) {
    return segmented(t, "usage-tab", tabs, this.tab, (id, cx) => this.select(id, cx));
  }

  content(t, cx) {
    if (this.tab === "forecast") {
      if (this.helpers?.forecast === false) return C.message(t, "Update Agent Usage to customize forecast hours.");
      this.forecast ??= new ForecastSettings(this.handle);
      return this.forecast.render(t);
    }
    return this.tab === "models" ? this.models.render(t)
      : this.tab === "collection" ? collectionSettings(t, this.setup, this.helpers) : subscriptionSettings(this, t, cx);
  }

  render(cx) {
    const t = theme();
    const height = (globalThis.window?.viewport_size?.().height ?? 900) / (settings()?.zoom || 1);
    const close = () => closeOverlay(this.overlay);
    return v_flex().id("usage-settings").w_full().h(Math.min(806, Math.max(1, height * 0.85 - 2))).min_h(0)
      .bg(t.popover).text_color(t.foreground).text_size(13).track_focus(this.handle).tab_index(0).tab_stop(false)
      // Herdr binds Escape to overlay.close in every dialog, and a binding runs before
      // on_key_down: taking that command is what keeps the dialog open.
      .when(this.hasStep(), el => el.on_action("overlay.close", (_e, cx) => {
        cx.stop_propagation();
        this.back(cx);
      }))
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (!this.back(cx)) close();
      })
      .child(h_flex().flex_none().px(22).pt(16).pb(14).gap(12).items_center().flex_wrap()
        .child(div().flex_1().min_w(165).text_size(16).font_semibold().child("Agent Usage settings"))
        .child(this.tabs(t))
        .child(C.icon(t, "close-usage-settings", C.chrome("x"), "Close", close, { place: "close" })))
      .child(div().id("usage-tab-body-" + this.pageId()).flex_1().min_h(0).overflow_y_scrollbar()
        .child(v_flex().px(22).pt(4).pb(24).child(this.content(t, cx))));
  }
}
