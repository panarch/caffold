interface RowSize {
  key: string;
  estimate: number;
  joined: boolean;
}

// All coordinates here run down from the start of the ordered list. The
// scrollport (which has a bottom origin) is only read by the DOM adapter.
export class ConversationWindow {
  private rows: RowSize[] = [];
  private readonly indices = new Map<string, number>();
  // Sizes for unmounted keys are estimates until their next observation.
  private readonly measured = new Map<string, number>();
  private readonly starts: number[] = [];
  private gap = 0;
  private width = 0;
  private font = "";
  height = 0;

  reset(rows: RowSize[]) {
    this.rows = rows;
    this.indices.clear();
    for (const [index, row] of rows.entries()) this.indices.set(row.key, index);
    for (const key of this.measured.keys()) {
      if (!this.indices.has(key)) this.measured.delete(key);
    }
    this.starts.length = rows.length;
    this.reflow(0);
  }

  measure(
    width: number,
    gap: number,
    sizes: Iterable<[string, number]>,
    font = "",
  ) {
    if (width <= 0) return false;
    let from = this.rows.length;
    if (width !== this.width || gap !== this.gap || font !== this.font) {
      this.font = font;
      this.width = width;
      this.gap = gap;
      this.measured.clear();
      from = 0;
    }
    for (const [key, height] of sizes) {
      const index = this.indices.get(key);
      if (
        index === undefined ||
        !(height > 0) ||
        this.measured.get(key) === height
      )
        continue;
      this.measured.set(key, height);
      from = Math.min(from, index);
    }
    if (from === this.rows.length) return false;
    this.reflow(from);
    return true;
  }

  anchorAt(y: number) {
    if (!this.rows.length) return null;
    const index = this.indexAt(y);
    return { key: this.rows[index].key, offset: this.starts[index] - y };
  }

  offset(key: string) {
    const index = this.indices.get(key);
    return index === undefined ? undefined : this.starts[index];
  }

  // Advance by screens from the bottom origin. This leaves one to two
  // screens of overscan without replacing rows on every small wheel step.
  range(top: number, viewport: number, keep: Iterable<string> = []) {
    const distance = this.height - top - viewport;
    const page = viewport > 0 ? Math.floor(distance / viewport) : 0;
    const bottom = this.height - Math.max(0, page - 1) * viewport;
    const first = this.indexAt(bottom - 4 * viewport);
    const last = this.indexAt(bottom);
    const indices: number[] = [];
    for (let i = first; i <= last && i < this.rows.length; i++) indices.push(i);
    // When a single retained key swaps ends, Lit can move its DOM through
    // a detached fragment and lose native focus or selection. Keep the
    // adjacent keys as well so it stays in place inside its own run.
    const extra = new Set<number>();
    for (const key of keep) {
      const i = this.indices.get(key);
      if (i === undefined) continue;
      for (
        let j = Math.max(i - 1, 0);
        j <= Math.min(i + 1, this.rows.length - 1);
        j++
      )
        if (j < first || j > last) extra.add(j);
    }
    if (extra.size) {
      indices.push(...extra);
      indices.sort((a, b) => a - b);
    }
    const start = indices[0];
    const end = indices.at(-1);
    return {
      indices,
      before: this.starts[start] ?? 0,
      after: end === undefined ? 0 : this.height - this.end(end),
    };
  }

  // Consecutive rows keep their CSS gap (including tight runs). An extra
  // mounted island already has one grid gap before it.
  skipped(previous: number, next: number) {
    return next === previous + 1
      ? null
      : this.starts[next] - this.end(previous) - this.gap;
  }

  private indexAt(y: number) {
    let low = 0;
    let high = this.rows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.starts[mid] <= y) low = mid + 1;
      else high = mid;
    }
    return Math.max(0, low - 1);
  }

  private end(index: number) {
    const row = this.rows[index];
    return this.starts[index] + (this.measured.get(row.key) ?? row.estimate);
  }

  private reflow(from: number) {
    for (let i = from; i < this.rows.length; i++) {
      this.starts[i] =
        i === 0 ? 0 : this.end(i - 1) + (this.rows[i].joined ? 0 : this.gap);
    }
    this.height = this.rows.length ? this.end(this.rows.length - 1) : 0;
  }
}
