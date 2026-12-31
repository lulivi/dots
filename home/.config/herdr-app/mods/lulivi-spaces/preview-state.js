export class PreviewState {
  constructor(open, close) {
    this.open = open;
    this.close = close;
    this.current = null;
  }

  scheduleClose(cx) {
    const current = this.current;
    if (!current || current.eye || current.inside || current.pending) return;
    current.pending = true;
    cx.timer.after(350, () => {
      current.pending = false;
      if (this.current === current && !current.eye && !current.inside) {
        this.current = null;
        this.close(current.id);
      }
    });
  }

  eyeHover(address, hovered, at, cx) {
    if (!hovered) {
      if (this.current?.address === address) {
        this.current.eye = false;
        this.scheduleClose(cx);
      }
      return;
    }
    if (this.current?.address === address) {
      this.current.eye = true;
      return;
    }
    if (this.current) this.close(this.current.id);
    const id = this.open(address, at);
    this.current = { id, address, eye: true, inside: false, pending: false };
  }

  windowHover(id, inside, cx) {
    if (this.current?.id !== id) return;
    this.current.inside = inside;
    this.scheduleClose(cx);
  }

  closed(id) {
    if (this.current?.id === id) this.current = null;
  }
}
