"use strict";

// All boxes use the rotated, top-left viewport at scale 1. Stored text stays in its
// original Unicode coordinate system so an enhanced page can open old annotations.
const pdfPageRegions = (() => {
  const box = (x, y, r, b) => ({ x, y, r, b });
  const union = (a, c) =>
    box(
      Math.min(a.x, c.x),
      Math.min(a.y, c.y),
      Math.max(a.r, c.r),
      Math.max(a.b, c.b),
    );
  const overlaps = (a, c, gap = 0) =>
    a.x <= c.r + gap &&
    a.r + gap >= c.x &&
    a.y <= c.b + gap &&
    a.b + gap >= c.y;
  const area = (a) => Math.max(0, a.r - a.x) * Math.max(0, a.b - a.y);
  const clipped = (a, c) =>
    box(
      Math.max(a.x, c.x),
      Math.max(a.y, c.y),
      Math.min(a.r, c.r),
      Math.min(a.b, c.b),
    );
  const geometry = (m, x, y, r, b) => {
    const a = [m[0] * x, m[0] * r],
      d = [m[2] * y, m[2] * b],
      e = [m[1] * x, m[1] * r],
      f = [m[3] * y, m[3] * b];
    return box(
      Math.min(...a) + Math.min(...d) + m[4],
      Math.min(...e) + Math.min(...f) + m[5],
      Math.max(...a) + Math.max(...d) + m[4],
      Math.max(...e) + Math.max(...f) + m[5],
    );
  };
  const multiply = (a, b) => [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
  function textCells(content, viewport, text) {
    const units = Math.hypot(viewport.transform[0], viewport.transform[1]);
    const skip = (ch) => /[\s\u00ad-]/u.test(ch);
    let compact = "",
      cursor = 0,
      scalar = 0;
    // indexOf works in UTF-16; each unit maps back to a Unicode scalar offset.
    const offsets = [];
    for (const ch of text) {
      if (!skip(ch)) {
        compact += ch;
        for (let i = 0; i < ch.length; i++) offsets.push(scalar);
      }
      scalar++;
    }
    const cells = [];
    for (const item of content.items) {
      const str = item.str?.trim();
      if (!str) continue;
      const key = Array.from(str)
        .filter((ch) => !skip(ch))
        .join("");
      let at = null;
      if (key) {
        const local = compact
          .slice(cursor, cursor + key.length + 192)
          .indexOf(key);
        if (local >= 0) {
          at = offsets[cursor + local];
          cursor += local + key.length;
        }
      }
      const [x, y] = viewport.convertToViewportPoint(
        item.transform[4],
        item.transform[5],
      );
      const direction = multiply(viewport.transform, item.transform);
      if (
        Math.abs(direction[1]) > Math.abs(direction[0]) * 0.2 ||
        direction[0] <= 0
      )
        continue;
      const font = Math.max(1, item.height * units || 1);
      cells.push({
        ...box(x, y - font * 0.85, x + item.width * units, y + font * 0.2),
        base: y,
        font,
        str,
        at,
      });
    }
    return { cells, scalar };
  }
  function textRows(cells) {
    const sorted = cells.slice().sort((a, b) => a.base - b.base || a.x - b.x);
    const rows = [];
    for (const cell of sorted) {
      let row = rows.at(-1);
      if (
        !row ||
        Math.abs(row.base - cell.base) >
          Math.max(1, Math.min(row.font, cell.font) * 0.32)
      ) {
        row = { base: cell.base, font: cell.font, items: [] };
        rows.push(row);
      }
      row.items.push(cell);
    }
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      const parts = [];
      for (const c of row.items) {
        const last = parts.at(-1);
        if (!last || c.x - last.r > Math.max(4, row.font * 1.15)) {
          parts.push({ ...c });
          continue;
        }
        Object.assign(last, union(last, c));
        last.str += " " + c.str;
        if (last.at === null) last.at = c.at;
      }
      row.parts = parts;
      row.bounds = parts.reduce(union);
    }
    return rows;
  }
  function alignedTables(rows, W) {
    const tables = [];
    let group = [];
    function finishTable() {
      if (group.length >= 3) {
        const rect = group.map((r) => r.bounds).reduce(union);
        if (rect.r - rect.x > W * 0.16 && rect.b - rect.y > 18)
          tables.push({ ...rect, kind: "table" });
      }
      group = [];
    }
    for (const row of rows) {
      const prev = group.at(-1);
      if (row.parts.length < 3 || row.parts.length > 96) {
        finishTable();
        continue;
      }
      if (prev) {
        // Right-aligned numbers, left-aligned labels and centered headings may coexist.
        const aligned = row.parts.filter((a) =>
          prev.parts.some(
            (b) =>
              Math.min(
                Math.abs(b.x - a.x),
                Math.abs(b.r - a.r),
                Math.abs((a.x + a.r - b.x - b.r) / 2),
              ) < Math.max(3, row.font * 0.7),
          ),
        ).length;
        if (
          aligned < 3 ||
          row.base - prev.base > Math.max(prev.font, row.font) * 2.5
        )
          finishTable();
      }
      group.push(row);
    }
    finishTable();

    return tables;
  }
  function drawingMarks(operators, viewport, ops, cells, sheet) {
    const W = viewport.width,
      H = viewport.height;
    let matrix = viewport.transform.slice(),
      clip = sheet;
    const stack = [],
      marks = [],
      rules = [];
    const save = () => stack.push([matrix, clip]);
    const restore = () => {
      if (stack.length) [matrix, clip] = stack.pop();
    };
    const mark = (bounds, image = false) => {
      const a = clipped(bounds, clip),
        w = a.r - a.x,
        h = a.b - a.y;
      if (![w, h].every(Number.isFinite) || w < 0 || h < 0) return;
      if (!image && h < 2.3 && w > W * 0.12) {
        if (rules.length < 1024) rules.push(a);
        return;
      }
      if ((w < 1 && h < 1) || (area(a) > W * H * 0.78 && cells.length > 5))
        return;
      if ((w > 1 || h > 1) && marks.length < 20000) marks.push({ ...a, image });
    };
    for (let i = 0; i < operators.fnArray.length; i++) {
      const op = operators.fnArray[i],
        a = operators.argsArray[i] || [];
      if (
        op === ops.save ||
        op === ops.paintFormXObjectBegin ||
        op === ops.beginGroup
      ) {
        save();
        const m =
          op === ops.paintFormXObjectBegin
            ? a[0]
            : op === ops.beginGroup
              ? a[0]?.matrix
              : null;
        const bounds =
          op === ops.paintFormXObjectBegin
            ? a[1]
            : op === ops.beginGroup
              ? a[0]?.bbox
              : null;
        if (m) matrix = multiply(matrix, m);
        if (bounds) clip = clipped(clip, geometry(matrix, ...bounds));
      } else if (
        op === ops.restore ||
        op === ops.paintFormXObjectEnd ||
        op === ops.endGroup
      )
        restore();
      else if (op === ops.transform) matrix = multiply(matrix, a);
      else if (op === ops.constructPath && a[2] && a[0] !== ops.endPath)
        mark(geometry(matrix, ...a[2]));
      else if (
        op === ops.paintImageXObject ||
        op === ops.paintInlineImageXObject ||
        op === ops.paintImageMaskXObject
      )
        mark(geometry(matrix, 0, 0, 1, 1), true);
      else if (op === ops.paintImageXObjectRepeat) {
        for (
          let j = 0;
          j < a[3].length && j < 40000 && marks.length < 20000;
          j += 2
        )
          mark(
            geometry(
              multiply(matrix, [a[1], 0, 0, a[2], a[3][j], a[3][j + 1]]),
              0,
              0,
              1,
              1,
            ),
            true,
          );
      }
    }
    return { marks, rules };
  }
  function includeTableRules(tables, rules) {
    for (const t of tables) {
      for (const edge of ["y", "b"]) {
        const matching = rules.filter(
          (line) =>
            Math.abs(line.x - t.x) < 15 &&
            Math.abs(line.r - t.r) < 15 &&
            Math.abs(line.y - t[edge]) < 15 &&
            (edge === "y" ? line.y < t.y : line.y > t.b),
        );
        matching.sort(
          (a, b) => Math.abs(a.y - t[edge]) - Math.abs(b.y - t[edge]),
        );
        if (matching.length) Object.assign(t, union(t, matching[0]));
      }
    }
  }
  function ruledTables(rows, rules, H) {
    const tables = [];
    // Ruled two-column tables need evidence of aligned cells between the rules:
    // an underline beneath a caption or a page header alone is insufficient.
    const horizontals = rules.sort((a, b) => a.y - b.y).slice(0, 512);
    let budget = 300000;
    for (let i = 0; i < horizontals.length && budget > 0; i++) {
      const first = horizontals[i];
      for (const last of horizontals.slice(i + 1)) {
        if (last.y - first.y > H * 0.46) break;
        if (
          last.y - first.y < 12 ||
          Math.abs(first.x - last.x) > 5 ||
          Math.abs(first.r - last.r) > 5
        )
          continue;
        const inside = [];
        let caption = false;
        for (const row of rows) {
          if (--budget <= 0) return tables;
          if (row.base < first.y - 1) continue;
          if (row.base > last.y) break;
          budget -= row.parts.length;
          const parts = row.parts.filter(
            (c) => c.x >= first.x - 3 && c.r <= first.r + 3,
          );
          if (
            parts.some((c) =>
              /^(?:fig(?:ure)?\.?|table|图|表)\s*\d/iu.test(c.str),
            )
          ) {
            caption = true;
            break;
          }
          if (parts.length >= 2 && parts.length <= 96) inside.push({ parts });
        }
        if (caption) continue;
        if (
          inside.length < 2 ||
          !inside
            .slice(1)
            .some(
              (row, j) =>
                row.parts.filter(
                  (a) =>
                    a.x >= first.x - 3 &&
                    a.r <= first.r + 3 &&
                    inside[j].parts.some(
                      (b) =>
                        Math.min(Math.abs(b.x - a.x), Math.abs(b.r - a.r)) < 4,
                    ),
                ).length >= 2,
            )
        )
          continue;
        tables.push({ ...union(first, last), kind: "table" });
        break;
      }
    }
    return tables;
  }
  function drawings(marks) {
    // Combine touching drawing operations before applying a minimum illustration size.
    const clusters = [];
    for (const mark of marks.slice(0, 20000)) {
      let a = mark;
      for (let j = clusters.length - 1; j >= 0; j--) {
        const b = clusters[j];
        if (overlaps(a, b, 4)) {
          a = { ...union(a, b), image: a.image || b.image };
          clusters.splice(j, 1);
        }
      }
      if (clusters.length < 1200) clusters.push(a);
    }
    return clusters
      .filter((a) => a.r - a.x > 20 && a.b - a.y > 12)
      .map((a) => ({ ...a, kind: "figure" }));
  }
  function combineRegions(candidates, cells) {
    const regions = [];
    for (let a of candidates) {
      if (a.kind === "figure" && !a.image) {
        let coveredLines = 0;
        for (const c of cells) {
          if (
            c.str.length > 45 &&
            area(clipped(c, a)) > area(c) * 0.75 &&
            ++coveredLines >= 3
          )
            break;
        }
        if (coveredLines >= 3) continue;
      }
      for (let j = regions.length - 1; j >= 0; j--) {
        const b = regions[j];
        if (area(clipped(a, b)) > Math.min(area(a), area(b)) * 0.55) {
          a = {
            ...union(a, b),
            kind: a.kind === "table" || b.kind === "table" ? "table" : "figure",
          };
          regions.splice(j, 1);
        }
      }
      regions.push(a);
    }
    return regions;
  }
  return function pdfPageRegions(content, operators, viewport, ops, text) {
    if (content.items.length > 30000 || operators.fnArray.length > 200000)
      return [];
    const sheet = box(0, 0, viewport.width, viewport.height);
    const { cells, scalar } = textCells(content, viewport, text);
    const rows = textRows(cells);
    const { marks, rules } = drawingMarks(
      operators,
      viewport,
      ops,
      cells,
      sheet,
    );
    const tables = alignedTables(rows, viewport.width);
    includeTableRules(tables, rules);
    tables.push(...ruledTables(rows, rules, viewport.height));
    const regions = combineRegions([...tables, ...drawings(marks)], cells);
    const positioned = [];
    for (let rect of regions.slice(0, 60)) {
      const inside = cells.filter(
        (c) => c.at !== null && area(clipped(rect, c)) >= area(c) * 0.6,
      );
      const captions = cells.filter(
        (c) =>
          c.at !== null &&
          /^(?:fig(?:ure)?\.?|tab(?:le)?\.?|图|表)\s*[\d一二三四五六七八九十]/iu.test(
            c.str,
          ) &&
          c.r >= rect.x - 8 &&
          c.x <= rect.r + 8 &&
          c.y >= rect.b - 3 &&
          c.y < rect.b + 28,
      );
      const next = cells
        .filter(
          (c) =>
            c.at !== null &&
            c.x < rect.r + 4 &&
            c.r > rect.x - 4 &&
            c.y >= rect.b - 2,
        )
        .sort((a, b) => a.y - b.y);
      const anchor =
        rect.kind === "table" && inside.length
          ? Math.min(...inside.map((c) => c.at))
          : (captions[0]?.at ??
            (inside.length
              ? Math.min(...inside.map((c) => c.at))
              : (next[0]?.at ?? scalar)));
      const padded = clipped(
        box(rect.x - 2, rect.y - 2, rect.r + 2, rect.b + 2),
        sheet,
      );
      positioned.push({ kind: rect.kind, anchor, rect: padded });
    }
    return positioned.sort(
      (a, b) => a.anchor - b.anchor || a.rect.y - b.rect.y,
    );
  };
})();
