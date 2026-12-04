"use strict";

// Markers in the sanitized EPUB count non-whitespace Unicode scalars. DOM Range
// endpoints count UTF-16 units in individual nodes. Keep the original text for
// each run so a personal correction never becomes a new persistent location.
class EditionText {
  constructor(doc) {
    this.doc = doc;
    this.runs = [];
    this.marked = [];
    this.nodes = new WeakMap();
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let raw = 0,
      compact = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode,
        original = node.data;
      if (!original.length) continue;
      const marker = node.previousSibling;
      const indexed =
        marker?.nodeType === Node.COMMENT_NODE && /^rs:\d+$/.test(marker.data);
      if (
        !indexed &&
        (/\P{White_Space}/u.test(original) ||
          node.parentElement?.closest("style"))
      )
        continue;
      if (indexed) compact = Number(marker.data.slice(3));
      const run = {
        node,
        original,
        raw,
        shown: raw,
        compact,
        index: this.runs.length,
      };
      this.runs.push(run);
      this.nodes.set(node, run);
      if (indexed) {
        this.marked.push(run);
        compact += scalarCount(original);
      }
      raw += original.length;
    }
    this.raw = this.runs.map((r) => r.original).join("");
    this.compactLength = compact;
    this.visible = this.runs;
    this.coordinates = textCoordinates([]);
  }

  // Look up the full UTF-16 interval of a single original non-whitespace scalar.
  character(compact) {
    if (compact < 0 || compact >= this.compactLength || !this.marked.length)
      return null;
    const run = this.marked[lastAt(this.marked, compact, (r) => r.compact)];
    let count = run.compact,
      unit = run.raw;
    for (const ch of run.original) {
      if (/\P{White_Space}/u.test(ch) && count++ === compact)
        return [unit, unit + ch.length];
      unit += ch.length;
    }
    return null;
  }

  originalInterval(compact, quote) {
    const size = scalarCount(quote);
    if (!size) return null;
    const first = this.character(compact),
      last = this.character(compact + size - 1);
    if (!first || !last) return null;
    const leading = quote.match(/^\p{White_Space}*/u)[0];
    const trailing = quote.match(/\p{White_Space}*$/u)[0];
    const start = first[0] - leading.length,
      end = last[1] + trailing.length;
    if (start < 0 || end > this.raw.length) return null;
    const original = this.raw.slice(start, end);
    if (
      !original.startsWith(leading) ||
      !original.endsWith(trailing) ||
      squashEditionText(original) !== squashEditionText(quote)
    )
      return null;
    return { start, end };
  }

  indexedInterval(chars, start, item) {
    if (chars.slice(item.offset, item.endOffset).join("") !== item.quote)
      return null;
    const before = chars.slice(0, item.offset).join("");
    const compact = start + scalarCount(before);
    if (scalarCount(item.quote))
      return this.originalInterval(compact, item.quote);
    // An indexed block break may have no matching whitespace in the DOM.
    const gap = this.gap(compact);
    const prefix = before.match(/\p{White_Space}*$/u)[0];
    const suffix = chars
      .slice(item.endOffset)
      .join("")
      .match(/^\p{White_Space}*/u)[0];
    return this.raw.slice(gap.start, gap.end) === prefix + item.quote + suffix
      ? { start: gap.start + prefix.length, end: gap.end - suffix.length }
      : null;
  }

  gap(compact) {
    return {
      start: this.character(compact - 1)?.[1] ?? 0,
      end: this.character(compact)?.[0] ?? this.raw.length,
    };
  }

  async apply(view, section) {
    const items = view.state.corrections?.items || [];
    const edits = [];
    let skipped = 0,
      previousEnd = 0,
      chars,
      page;
    for (const item of items) {
      if (
        !section ||
        item.page < section.firstPage ||
        item.page >= section.firstPage + section.starts.length
      )
        continue;
      if (page !== item.page) {
        const text = await indexedText(view, item.page);
        page = item.page;
        chars = Array.from(text);
      }
      const span = this.indexedInterval(
        chars,
        section.starts[page - section.firstPage],
        item,
      );
      if (!span || span.start < previousEnd) {
        skipped++;
        continue;
      }
      edits.push({ ...span, replacement: item.replacement });
      previousEnd = span.end;
    }
    const changes = new Map(),
      spans = [];
    let shift = 0;
    for (const { start, end, replacement } of edits) {
      const first = lastAt(this.runs, start, (r) => r.raw),
        last = lastAt(this.runs, end - 1, (r) => r.raw);
      const weight = scalarCount(this.raw.slice(start, end)),
        chars = Array.from(replacement);
      let consumed = 0,
        written = 0;
      for (let i = first; i <= last; i++) {
        const run = this.runs[i],
          from = Math.max(0, start - run.raw),
          to = Math.min(run.original.length, end - run.raw);
        consumed += weight
          ? scalarCount(run.original.slice(from, to))
          : to - from;
        const next = Math.round(
          (chars.length * consumed) / (weight || end - start),
        );
        if (!changes.has(i)) changes.set(i, []);
        changes
          .get(i)
          .push({ from, to, text: chars.slice(written, next).join("") });
        written = next;
      }
      spans.push({
        offset: start,
        endOffset: end,
        view: start + shift,
        end: start + shift + replacement.length,
      });
      shift += replacement.length - (end - start);
    }
    this.coordinates = textCoordinates(spans);
    this.visible = [];
    let shown = 0;
    for (const run of this.runs) {
      const changed = changes.get(run.index);
      let text = run.original;
      if (changed) {
        let from = 0;
        const parts = [];
        for (const part of changed) {
          parts.push(text.slice(from, part.from), part.text);
          from = part.to;
        }
        text = parts.join("") + text.slice(from);
      }
      if (run.node.data !== text) run.node.data = text;
      run.shown = shown;
      shown += text.length;
      if (text.length) this.visible.push(run);
    }
    return skipped;
  }

  displayRange(start, end) {
    if (!this.visible.length) return null;
    const left = this.coordinates.view(start),
      right = this.coordinates.view(end, true);
    const a = this.visible[lastAt(this.visible, left, (r) => r.shown)];
    const b =
      right === left
        ? a
        : this.visible[lastAt(this.visible, right - 1, (r) => r.shown)];
    const range = this.doc.createRange();
    range.setStart(a.node, left - a.shown);
    range.setEnd(b.node, right - b.shown);
    return range;
  }

  rawPoint(node, offset, end = false) {
    const run = this.nodes.get(node);
    let shown;
    if (run) shown = run.shown + offset;
    else {
      if (!this.runs.length || !this.doc.body.contains(node)) return null;
      // Browser selection may end at an element/child boundary instead of a text node.
      const point = this.doc.createRange();
      point.setStart(node, offset);
      point.collapse(true);
      let lo = 0,
        hi = this.visible.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1,
          r = this.visible[mid];
        if (point.comparePoint(r.node, r.node.length) < 0) lo = mid + 1;
        else hi = mid;
      }
      const next = this.visible[lo];
      shown =
        next?.shown ??
        (this.visible.at(-1)?.shown || 0) +
          (this.visible.at(-1)?.node.length || 0);
      if (next && point.comparePoint(next.node, next.node.length) === 0)
        shown += next.node.length;
    }
    return this.coordinates.source(shown, end);
  }

  compactAt(raw) {
    if (raw == null || !this.runs.length) return null;
    const run = this.runs[lastAt(this.runs, raw, (r) => r.raw)];
    return run.compact + scalarCount(run.original.slice(0, raw - run.raw));
  }
}
const squashEditionText = (text) => text.replace(/\p{White_Space}/gu, "");
