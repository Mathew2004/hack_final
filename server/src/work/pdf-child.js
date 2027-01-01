/**
 * Runs in its own process with a memory limit, because a file comes from a stranger (V3 §10).
 * A PDF on standard input gives { pages: [{ text, by }], skipped } on standard output. No network.
 */
import { createCanvas } from '@napi-rs/canvas';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker, PSM } from 'tesseract.js';

const MAX_PAGES = 8;
/** Less text than this on a page means that the page is a picture. */
const MIN_LETTERS = 40;
const MAX_PIXELS = 6_000_000;
const GOOD_CONFIDENCE = 70;
/** An English page reads this well in English. Its Bangla reading would only add wrong digits. */
const SURELY_ENGLISH = 82;

const require = createRequire(import.meta.url);
/** @param {string} language */
const dataPath = (language) => join(dirname(require.resolve(`@tesseract.js-data/${language}/package.json`)), '4.0.0_best_int');

/** @type {Buffer[]} */
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);

const pdf = await getDocument({
  data: new Uint8Array(Buffer.concat(chunks)), useSystemFonts: false, verbosity: VerbosityLevel.ERRORS,
}).promise;

/** One worker for each language, started only when a page needs it. @type {Map<string, Promise<import('tesseract.js').Worker>>} */
const readers = new Map();
/** @param {string} language */
const reader = (language) => {
  let ready = readers.get(language);
  if (!ready) {
    ready = createWorker(language, 1, { langPath: dataPath(language), cacheMethod: 'none', gzip: true }).then(async (worker) => {
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
      return worker;
    });
    readers.set(language, ready);
  }
  return ready;
};

/** Draw a page, upright or turned. @param {import('pdfjs-dist').PDFPageProxy} page @param {number} turn */
async function draw(page, turn) {
  const plain = page.getViewport({ scale: 1 });
  const scale = Math.min(2.5, Math.sqrt(MAX_PIXELS / (plain.width * plain.height)));
  const viewport = page.getViewport({ scale, rotation: (page.rotate + turn) % 360 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvas: /** @type {any} */ (canvas), canvasContext: /** @type {any} */ (canvas.getContext('2d')), viewport }).promise;
  return canvas.toBuffer('image/png');
}

/** @param {import('pdfjs-dist').PDFPageProxy} page */
async function readPicture(page) {
  /** @type {{ text: string, confidence: number, picture: Buffer }} */
  let best = { text: '', confidence: -1, picture: Buffer.alloc(0) };
  for (const turn of [0, 90, 270, 180]) {
    const picture = await draw(page, turn);
    const { data } = await (await reader('eng')).recognize(picture);
    if (data.confidence > best.confidence) best = { text: data.text, confidence: data.confidence, picture };
    if (best.confidence >= GOOD_CONFIDENCE) break;
  }
  if (best.confidence >= SURELY_ENGLISH) return best.text;
  // The English data reads digits and IDs best. Bangla words need their own pass.
  const bangla = await (await reader('ben')).recognize(best.picture);
  return `${best.text}\n${bangla.data.text}`;
}

/** @type {{ text: string, by: 'text' | 'ocr' }[]} */
const pages = [];
for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number += 1) {
  const page = await pdf.getPage(number);
  const content = await page.getTextContent();
  const text = content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')).join('');
  const letters = text.replace(/[^\p{L}\p{N}]/gu, '').length;
  pages.push(letters >= MIN_LETTERS ? { text, by: 'text' } : { text: `${text}\n${await readPicture(page)}`, by: 'ocr' });
}
process.stdout.write(JSON.stringify({ pages, skipped: Math.max(0, pdf.numPages - MAX_PAGES) }), () => process.exit(0));
