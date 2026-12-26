import { strToU8, zipSync } from 'fflate';
import { expect, test, vi } from 'vitest';
import { extractText } from '../src/extract-text.ts';

const office = 'application/vnd.openxmlformats-officedocument';

/** The smallest useful PDF: one page with one line of text. */
function pdfSaying(words: string): Uint8Array {
  const line = `BT /F1 18 Tf 50 700 Td (${words}) Tj ET`;
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${line.length}>>stream\n${line}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ].map((body, i) => `${i + 1} 0 obj${body}endobj\n`);
  return strToU8(`%PDF-1.4\n${objects.join('')}trailer<</Size 6/Root 1 0 R>>\n%%EOF`);
}

test('reads PDFs', async () => {
  const pdf = pdfSaying('GET 209 lecture');
  expect(await extractText(pdf, 'application/pdf')).toBe('GET 209 lecture');
});

test('reads PowerPoint and Word files', async () => {
  const slides = zipSync({
    'ppt/slides/slide1.xml': strToU8('<a:p><a:t>GET 207</a:t></a:p><a:p><a:t>R&amp;D</a:t></a:p>'),
    'ppt/media/image1.png': strToU8('not words'),
  });
  expect(await extractText(slides, `${office}.presentationml.presentation`)).toBe('GET 207 R&D');

  const word = zipSync({ 'word/document.xml': strToU8('<w:p><w:t>Lab </w:t><w:t>4</w:t></w:p>') });
  expect(await extractText(word, `${office}.wordprocessingml.document`)).toBe('Lab 4');
});

test('gives up quietly on photos and broken files', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await extractText(strToU8('jpeg'), 'image/jpeg')).toBeUndefined();
  expect(await extractText(strToU8('not a pdf'), 'application/pdf')).toBeUndefined();
  warn.mockRestore();
});
