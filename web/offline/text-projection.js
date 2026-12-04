"use strict";

// Offsets count Unicode scalar values. A selection inside replacement text refers
// to the entire original span. At a hidden span the selection edge chooses its side.
function textProjection(raw, items, page) {
  const rules = items?.filter(item => item.page === page) || [];
  if (!rules.length) return {text:raw, view:at=>at, source:at=>at};
  const chars = Array.from(raw), spans = [], parts = [];
  let source = 0, view = 0;
  for (const rule of rules) {
    const {offset, endOffset, quote, replacement} = rule;
    if (offset < source || endOffset <= offset || endOffset > chars.length ||
        chars.slice(offset,endOffset).join("") !== quote) continue;
    parts.push(chars.slice(source,offset).join(""), replacement);
    view += offset-source;
    const end = view + Array.from(replacement).length;
    spans.push({offset, endOffset, view, end});
    view = end;
    source = endOffset;
  }
  parts.push(chars.slice(source).join(""));
  return {text:parts.join(""), ...textCoordinates(spans)};
}
function textCoordinates(spans) {
  return {
    view(at, end = false) {
      let shift = 0;
      for (const span of spans) {
        if (at <= span.offset) break;
        if (at < span.endOffset) return end ? span.end : span.view;
        shift = span.end-span.endOffset;
      }
      return at+shift;
    },
    source(at, end = false) {
      let shift = 0;
      for (const span of spans) {
        if (at < span.view || (end && at === span.view)) break;
        if (at < span.end) return end ? span.endOffset : span.offset;
        shift = span.endOffset-span.end;
      }
      return at+shift;
    },
  };
}
function originalSelection(article, raw, page) {
  const sel = getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!article.contains(range.commonAncestorContainer) || !article.readerProjection) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(article);
  prefix.setEnd(range.startContainer,range.startOffset);
  const start = Array.from(prefix.toString()).length;
  const length = Array.from(range.toString()).length;
  if (!length) return null;
  const offset = article.readerProjection.source(start);
  const endOffset = article.readerProjection.source(start+length,true);
  return {page,offset,endOffset,quote:Array.from(raw).slice(offset,endOffset).join("")};
}
