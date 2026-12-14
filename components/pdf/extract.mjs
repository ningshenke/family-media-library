// Only trusted PDF.js is executed. The parent supplies the document on stdin and limits time and memory.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const packageDir = new URL("./node_modules/pdfjs-dist/", import.meta.url);
console.log = (...args) => console.error(...args); // keep stdout exclusively for the index.
const { getDocument } = await import(
  new URL("legacy/build/pdf.mjs", packageDir)
);
const asset = (part) =>
  fileURLToPath(new URL(part + "/", packageDir)).replaceAll("\\", "/");
const cjk =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
function join(a, b) {
  if (!a || !b) return a + b;
  if (/[a-z]-$/i.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  const ends = Array.from(a).at(-1),
    starts = Array.from(b)[0];
  return (
    a +
    ((cjk.test(ends) && cjk.test(starts)) ||
    /[，。！？；：、）】》]/u.test(starts)
      ? ""
      : " ") +
    b
  );
}
function linesOf(items, styles, viewport) {
  const lines = [];
  let line;
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const t = item.transform,
      [x, y] = viewport.convertToViewportPoint(t[4], t[5]);
    const font = Math.max(1, item.height || Math.hypot(t[2], t[3]));
    const value = item.str.trim();
    if (!value) {
      if (item.hasEOL) line = null;
      continue;
    }
    if (
      !line ||
      Math.abs(y - line.y) > Math.max(2, Math.min(font, line.font) * 0.38) ||
      x < line.x - 2 ||
      x > line.right + font * 5
    ) {
      line = {
        x,
        y,
        right: x,
        width: viewport.width,
        height: viewport.height,
        font,
        text: "",
        mono: 0,
        length: 0,
      };
      lines.push(line);
    }
    const gap = x - line.right;
    if (line.text && gap > font * 0.15) line.text = join(line.text, value);
    else line.text += value;
    line.right = Math.max(line.right, x + item.width);
    line.length += value.length;
    if (
      /courier|mono|cmtt/i.test(styles[item.fontName]?.fontFamily || "") &&
      !cjk.test(value)
    )
      line.mono += value.length;
    if (item.hasEOL) line = null;
  }
  return lines;
}
const edge = (l) =>
  l.y / l.height < 0.09 ? "top" : l.y / l.height > 0.92 ? "bottom" : "";
const signature = (l) =>
  edge(l) +
  ":" +
  l.text.replace(/\d+/gu, "#").replace(/\s+/gu, "").slice(0, 180);
function reflow(lines, repeated) {
  const body = lines.filter((l) => !edge(l) || !repeated.has(signature(l)));
  const paragraphs = [];
  let prev;
  for (const line of body) {
    const code = line.mono > line.length * 0.65;
    const newParagraph =
      !prev ||
      code ||
      prev.mono > prev.length * 0.65 ||
      Math.abs(line.font - prev.font) > Math.max(1, prev.font * 0.18) ||
      line.x > prev.x + line.font * 0.7 ||
      line.y - prev.y > line.font * 1.8 ||
      line.y < prev.y - line.font ||
      /[。！？.!?：:]$/u.test(prev.text) ||
      prev.right < line.right - line.font * 3;
    if (newParagraph) paragraphs.push(line.text);
    else paragraphs[paragraphs.length - 1] = join(paragraphs.at(-1), line.text);
    prev = line;
  }
  return paragraphs.join("\n");
}
// First-page art is ephemeral. Never run the full text/index loop for a tile.
async function preview(doc) {
  const { createCanvas } = await import("@napi-rs/canvas");
  const page = await doc.getPage(1);
  const { width, height } = page.getViewport({ scale: 1 });
  const scale = Math.min(256 / width, 400 / height);
  if (!Number.isFinite(scale) || scale <= 0) throw Error("无效的图页尺寸");
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({
    canvasContext: canvas.getContext("2d"),
    viewport,
    background: "#ffffff",
    annotationMode: 0,
  }).promise;
  process.stdout.write(canvas.toBuffer("image/jpeg", 82));
}

async function main() {
  const thumbnail = process.argv[2] === "--preview";
  const bytes = new Uint8Array(readFileSync(0));
  const task = getDocument({
    data: bytes,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    cMapUrl: asset("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: asset("standard_fonts"),
    wasmUrl: asset("wasm"),
    verbosity: 0,
    ...(thumbnail && { maxImageSize: 16777216, canvasMaxAreaInBytes: 67108864 }),
  });
  const doc = await task.promise;
  try {
    if (doc.numPages > 10000) throw Error("PDF 超过一万页");
    if (thumbnail) return await preview(doc);
    const outline = [],
      todo = [...((await doc.getOutline()) || [])]
        .reverse()
        .map((item) => ({ item, depth: 0 }));
    while (todo.length && outline.length < 8192) {
      const { item, depth } = todo.pop();
      let dest =
        typeof item.dest === "string"
          ? await doc.getDestination(item.dest)
          : item.dest;
      if (Array.isArray(dest) && dest[0] != null) {
        let page;
        try {
          page = Number.isInteger(dest[0])
            ? dest[0]
            : await doc.getPageIndex(dest[0]);
        } catch {}
        if (page >= 0 && page < doc.numPages)
          outline.push({
            title: String(item.title || "")
              .trim()
              .slice(0, 240),
            page,
            depth,
          });
      }
      for (let j = item.items.length - 1; j >= 0; j--)
        todo.push({ item: item.items[j], depth: Math.min(depth + 1, 32) });
    }
    const seen = new Map(),
      pages = [];
    let chars = 0,
      totalLines = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n),
        content = await page.getTextContent();
      const lines = linesOf(
        content.items,
        content.styles,
        page.getViewport({ scale: 1 }),
      );
      totalLines += lines.length;
      chars += lines.reduce((sum, l) => sum + l.length, 0);
      if (chars > 12_000_000 || totalLines > 400000)
        throw Error("PDF 文字索引超过限制");
      for (const sig of new Set(lines.filter(edge).map(signature)))
        seen.set(sig, (seen.get(sig) || 0) + 1);
      pages.push(lines);
      page.cleanup();
    }
    const repeated = new Set(
      [...seen]
        .filter(([, n]) => n >= Math.max(3, Math.ceil(doc.numPages * 0.3)))
        .map(([s]) => s),
    );
    const bodies = pages.map((lines) => reflow(lines, repeated));
    const meta = (await doc.getMetadata().catch(() => null))?.info;
    const result = {
      title: typeof meta?.Title === "string" ? meta.Title.slice(0, 240) : "",
      outline,
      pages: bodies,
      reflow: bodies.some((s) => s.trim().length > 0),
    };
    process.stdout.write(JSON.stringify(result));
  } finally {
    await task.destroy();
  }
}
main().catch((e) => {
  process.stderr.write(
    "\n" +
      String(e.name === "PasswordException" ? "PDF 需要密码" : e.message).slice(
        0,
        300,
      ),
  );
  process.exitCode = 1;
});
