// A secret: small extras on the mascots of the tab row and the pane headers, on their days. The layout's
// headless copy puts the day's goodie on and takes it off again. Opened as an overlay, the mod flips the
// switch of Power Tools Settings, says so in a notification and closes.

import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, notify, props, readTextFile, setShared, shared, writeTextFile } from "herdr";
import { COFFEE, goodieOf } from "./goodies.js";
import { MASCOTS, mascot } from "./mascots.js";

// What is on, for `goodie.js` in `tabs-names` and `pane-names`: { height, day, coffee }, or null while off.
// `coffee` and `day` (null on a plain day) are { id, width, icons: { <a program's icon>: <the picture> } }.
const WORN = "holiday-goodies";
// The person's, from Power Tools Settings: the switch is `holiday_goodies`, on unless false, and the birthday "MM-DD".
const FEATURES = "powertools.features";
const BIRTHDAY = "holiday-goodies.birthday";
const enabled = () => (shared(FEATURES) ?? {}).holiday_goodies !== false;
const choices = () => `${enabled()} ${shared(BIRTHDAY) ?? ""}`;
const CHECK = 10 * 60 * 1000;
// A picture's height, in px at zoom 1. Herdr's icons there are 14: a mascot is smaller under a hat.
const HEIGHT = 16;

async function dressUp(id, art, day) {
  const icons = {};
  for (const key of MASCOTS) {
    const icon = `icons/${key}.svg`, dressed = `holiday-goodies/${id}/${key}.svg`;
    const bare = mascot(await readTextFile(`${appHome()}/${icon}`), key);
    if (!bare) continue;
    const svg = art.draw(bare, day), path = `${appHome()}/${dressed}`, old = await readTextFile(path);
    if (old !== svg) await writeTextFile(path, svg, old);
    icons[icon] = dressed;
  }
  return { id, width: Math.round(HEIGHT * art.width / 24 * 10) / 10, icons };
}

// Makes what is on match the time and the person's choices. `fresh`: also when the right one is on, since
// an update can change the drawings.
async function settle(fresh) {
  const worn = shared(WORN) ?? null;
  if (!enabled()) {
    if (worn) setShared(WORN, null);
    return;
  }
  const found = goodieOf(new Date(), shared(BIRTHDAY)), goodie = found?.goodie ?? null;
  const id = goodie && (goodie.daily ? `${goodie.id}-${found.day}` : goodie.id);
  if (!fresh && worn?.coffee && id === (worn.day?.id ?? null)) return;
  // The pictures first: they are drawn as soon as the shared value changes.
  const coffee = await dressUp(COFFEE.id, COFFEE.art);
  setShared(WORN, { height: HEIGHT, day: goodie && await dressUp(id, goodie.art, found.day), coffee });
}

// Flips the switch, and gives the notification that says so. The headless copy does the rest.
function flip() {
  const on = !enabled();
  setShared(FEATURES, { ...shared(FEATURES), holiday_goodies: on });
  if (!on) return { title: "Goodies are off", body: "Open this again to bring them back." };
  const goodie = goodieOf(new Date(), shared(BIRTHDAY))?.goodie;
  return { title: goodie?.hello ?? "Goodies are on", body: goodie ? "Goodies are on." : "Nothing today. Look again another day." };
}

export default class HolidayGoodies extends View {
  init(_props, cx) {
    if (checking()) return;
    const overlay = props()?.overlay;
    if (overlay) {
      cx.spawn(async cx => {
        await cx.sleep(0);
        notify(flip());
        closeOverlay(overlay);
      });
      return;
    }
    this.seen = choices();
    this.follow(cx, true);
    cx.timer.every(CHECK, cx => this.follow(cx));
  }

  // One settle() at a time. What changes during one is taken by another right after it. Nobody asked for
  // it here, so a failure is only logged, and the next check tries again.
  follow(cx, fresh = false) {
    this.due = true;
    this.fresh ||= fresh;
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async cx => {
      await cx.sleep(0);
      while (this.due) {
        const fresh = this.fresh;
        this.due = this.fresh = false;
        try { await settle(fresh); } catch (error) { console.log(`holiday-goodies: ${error?.message ?? error}`); }
      }
      this.busy = false;
    });
  }

  render(cx) {
    // Reading the choices here makes Herdr draw this copy again when they change.
    const now = choices();
    if (this.seen !== undefined && now !== this.seen) {
      this.seen = now;
      this.follow(cx);
    }
    return div();
  }
}
