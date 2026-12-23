// A small, deterministic PDF layout engine for the report: one fixed page
// grid, standard Helvetica, compact tables that repeat their header on every
// page, and multi-column flow for narrow tables. Nothing here reads data or
// the clock; the same calls always produce the same pages.

import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb, type RGB } from "pdf-lib";

// US Letter, points.
const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 28;
const MARGIN_TOP = 30;
const MARGIN_BOTTOM = 34;
export const CONTENT_W = PAGE_W - MARGIN_X * 2;

const BODY = 6.8;
const ROW_H = 8.6;
const HEAD_SIZE = 6.3;
const HEAD_H = 9.4;
const PAD = 2.2;

const INK = rgb(0.1, 0.12, 0.11);
const MUTED = rgb(0.42, 0.47, 0.44);
const ACCENT = rgb(0.18, 0.33, 0.25);
const RULE = rgb(0.78, 0.82, 0.8);
const HEAD_FILL = rgb(0.9, 0.93, 0.91);
const ZEBRA = rgb(0.965, 0.973, 0.968);
const GROUP_FILL = rgb(0.93, 0.95, 0.94);
const TOTAL_FILL = rgb(0.88, 0.92, 0.9);
export const RED = rgb(0.72, 0.16, 0.16);
export const GREEN = rgb(0.1, 0.45, 0.2);

export type Align = "left" | "right" | "center";

export type Column = {
  label: string;
  /** Relative width; the table's columns share its full width by weight. */
  w: number;
  align?: Align;
};

export type RowStyle = "normal" | "group" | "subtotal" | "total" | "note";

export type Row = {
  cells: string[];
  style?: RowStyle;
  /** Per-cell colour, by column index. */
  colors?: (RGB | undefined)[];
};

export type TableSpec = {
  columns: Column[];
  rows: Row[];
  /** Shown above the table, and again (with "cont.") after a page break. */
  title?: string;
  /** Flow rows into this many side-by-side columns (for narrow tables). */
  flow?: number;
  /** Text for an empty table, which still shows its header. */
  empty?: string;
};

export type Kpi = { label: string; value: string; sub?: string; color?: RGB };

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);

/**
 * Categorical colours, in a fixed order checked for colour-blind separation.
 * Give each thing its slot by identity (a card, a component), never by rank.
 */
export const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"].map(hex);
/** One-hue ramp for magnitude (heat maps), light to dark. */
const SEQ = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"].map(hex);
/** Diverging poles: gains and losses. */
export const UP = hex("#257de0");
export const DOWN = hex("#ec4647");
const WHITE = rgb(1, 1, 1);

/** One series of a column chart; series sharing a `stack` stack up. */
export type ChartSeries = { label: string; color: RGB; values: number[]; stack?: string };

export type ChartPanel =
  | {
      kind: "columns";
      title: string;
      labels: string[];
      series: ChartSeries[];
      format: (v: number) => string;
      /** Columns drawn faint (months still in progress). */
      faded?: boolean[];
      /** A dashed level across the plot, such as the average. */
      reference?: { value: number; label: string };
    }
  | {
      kind: "line";
      title: string;
      /** `t` from 0 (left) to 1 (right). */
      points: { t: number; v: number }[];
      ticks: { t: number; label: string }[];
      color: RGB;
      format: (v: number) => string;
      /** Include zero in the scale (for running totals); else fit the data. */
      zero?: boolean;
    }
  | {
      kind: "hbars";
      title: string;
      items: { label: string; value: number; note?: string }[];
      color: RGB;
      format: (v: number) => string;
    }
  | {
      kind: "donut";
      title: string;
      items: { label: string; value: number; color: RGB }[];
      format: (v: number) => string;
      /** Big figure in the hole, with a small caption. */
      center?: { value: string; label: string };
    }
  | {
      kind: "meters";
      title: string;
      /** Progress toward `max`; past it the overflow shows in red. */
      items: { label: string; value: number; max: number; note?: string }[];
      color: RGB;
      format: (v: number) => string;
    }
  | {
      kind: "diverge";
      title: string;
      /** Bars left (negative, red) or right (positive, blue) of a centre line. */
      items: { label: string; value: number; note?: string }[];
      format: (v: number) => string;
    }
  | {
      kind: "heat";
      title: string;
      rows: string[];
      cols: string[];
      /** values[row][col]; null is no data. */
      values: (number | null)[][];
      format: (v: number) => string;
    }
  | {
      kind: "timeline";
      title: string;
      /** Spans on a shared time axis; `start` and `end` from 0 to 1. */
      items: { label: string; start: number; end: number; note?: string; color: RGB }[];
      ticks: { t: number; label: string }[];
      /** A dashed marker, such as today. */
      marker?: { t: number; label: string };
    };

const AXIS = 5.3;
const GRID = rgb(0.88, 0.9, 0.89);
const HBAR_ROW = 9.6;
const HEAT_ROW = 9;
const TRACK = rgb(0.93, 0.94, 0.94);

/** About four round steps covering lo..hi, always including 0. */
function niceTicks(lo: number, hi: number): number[] {
  const min = Math.min(0, lo);
  const max = Math.max(0, hi);
  const span = max - min || 1;
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 0.001; v += step) out.push(Math.round(v * 1e6) / 1e6);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

// WinAnsi (the standard fonts' encoding) beyond Latin-1.
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
const REPLACE: Record<string, string> = { "−": "-", "→": "->", "←": "<-", "×": "x", "≈": "~", "✓": "Y" };

/** Text the standard fonts can draw: anything else becomes "?". */
export function clean(s: string): string {
  let out = "";
  for (const ch of s.replace(/[\r\n\t]+/g, " ")) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(ch)) out += ch;
    else out += REPLACE[ch] ?? "?";
  }
  return out;
}

export class ReportDoc {
  private pdf!: PDFDocument;
  private font!: PDFFont;
  private bold!: PDFFont;
  private page!: PDFPage;
  private y = 0;
  /** First page of each section, for the contents line. */
  readonly sectionPages: { title: string; page: number }[] = [];
  private contentsAt: { page: PDFPage; y: number; lines: number } | null = null;
  private pending: { num: number; title: string; subtitle?: string } | null = null;

  static async create(meta: { title: string; subject: string; created: Date }): Promise<ReportDoc> {
    const d = new ReportDoc();
    d.pdf = await PDFDocument.create();
    d.font = await d.pdf.embedFont(StandardFonts.Helvetica);
    d.bold = await d.pdf.embedFont(StandardFonts.HelveticaBold);
    d.pdf.setTitle(meta.title);
    d.pdf.setSubject(meta.subject);
    d.pdf.setCreator("Finance dashboard");
    d.pdf.setProducer("Finance dashboard report");
    d.pdf.setCreationDate(meta.created);
    d.pdf.setModificationDate(meta.created);
    d.newPage();
    return d;
  }

  get pageCount(): number {
    return this.pdf.getPageCount();
  }

  private newPage() {
    this.page = this.pdf.addPage([PAGE_W, PAGE_H]);
    this.y = PAGE_H - MARGIN_TOP;
  }

  private room(): number {
    return this.y - MARGIN_BOTTOM;
  }

  /** Starts a new page unless `h` points still fit on this one. */
  private ensure(h: number) {
    if (this.room() < h) this.newPage();
  }

  width(text: string, size = BODY, bold = false): number {
    return (bold ? this.bold : this.font).widthOfTextAtSize(clean(text), size);
  }

  /** `text` shortened with "…" to fit `max` points. */
  private fit(text: string, max: number, size: number, bold: boolean): string {
    const s = clean(text);
    const f = bold ? this.bold : this.font;
    if (f.widthOfTextAtSize(s, size) <= max) return s;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (f.widthOfTextAtSize(s.slice(0, mid) + "…", size) <= max) lo = mid;
      else hi = mid - 1;
    }
    return lo > 0 ? s.slice(0, lo).trimEnd() + "…" : "";
  }

  private text(
    s: string,
    x: number,
    baseline: number,
    o: { size?: number; bold?: boolean; color?: RGB; align?: Align; width?: number; page?: PDFPage } = {}
  ) {
    const size = o.size ?? BODY;
    const bold = o.bold ?? false;
    const t = o.width != null ? this.fit(s, o.width, size, bold) : clean(s);
    if (!t) return;
    const w = (bold ? this.bold : this.font).widthOfTextAtSize(t, size);
    const dx = o.align === "right" && o.width != null ? o.width - w : o.align === "center" && o.width != null ? (o.width - w) / 2 : 0;
    (o.page ?? this.page).drawText(t, { x: x + dx, y: baseline, size, font: bold ? this.bold : this.font, color: o.color ?? INK });
  }

  private rect(x: number, top: number, w: number, h: number, color: RGB) {
    this.page.drawRectangle({ x, y: top - h, width: w, height: h, color });
  }

  private hline(x: number, y: number, w: number, color = RULE, thickness = 0.5) {
    this.page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness, color });
  }

  /** Wrapped lines of `text` within `max` points. */
  private wrap(text: string, max: number, size: number): string[] {
    const words = clean(text).split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = "";
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (this.font.widthOfTextAtSize(next, size) <= max || !line) line = next;
      else {
        lines.push(line);
        line = w;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  // ─── Blocks ────────────────────────────────────────────────────────────

  /** Title block on page one, with room kept for the contents line. */
  titleBlock(title: string, lines: string[], contentsCount: number) {
    this.text(title, MARGIN_X, this.y - 14, { size: 15, bold: true, color: ACCENT });
    this.y -= 19;
    for (const l of lines) {
      this.text(l, MARGIN_X, this.y - 8, { size: 7.4, color: MUTED });
      this.y -= 9.5;
    }
    // Contents: three entries per line, filled in once page numbers are known.
    const rows = Math.ceil(contentsCount / 3);
    this.y -= 3;
    this.contentsAt = { page: this.page, y: this.y, lines: rows };
    this.y -= rows * 8.6 + 4;
    this.hline(MARGIN_X, this.y, CONTENT_W, ACCENT, 0.9);
    this.y -= 6;
  }

  /**
   * Section heading. It's drawn with the section's first block, so it always
   * lands on the same page as what follows it.
   */
  section(num: number, title: string, subtitle?: string) {
    this.pending = { num, title, subtitle };
  }

  /** Room for a block of `h` points (and a pending heading above it). */
  private begin(h: number) {
    if (!this.pending) {
      this.ensure(h);
      return;
    }
    const { num, title, subtitle } = this.pending;
    this.pending = null;
    const gap = this.y < PAGE_H - MARGIN_TOP - 1 ? 7 : 0;
    if (this.room() < gap + 16 + h) this.newPage();
    else this.y -= gap;
    this.sectionPages.push({ title: `${num}. ${title}`, page: this.pageCount });
    this.text(`${num}. ${title}`, MARGIN_X, this.y - 10, { size: 9.6, bold: true, color: ACCENT });
    if (subtitle) {
      this.text(subtitle, MARGIN_X, this.y - 10, { size: 6.8, color: MUTED, align: "right", width: CONTENT_W });
    }
    this.y -= 13;
    this.hline(MARGIN_X, this.y, CONTENT_W, ACCENT, 0.7);
    this.y -= 3;
  }

  /** Small explanatory text, wrapped. */
  note(text: string, color = MUTED) {
    const size = 6.3;
    const lines = this.wrap(text, CONTENT_W, size);
    for (const l of lines) {
      this.begin(8);
      this.text(l, MARGIN_X, this.y - 6.5, { size, color });
      this.y -= 7.8;
    }
    this.y -= 1.5;
  }

  /** A grid of headline figures. */
  kpis(items: Kpi[], cols = 5) {
    const cellH = 25;
    const gap = 4;
    const w = (CONTENT_W - gap * (cols - 1)) / cols;
    for (let i = 0; i < items.length; i += cols) {
      this.begin(cellH + 3);
      items.slice(i, i + cols).forEach((k, j) => {
        const x = MARGIN_X + j * (w + gap);
        this.rect(x, this.y, w, cellH, ZEBRA);
        this.page.drawRectangle({ x, y: this.y - cellH, width: 1.4, height: cellH, color: ACCENT });
        this.text(k.label, x + 5, this.y - 7.5, { size: 5.9, color: MUTED, width: w - 8 });
        this.text(k.value, x + 5, this.y - 16.5, { size: 9.4, bold: true, color: k.color ?? INK, width: w - 8 });
        if (k.sub) this.text(k.sub, x + 5, this.y - 22.6, { size: 5.6, color: MUTED, width: w - 8 });
      });
      this.y -= cellH + 3;
    }
    this.y -= 1;
  }

  private columnXs(columns: Column[], x: number, width: number): { x: number; w: number }[] {
    const total = columns.reduce((s, c) => s + c.w, 0);
    let at = x;
    return columns.map((c) => {
      const w = (c.w / total) * width;
      const out = { x: at, w };
      at += w;
      return out;
    });
  }

  private drawHeader(columns: Column[], xs: { x: number; w: number }[], x: number, width: number, top: number) {
    this.rect(x, top, width, HEAD_H, HEAD_FILL);
    columns.forEach((c, i) => {
      this.text(c.label, xs[i].x + PAD, top - HEAD_H + 3, {
        size: HEAD_SIZE,
        bold: true,
        color: MUTED,
        align: c.align ?? "left",
        width: xs[i].w - PAD * 2,
      });
    });
  }

  private drawRow(row: Row, index: number, columns: Column[], xs: { x: number; w: number }[], x: number, width: number, top: number) {
    const style = row.style ?? "normal";
    if (style === "group") this.rect(x, top, width, ROW_H, GROUP_FILL);
    else if (style === "total") this.rect(x, top, width, ROW_H, TOTAL_FILL);
    else if (style === "subtotal") this.hline(x, top - ROW_H, width, RULE, 0.5);
    else if (index % 2 === 1) this.rect(x, top, width, ROW_H, ZEBRA);
    const bold = style === "group" || style === "total" || style === "subtotal";
    const color = style === "note" ? MUTED : INK;
    if (style === "group" && row.cells.length === 1) {
      this.text(row.cells[0], x + PAD, top - ROW_H + 2.5, { bold: true, color: ACCENT, width: width - PAD * 2 });
      return;
    }
    columns.forEach((c, i) => {
      const cell = row.cells[i] ?? "";
      if (!cell) return;
      // Left-aligned text may run on into empty cells to its right.
      let w = xs[i].w;
      if ((c.align ?? "left") === "left") {
        for (let j = i + 1; j < columns.length && !row.cells[j]; j++) w += xs[j].w;
      }
      this.text(cell, xs[i].x + PAD, top - ROW_H + 2.5, {
        bold,
        color: row.colors?.[i] ?? (style === "group" ? ACCENT : color),
        align: c.align ?? "left",
        width: w - PAD * 2,
      });
    });
  }

  private drawTitle(title: string, x: number, width: number, cont: boolean) {
    this.text(cont ? `${title} (cont.)` : title, x, this.y - 7.5, { size: 7.2, bold: true, width });
    this.y -= 10;
  }

  /** A table across the full width, or flowed into `spec.flow` columns. */
  table(spec: TableSpec) {
    const rows: Row[] = spec.rows.length
      ? spec.rows
      : [{ cells: [spec.empty ?? "Nothing in this period."], style: "note" }];
    const n = Math.max(1, spec.flow ?? 1);
    const gap = 10;
    const colW = (CONTENT_W - gap * (n - 1)) / n;
    const titleH = spec.title ? 10 : 0;
    const emptyCols: Column[] = spec.rows.length ? spec.columns : [{ label: spec.columns.map((c) => c.label).join(" · "), w: 1 }];
    const columns = spec.rows.length ? spec.columns : emptyCols;

    // Group headings get repeated, marked "cont.", atop a column they run into.
    const grouped = rows.some((r) => r.style === "group");
    let group: string | null = null;
    let i = 0;
    let cont = false;
    while (i < rows.length) {
      // At least the header and three rows (or all of a short table) together.
      const want = titleH + HEAD_H + ROW_H * Math.min(3, rows.length - i);
      if (i === 0) this.begin(want);
      else if (this.room() < want) this.newPage();
      if (spec.title) this.drawTitle(spec.title, MARGIN_X, CONTENT_W, cont);
      const capacity = Math.max(1, Math.floor((this.room() - HEAD_H) / ROW_H) - (grouped ? 1 : 0));
      const remaining = rows.length - i;
      // Balance the last block across the columns rather than filling the first.
      const perCol = remaining <= capacity * n ? Math.ceil(remaining / n) : capacity;
      const top = this.y;
      let lowest = top;
      for (let c = 0; c < n && i < rows.length; c++) {
        const x = MARGIN_X + c * (colW + gap);
        const xs = this.columnXs(columns, x, colW);
        this.drawHeader(columns, xs, x, colW, top);
        let y = top - HEAD_H;
        if (group && rows[i].style !== "group") {
          this.drawRow({ cells: [`${group} (cont.)`], style: "group" }, 0, columns, xs, x, colW, y);
          y -= ROW_H;
        }
        for (let k = 0; k < perCol && i < rows.length; k++, i++) {
          // Don't leave a group heading alone at the foot of a column.
          if (rows[i].style === "group" && k === perCol - 1 && k > 0 && i + 1 < rows.length) break;
          this.drawRow(rows[i], k, columns, xs, x, colW, y);
          if (rows[i].style === "group") group = rows[i].cells[0];
          else if (rows[i].style === "total") group = null;
          y -= ROW_H;
        }
        lowest = Math.min(lowest, y);
      }
      this.y = lowest - 4;
      cont = true;
      if (i < rows.length) this.newPage();
    }
  }

  /**
   * Short tables side by side (each must fit on one page). `weights` share the
   * width. Falls back to one after another when they can't fit together.
   */
  sideBySide(specs: TableSpec[], weights?: number[]) {
    const gap = 12;
    const ws = weights ?? specs.map(() => 1);
    const total = ws.reduce((s, w) => s + w, 0);
    const avail = CONTENT_W - gap * (specs.length - 1);
    const heights = specs.map(
      (s) => (s.title ? 10 : 0) + HEAD_H + ROW_H * Math.max(1, s.rows.length) + 4
    );
    const maxH = Math.max(...heights);
    if (maxH > PAGE_H - MARGIN_TOP - MARGIN_BOTTOM) {
      for (const s of specs) this.table(s);
      return;
    }
    this.begin(maxH);
    const top = this.y;
    let x = MARGIN_X;
    specs.forEach((s, idx) => {
      const width = (ws[idx] / total) * avail;
      this.y = top;
      if (s.title) this.drawTitle(s.title, x, width, false);
      const rows: Row[] = s.rows.length ? s.rows : [{ cells: [s.empty ?? "Nothing to show."], style: "note" }];
      const cols = s.rows.length ? s.columns : [{ label: s.columns.map((c) => c.label).join(" · "), w: 1 }];
      const xs = this.columnXs(cols, x, width);
      this.drawHeader(cols, xs, x, width, this.y);
      let y = this.y - HEAD_H;
      rows.forEach((r, k) => {
        this.drawRow(r, k, cols, xs, x, width, y);
        y -= ROW_H;
      });
      x += width + gap;
    });
    this.y = top - maxH;
  }

  /**
   * Charts side by side, each with a small title. Column, line and donut
   * charts are `height` tall; the row-based kinds as tall as their rows need.
   */
  charts(panels: ChartPanel[], o: { height: number; weights?: number[] }) {
    const gap = 14;
    const ws = o.weights ?? panels.map(() => 1);
    const total = ws.reduce((a, b) => a + b, 0);
    const avail = CONTENT_W - gap * (panels.length - 1);
    const heightOf = (p: ChartPanel) => {
      switch (p.kind) {
        case "hbars":
        case "meters":
        case "diverge":
          return Math.max(1, p.items.length) * HBAR_ROW + 2;
        case "heat":
          return 10 + Math.max(1, p.rows.length) * HEAT_ROW + 2;
        case "timeline":
          return Math.max(1, p.items.length) * HBAR_ROW + 12;
        default:
          return o.height;
      }
    };
    const blockH = 10 + Math.max(...panels.map(heightOf)) + 6;
    this.begin(blockH);
    const top = this.y;
    let x = MARGIN_X;
    panels.forEach((p, i) => {
      const width = (ws[i] / total) * avail;
      this.y = top;
      this.drawTitle(p.title, x, width, false);
      const at = this.y;
      if (p.kind === "columns") this.columnChart(p, x, at, width, o.height);
      else if (p.kind === "line") this.lineChart(p, x, at, width, o.height);
      else if (p.kind === "hbars") this.barList(p, x, at, width);
      else if (p.kind === "donut") this.donut(p, x, at, width, o.height);
      else if (p.kind === "meters") this.meters(p, x, at, width);
      else if (p.kind === "diverge") this.diverge(p, x, at, width);
      else if (p.kind === "heat") this.heat(p, x, at, width);
      else this.timeline(p, x, at, width);
      x += width + gap;
    });
    this.y = top - blockH;
  }

  /** "Nothing to show" in a chart's place. */
  private emptyChart(x: number, top: number, text = "Nothing to show.") {
    this.text(text, x, top - 8, { size: 6.2, color: MUTED });
  }

  /** Y axis with gridlines; returns the plot's left edge and a value → y map. */
  private axis(ticks: number[], format: (v: number) => string, x: number, top: number, width: number, h: number) {
    const lo = ticks[0];
    const hi = ticks[ticks.length - 1];
    const labelW = Math.max(...ticks.map((t) => this.width(format(t), AXIS))) + 3;
    const left = x + labelW;
    const y = (v: number) => top - h + ((v - lo) / (hi - lo || 1)) * h;
    for (const t of ticks) {
      this.page.drawLine({ start: { x: left, y: y(t) }, end: { x: x + width, y: y(t) }, thickness: t === 0 ? 0.6 : 0.35, color: t === 0 ? RULE : GRID });
      this.text(format(t), x, y(t) - 1.8, { size: AXIS, color: MUTED, align: "right", width: labelW - 3 });
    }
    return { left, y };
  }

  /** A legend on one line: swatch and name per series. */
  private legend(items: { label: string; color: RGB }[], x: number, baseline: number, maxX: number) {
    let lx = x;
    for (const s of items) {
      const w = 7 + this.width(s.label, AXIS) + 9;
      if (lx + w > maxX + 9) break;
      this.page.drawRectangle({ x: lx, y: baseline - 0.3, width: 5, height: 5, color: s.color });
      this.text(s.label, lx + 7, baseline, { size: AXIS, color: MUTED });
      lx += w;
    }
  }

  private columnChart(p: Extract<ChartPanel, { kind: "columns" }>, x: number, top: number, width: number, height: number) {
    if (p.series.length > 1) this.legend(p.series, x, top - 5.2, x + width);
    const plotTop = top - 10;
    const plotH = height - 10 - 9;
    const stacks = [...new Set(p.series.map((s) => s.stack ?? s.label))];
    const highs: number[] = [p.reference?.value ?? 0];
    const lows: number[] = [0];
    p.labels.forEach((_, i) => {
      for (const st of stacks) {
        const vs = p.series.filter((s) => (s.stack ?? s.label) === st).map((s) => s.values[i] ?? 0);
        highs.push(vs.filter((v) => v > 0).reduce((a, b) => a + b, 0));
        lows.push(vs.filter((v) => v < 0).reduce((a, b) => a + b, 0));
      }
    });
    const ticks = niceTicks(Math.min(...lows), Math.max(...highs));
    const { left, y } = this.axis(ticks, p.format, x, plotTop, width, plotH);
    const n = Math.max(1, p.labels.length);
    const groupW = (x + width - left) / n;
    const barW = Math.min(16, (groupW * 0.74) / stacks.length);
    p.labels.forEach((label, i) => {
      const gx = left + i * groupW + (groupW - barW * stacks.length) / 2;
      stacks.forEach((st, k) => {
        let up = 0;
        let down = 0;
        for (const s of p.series.filter((s) => (s.stack ?? s.label) === st)) {
          const v = s.values[i] ?? 0;
          if (Math.abs(v) < 0.005) continue;
          const from = v > 0 ? up : down;
          const to = from + v;
          if (v > 0) up = to;
          else down = to;
          const y0 = y(Math.min(from, to));
          const y1 = y(Math.max(from, to));
          // A hairline of white between stacked pieces keeps them apart.
          this.page.drawRectangle({
            x: gx + k * barW + 0.5,
            y: y0,
            width: barW - 1,
            height: Math.max(0.4, y1 - y0),
            color: s.color,
            opacity: p.faded?.[i] ? 0.35 : 1,
            borderColor: WHITE,
            borderWidth: 0.4,
          });
        }
      });
      this.text(label, left + i * groupW, plotTop - plotH - 7, { size: AXIS, color: MUTED, align: "center", width: groupW });
    });
    if (p.reference) {
      const ry = y(p.reference.value);
      this.page.drawLine({ start: { x: left, y: ry }, end: { x: x + width, y: ry }, thickness: 0.7, color: INK, dashArray: [2, 1.6], opacity: 0.7 });
      const label = `${p.reference.label} ${p.format(p.reference.value)}`;
      const lw = this.width(label, AXIS);
      this.page.drawRectangle({ x: x + width - lw - 3, y: ry + 0.8, width: lw + 3, height: 6.4, color: WHITE, opacity: 0.85 });
      this.text(label, x + width - lw - 1.5, ry + 2.2, { size: AXIS, color: INK });
    }
  }

  private lineChart(p: Extract<ChartPanel, { kind: "line" }>, x: number, top: number, width: number, height: number) {
    const plotTop = top - 4;
    const plotH = height - 4 - 9;
    if (p.points.length < 2) {
      this.emptyChart(x, plotTop, "Not enough data yet.");
      return;
    }
    const vs = p.points.map((q) => q.v);
    let ticks: number[];
    if (p.zero) {
      ticks = niceTicks(Math.min(0, ...vs), Math.max(0, ...vs));
    } else {
      // Not from zero: net worth's moves are small next to its size.
      const lo = Math.min(...vs);
      const hi = Math.max(...vs);
      const span = hi - lo || Math.abs(hi) * 0.1 || 1;
      const raw = span / 3;
      const mag = 10 ** Math.floor(Math.log10(raw));
      const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= raw) ?? raw;
      ticks = [];
      for (let v = Math.floor(lo / step) * step; ticks.length < 12; v += step) {
        ticks.push(v);
        if (v >= hi) break;
      }
    }
    const { left, y } = this.axis(ticks, p.format, x, plotTop, width, plotH);
    const w = x + width - left;
    const px = (t: number) => left + t * w;
    // SVG paths are drawn from the plot's top-left corner, y pointing down.
    const sy = (v: number) => plotTop - y(v);
    const line = p.points.map((q, i) => `${i ? "L" : "M"}${(px(q.t) - left).toFixed(2)},${sy(q.v).toFixed(2)}`).join(" ");
    const base = sy(p.zero ? 0 : ticks[0]);
    const area = `${line} L${(px(p.points[p.points.length - 1].t) - left).toFixed(2)},${base.toFixed(2)} L${(px(p.points[0].t) - left).toFixed(2)},${base.toFixed(2)} Z`;
    this.page.drawSvgPath(area, { x: left, y: plotTop, color: p.color, opacity: 0.12, borderWidth: 0 });
    this.page.drawSvgPath(line, { x: left, y: plotTop, borderColor: p.color, borderWidth: 1.1 });
    for (const t of p.ticks) {
      this.text(t.label, px(t.t) - 20, plotTop - plotH - 7, { size: AXIS, color: MUTED, align: "center", width: 40 });
    }
    // Dots at the first and last values, the last one labelled.
    const first = p.points[0];
    const last = p.points[p.points.length - 1];
    for (const q of [first, last]) this.page.drawCircle({ x: px(q.t), y: y(q.v), size: 1.7, color: p.color, borderColor: WHITE, borderWidth: 0.6 });
    const label = p.format(last.v);
    const lw = this.width(label, AXIS, true);
    const right = px(last.t) + 4 + lw <= x + width;
    const lx = right ? px(last.t) + 4 : px(last.t) - 4 - lw;
    this.page.drawRectangle({ x: lx - 1, y: y(last.v) - 3, width: lw + 2, height: 6.6, color: WHITE, opacity: 0.85 });
    this.text(label, lx, y(last.v) - 1.8, { size: AXIS, bold: true, color: INK });
  }

  private barList(p: Extract<ChartPanel, { kind: "hbars" }>, x: number, top: number, width: number) {
    if (!p.items.length) return this.emptyChart(x, top);
    const labelW = width * 0.3;
    const valueW = width * 0.26;
    const barX = x + labelW;
    const barMax = width - labelW - valueW - 4;
    const max = Math.max(1e-9, ...p.items.map((it) => Math.abs(it.value)));
    p.items.forEach((it, i) => {
      const rowTop = top - i * HBAR_ROW;
      const base = rowTop - HBAR_ROW + 2.8;
      this.text(it.label, x, base, { size: 6.2, width: labelW - 4 });
      const w = (Math.max(0, it.value) / max) * barMax;
      this.page.drawRectangle({ x: barX, y: rowTop - HBAR_ROW + 2, width: Math.max(0.6, w), height: HBAR_ROW - 3.6, color: p.color });
      const label = it.note ? `${p.format(it.value)} · ${it.note}` : p.format(it.value);
      this.text(label, x + width - valueW, base, { size: 6.2, align: "right", width: valueW });
    });
  }

  private donut(p: Extract<ChartPanel, { kind: "donut" }>, x: number, top: number, width: number, height: number) {
    const items = p.items.filter((it) => it.value > 0.005);
    const total = items.reduce((s, it) => s + it.value, 0);
    if (!items.length || total <= 0) return this.emptyChart(x, top);
    const r = Math.min((height - 8) / 2, width * 0.22);
    const inner = r * 0.6;
    const cx = r + 1;
    const cy = r + 2;
    const pt = (rad: number, a: number) => `${(cx + rad * Math.sin(a)).toFixed(2)},${(cy - rad * Math.cos(a)).toFixed(2)}`;
    let a0 = 0;
    for (const it of items) {
      const sweep = Math.min((it.value / total) * Math.PI * 2, Math.PI * 2 - 0.0005);
      const a1 = a0 + sweep;
      const large = sweep > Math.PI ? 1 : 0;
      const path = `M${pt(r, a0)} A${r},${r} 0 ${large} 1 ${pt(r, a1)} L${pt(inner, a1)} A${inner},${inner} 0 ${large} 0 ${pt(inner, a0)} Z`;
      this.page.drawSvgPath(path, { x, y: top, color: it.color, borderColor: WHITE, borderWidth: 0.8 });
      a0 = a1;
    }
    if (p.center) {
      const cyAbs = top - cy;
      this.text(p.center.value, x + cx - inner, cyAbs - 1, { size: 7.4, bold: true, align: "center", width: inner * 2 });
      this.text(p.center.label, x + cx - inner, cyAbs - 7.5, { size: 5.2, color: MUTED, align: "center", width: inner * 2 });
    }
    // Legend with values beside the ring.
    const lx = x + 2 * r + 12;
    const lw = x + width - lx;
    const rowH = Math.min(HBAR_ROW, (2 * r + 4) / Math.max(1, items.length));
    items.forEach((it, i) => {
      const base = top - 4 - i * rowH - 4;
      this.page.drawRectangle({ x: lx, y: base - 0.3, width: 5, height: 5, color: it.color });
      this.text(it.label, lx + 8, base, { size: 6.2, width: lw * 0.5 - 8 });
      this.text(`${p.format(it.value)} · ${((it.value / total) * 100).toFixed(1)}%`, lx + lw * 0.5, base, { size: 6.2, align: "right", width: lw * 0.5 });
    });
  }

  private meters(p: Extract<ChartPanel, { kind: "meters" }>, x: number, top: number, width: number) {
    if (!p.items.length) return this.emptyChart(x, top);
    const labelW = width * 0.32;
    const valueW = width * 0.3;
    const barX = x + labelW;
    const barW = width - labelW - valueW - 4;
    p.items.forEach((it, i) => {
      const rowTop = top - i * HBAR_ROW;
      const base = rowTop - HBAR_ROW + 2.8;
      const by = rowTop - HBAR_ROW + 2;
      const bh = HBAR_ROW - 3.6;
      this.text(it.label, x, base, { size: 6.2, width: labelW - 4 });
      this.page.drawRectangle({ x: barX, y: by, width: barW, height: bh, color: TRACK });
      const frac = it.max > 0 ? Math.max(0, it.value) / it.max : 0;
      if (frac > 0) this.page.drawRectangle({ x: barX, y: by, width: Math.max(0.6, Math.min(1, frac) * barW), height: bh, color: p.color });
      if (frac > 1) {
        // Past the limit: the bar is full and the overrun shows as a red cap.
        const over = Math.min(0.35, (frac - 1) / frac);
        this.page.drawRectangle({ x: barX + barW * (1 - over), y: by, width: barW * over, height: bh, color: DOWN });
      }
      const label = `${p.format(it.value)} of ${p.format(it.max)}${it.note ? ` · ${it.note}` : ""}`;
      this.text(label, x + width - valueW, base, { size: 6.2, align: "right", width: valueW, color: frac > 1 ? RED : INK });
    });
  }

  private diverge(p: Extract<ChartPanel, { kind: "diverge" }>, x: number, top: number, width: number) {
    if (!p.items.length) return this.emptyChart(x, top);
    const labelW = width * 0.18;
    const valueW = width * 0.26;
    const plotX = x + labelW;
    const plotW = width - labelW - valueW - 4;
    const max = Math.max(1e-9, ...p.items.map((it) => Math.abs(it.value)));
    const mid = plotX + plotW / 2;
    const h = p.items.length * HBAR_ROW;
    this.page.drawLine({ start: { x: mid, y: top }, end: { x: mid, y: top - h }, thickness: 0.6, color: RULE });
    p.items.forEach((it, i) => {
      const rowTop = top - i * HBAR_ROW;
      const base = rowTop - HBAR_ROW + 2.8;
      this.text(it.label, x, base, { size: 6.2, width: labelW - 4 });
      const w = (Math.abs(it.value) / max) * (plotW / 2);
      this.page.drawRectangle({
        x: it.value >= 0 ? mid : mid - w,
        y: rowTop - HBAR_ROW + 2,
        width: Math.max(0.6, w),
        height: HBAR_ROW - 3.6,
        color: it.value >= 0 ? UP : DOWN,
      });
      const label = it.note ? `${p.format(it.value)} · ${it.note}` : p.format(it.value);
      this.text(label, x + width - valueW, base, { size: 6.2, align: "right", width: valueW, color: it.value < 0 ? RED : INK });
    });
  }

  private heat(p: Extract<ChartPanel, { kind: "heat" }>, x: number, top: number, width: number) {
    if (!p.rows.length || !p.cols.length) return this.emptyChart(x, top);
    const labelW = Math.min(width * 0.2, 80);
    const cellW = (width - labelW) / p.cols.length;
    const max = Math.max(1e-9, ...p.values.flat().filter((v): v is number => v != null && v > 0));
    p.cols.forEach((col, j) => {
      this.text(col, x + labelW + j * cellW, top - 7, { size: AXIS, color: MUTED, align: "center", width: cellW });
    });
    const gridTop = top - 10;
    p.rows.forEach((row, i) => {
      const ry = gridTop - i * HEAT_ROW;
      this.text(row, x, ry - HEAT_ROW + 2.6, { size: 6, width: labelW - 4 });
      p.cols.forEach((_, j) => {
        const v = p.values[i]?.[j] ?? null;
        const cx = x + labelW + j * cellW;
        if (v == null || Math.abs(v) < 0.5) {
          this.page.drawRectangle({ x: cx + 0.4, y: ry - HEAT_ROW + 0.4, width: cellW - 0.8, height: HEAT_ROW - 0.8, color: TRACK });
          return;
        }
        // Square root keeps the small months visible next to one huge one.
        const k = v > 0 ? Math.min(SEQ.length - 1, Math.floor(Math.sqrt(v / max) * SEQ.length)) : -1;
        const fill = k < 0 ? TRACK : SEQ[k];
        this.page.drawRectangle({ x: cx + 0.4, y: ry - HEAT_ROW + 0.4, width: cellW - 0.8, height: HEAT_ROW - 0.8, color: fill });
        this.text(p.format(v), cx, ry - HEAT_ROW + 2.6, { size: 5.2, align: "center", width: cellW, color: k >= 4 ? WHITE : v < 0 ? RED : INK });
      });
    });
  }

  private timeline(p: Extract<ChartPanel, { kind: "timeline" }>, x: number, top: number, width: number) {
    if (!p.items.length) return this.emptyChart(x, top);
    const labelW = width * 0.2;
    const noteW = width * 0.22;
    const plotX = x + labelW;
    const plotW = width - labelW - noteW - 4;
    const h = p.items.length * HBAR_ROW;
    const px = (t: number) => plotX + Math.max(0, Math.min(1, t)) * plotW;
    for (const t of p.ticks) {
      this.page.drawLine({ start: { x: px(t.t), y: top }, end: { x: px(t.t), y: top - h }, thickness: 0.35, color: GRID });
      if (p.marker && Math.abs(px(t.t) - px(p.marker.t)) < 26) continue;
      this.text(t.label, px(t.t) - 15, top - h - 7, { size: AXIS, color: MUTED, align: "center", width: 30 });
    }
    p.items.forEach((it, i) => {
      const rowTop = top - i * HBAR_ROW;
      const base = rowTop - HBAR_ROW + 2.8;
      this.text(it.label, x, base, { size: 6.2, width: labelW - 4 });
      const x0 = px(it.start);
      const x1 = px(it.end);
      this.page.drawRectangle({ x: x0, y: rowTop - HBAR_ROW + 2, width: Math.max(0.8, x1 - x0), height: HBAR_ROW - 3.6, color: it.color });
      if (it.note) this.text(it.note, x + width - noteW, base, { size: 6.2, align: "right", width: noteW });
    });
    if (p.marker) {
      const mx = px(p.marker.t);
      this.page.drawLine({ start: { x: mx, y: top + 1 }, end: { x: mx, y: top - h }, thickness: 0.8, color: INK, dashArray: [1.6, 1.4] });
      this.text(p.marker.label, mx - 20, top - h - 7, { size: AXIS, bold: true, align: "center", width: 40 });
    }
  }

  /** Short findings: a bold lead-in, then wrapped text. */
  bullets(items: { lead: string; text: string; color?: RGB }[], title?: string) {
    const size = 7;
    const lineH = 9;
    if (title) {
      this.begin(10 + lineH * 2);
      this.drawTitle(title, MARGIN_X, CONTENT_W, false);
    }
    for (const it of items) {
      const leadW = this.bold.widthOfTextAtSize(clean(it.lead) + " ", size);
      // First line runs after the lead-in; the rest use the full width.
      const words = clean(it.text).split(/\s+/).filter(Boolean);
      const lines: string[] = [];
      let line = "";
      let max = CONTENT_W - 8 - leadW;
      for (const w of words) {
        const next = line ? `${line} ${w}` : w;
        if (this.font.widthOfTextAtSize(next, size) <= max || !line) line = next;
        else {
          lines.push(line);
          line = w;
          max = CONTENT_W - 8;
        }
      }
      if (line) lines.push(line);
      this.begin(lines.length * lineH + 2);
      this.page.drawCircle({ x: MARGIN_X + 2.2, y: this.y - 5, size: 1.3, color: it.color ?? ACCENT });
      this.text(it.lead, MARGIN_X + 8, this.y - 7, { size, bold: true, color: it.color ?? INK });
      lines.forEach((l, k) => {
        this.text(l, MARGIN_X + 8 + (k === 0 ? leadW : 0), this.y - 7, { size });
        this.y -= lineH;
      });
      this.y -= 1.5;
    }
    this.y -= 2;
  }

  spacer(h = 4) {
    this.y -= h;
  }

  /** Footers on every page and the contents line; then the PDF bytes. */
  async finish(footer: string): Promise<Uint8Array> {
    const pages = this.pdf.getPages();
    pages.forEach((p, i) => {
      p.drawLine({
        start: { x: MARGIN_X, y: MARGIN_BOTTOM - 12 },
        end: { x: PAGE_W - MARGIN_X, y: MARGIN_BOTTOM - 12 },
        thickness: 0.4,
        color: RULE,
      });
      this.text(footer, MARGIN_X, MARGIN_BOTTOM - 20, { size: 5.8, color: MUTED, width: CONTENT_W - 60, page: p });
      this.text(`Page ${i + 1} of ${pages.length}`, PAGE_W - MARGIN_X - 60, MARGIN_BOTTOM - 20, {
        size: 5.8,
        color: MUTED,
        align: "right",
        width: 60,
        page: p,
      });
    });
    if (this.contentsAt) {
      const { page, y } = this.contentsAt;
      const w = CONTENT_W / 3;
      this.sectionPages.forEach((s, k) => {
        const col = k % 3;
        const row = Math.floor(k / 3);
        const x = MARGIN_X + col * w;
        const base = y - 7 - row * 8.6;
        const pageLabel = `p. ${s.page}`;
        const pw = this.font.widthOfTextAtSize(pageLabel, 6.6);
        this.text(s.title, x, base, { size: 6.6, width: w - pw - 12, page });
        this.text(pageLabel, x + w - pw - 8, base, { size: 6.6, color: MUTED, page });
      });
    }
    return this.pdf.save({ useObjectStreams: true });
  }
}
