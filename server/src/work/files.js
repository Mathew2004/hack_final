import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createAliaser, plainDigits } from '../ai/alias.js';
import { CityError } from '../city/client.js';

const CHILD = fileURLToPath(new URL('./pdf-child.js', import.meta.url));
const TIMEOUT_MS = 25000;
const MEMORY_MB = 400;
const MIN_LETTERS = 20;
// OCR needs a lot of memory, so files are read one after another.
let turn = Promise.resolve();

const answer = z.object({ pages: z.array(z.object({ text: z.string(), by: z.enum(['text', 'ocr']) })), skipped: z.int() });

/**
 * Read a PDF in a separate process. Null when it cannot be read in time.
 * @param {Buffer} pdf @returns {Promise<z.infer<typeof answer> | null>}
 */
export function readPdf(pdf) {
  const result = turn.then(() => new Promise((resolve) => {
    // The child gets no keys: it needs nothing from the environment.
    const child = spawn(process.execPath, [`--max-old-space-size=${MEMORY_MB}`, CHILD], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, stdio: ['pipe', 'pipe', 'ignore'] });
    /** @type {Buffer[]} */
    const output = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', () => resolve(null));
    child.on('close', () => {
      clearTimeout(timer);
      try {
        resolve(answer.parse(JSON.parse(Buffer.concat(output).toString('utf8'))));
      } catch {
        resolve(null);
      }
    });
    child.stdin.end(pdf);
  }));
  turn = result.then(() => undefined);
  return /** @type {Promise<z.infer<typeof answer> | null>} */ (result);
}

/** Letters that OCR confuses with digits. */
const LOOKALIKES = /** @type {Record<string, string>} */ ({ O: '0', Q: '0', D: '0', I: '1', L: '1', '|': '1', Z: '2', S: '5', G: '6', B: '8' });

/** IDs in a page, with the usual OCR mistakes repaired. Bank records still have to confirm them. @param {string} text */
export function transferIds(text) {
  const found = plainDigits(text).toUpperCase().matchAll(/\bT[X%]\s?[-–—_.:]?\s?([0-9OQDILZSGB|]{5,10})\b/gu);
  return [...new Set([...found].map(([, digits]) => `TX-${digits.replace(/\D/gu, (letter) => LOOKALIKES[letter] ?? '')}`))];
}

/** @typedef {{ readable: boolean, police: boolean, amounts: string[], transfers: string[] }} FileReading */
const POLICE = /police|general diary|\bGD\b|জিডি|থানা|পুলিশ|ডায়েরি|ডায়েরি/iu;

/** @param {{ city: import('../city/client.js').CityClient }} deps */
export function createFiles({ city }) {
  return {
    /**
     * What the files of one answer say. The page never leaves this server.
     * @param {string} run @param {string[]} fileIds
     * @returns {Promise<FileReading & { text: string }>}
     */
    async read(run, fileIds) {
      const texts = [];
      for (const id of fileIds.slice(0, 4)) {
        try {
          const pages = await readPdf(await city.readFile(run, id));
          texts.push(pages?.pages.map((page) => page.text).join('\n') ?? '');
        } catch (error) {
          // The caller's words still count when the file cannot be fetched.
          if (!(error instanceof CityError)) throw error;
        }
      }
      const text = texts.join('\n').slice(0, 20000);
      const aliaser = createAliaser();
      aliaser.hide(text);
      return {
        text, police: POLICE.test(text), readable: text.replace(/[^\p{L}\p{N}]/gu, '').length >= MIN_LETTERS,
        amounts: aliaser.all('AMOUNT').filter((amount) => /^\d{2,}$/u.test(amount)), transfers: [...new Set([...aliaser.all('TRANSFER'), ...transferIds(text)])],
      };
    },
    /** @param {string} documentId @returns {Promise<string | null>} */
    async readDocument(documentId) {
      const pages = await readPdf(await city.readDocumentFile(documentId));
      return pages?.pages.map((page) => page.text).join('\n\n') ?? null;
    },
  };
}
