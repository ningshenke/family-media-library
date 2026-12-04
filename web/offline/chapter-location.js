"use strict";

function publicationFormat(format) {
  return format === "epub" || format === "kindle";
}
function displayPageIndex(page, order) {
  const index = order?.indexOf(page) ?? -1;
  return index < 0 ? page : index;
}
function chapterValue(page, offset = 0) {
  return offset ? page + "@" + offset : String(page);
}
function chapterPosition(value) {
  const [page, offset = 0] = value.split("@").map(Number);
  return { page, offset };
}
function chapterAt(toc, network, page, offset = 0, illustrated = false) {
  if(illustrated) toc = [...toc].sort((a,b)=>a.page-b.page);
  if (network) return toc.find((ch) => ch.page === page);
  let left = 0,
    right = toc.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2),
      ch = toc[mid];
    if (ch.page < page || (ch.page === page && (ch.offset || 0) <= offset))
      left = mid + 1;
    else right = mid;
  }
  return toc[left - 1];
}
function readingToc(detail) {
  return detail.txtLayout?.chapters ?? (detail.publicationToc?.length ? detail.publicationToc : detail.toc ?? []);
}
function downloadedToc(detail, plan) {
  const entries = readingToc(detail);
  if(detail.imagePublication) return entries;
  return entries.filter((ch, i) => {
    const next = entries[i + 1];
    return (
      ch.page < plan.first + plan.count &&
      (!next ||
        next.page > plan.first ||
        (next.page === plan.first && next.offset > 0))
    );
  });
}
