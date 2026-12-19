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

// Split existing text nodes so search and speech retain their enclosing focus mark.
function paintTextNotes(article, raw, projection, annotations, marker) {
  if (!annotations.length) return;
  const body = Array.from(raw);
  const notes = annotations.filter(item =>
    body.slice(item.offset,item.endOffset).join("") === item.quote);
  if (!notes.length) return;
  const changes = new Map();
  function boundary(at) {
    if (!changes.has(at)) changes.set(at, {add:[], remove:[]});
    return changes.get(at);
  }
  for (const note of notes) {
    const start = projection.view(note.offset);
    const end = projection.view(note.endOffset,true);
    if (end <= start) continue;
    boundary(start).add.push(note);
    boundary(end).remove.push(note);
  }
  const positions = Array.from(changes.keys()).sort((a,b) => a-b);
  const active = new Set();
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let index = 0, base = 0;
  for (const node of nodes) {
    const chars = Array.from(node.data);
    const end = base + chars.length;
    const pieces = document.createDocumentFragment();
    let at = base;
    while (at < end) {
      if (positions[index] === at) {
        const event = changes.get(at);
        for (const item of event.remove) active.delete(item);
        for (const item of event.add) active.add(item);
        index++;
      }
      const next = Math.min(end, positions[index] ?? end);
      const text = chars.slice(at-base, next-base).join("");
      if (active.size) {
        const item = active.values().next().value;
        pieces.append(marker(item,text));
      } else pieces.append(document.createTextNode(text));
      at = next;
    }
    node.replaceWith(pieces);
    base = end;
  }
}
