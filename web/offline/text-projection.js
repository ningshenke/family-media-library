"use strict";

// A screen stops at the measured line break. Bound requests as well, since
// corrections can remove every visible character from consecutive pages.
const textScreenPages=64;
let textNotePages=textScreenPages;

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
  return selectedTextRange(article,raw,page,sel.getRangeAt(0));
}

function selectedTextRange(article,raw,page,range) {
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

// Selection handles may span multiple storage pages in one phone screen.
// Keep one editable note, with local offsets for painting each fragment.
function joinedSelection(range,blocks) {
  const parts=[];
  for(const {block,raw,page} of blocks){
    if(!range.intersectsNode(block))continue;
    const slice=document.createRange();
    slice.selectNodeContents(block);
    const first=block.contains(range.startContainer), last=block.contains(range.endContainer);
    if(first)slice.setStart(range.startContainer,range.startOffset);
    if(last)slice.setEnd(range.endContainer,range.endOffset);
    const part=selectedTextRange(block,raw,page,slice);
    if(!part && (first || last))continue;
    const chars=Array.from(raw);
    const offset=first ? part.offset : 0;
    const endOffset=last ? part.endOffset : chars.length;
    if(offset>=endOffset || (parts.length && parts.at(-1).page+1!==page))return {crossPage:true};
    parts.push({page,offset,endOffset,quote:chars.slice(offset,endOffset).join("")});
  }
  if(parts.length<2)return parts[0] || null;
  const {page,offset}=parts[0];
  const quote=parts.map(p=>p.quote).join("");
  return {page,offset,endOffset:offset+Array.from(quote).length,quote,parts};
}

function notePart(item,page) {
  return item.parts ? item.parts.find(part=>part.page===page) : item.page===page ? item : null;
}

async function refreshNotePages(item,currentPage,reload) {
  const pages=(item.parts || [item]).map(part=>part.page);
  const tasks=pages.filter(p=>p!==currentPage && bookNavigator.previewPage(p))
    .map(p=>bookNavigator.refreshPreview(p));
  if(pages.includes(currentPage) || !tasks.length)tasks.push(reload());
  await Promise.all(tasks);
}

// Split existing text nodes so search and speech retain their enclosing focus mark.
function paintTextNotes(article, raw, projection, annotations, marker, page) {
  if (!annotations.length) return;
  const body = Array.from(raw);
  const notes = annotations.filter(item => {
    const part=notePart(item,page);
    return part && body.slice(part.offset,part.endOffset).join("")===part.quote;
  });
  if (!notes.length) return;
  const changes = new Map();
  function boundary(at) {
    if (!changes.has(at)) changes.set(at, {add:[], remove:[]});
    return changes.get(at);
  }
  for (const note of notes) {
    const part=notePart(note,page);
    const start = projection.view(part.offset);
    const end = projection.view(part.endOffset,true);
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
