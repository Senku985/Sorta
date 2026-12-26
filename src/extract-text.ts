import { strFromU8, unzipSync } from 'fflate';
import { extractText as extractPdfText, getDocumentProxy } from 'unpdf';

// Enough for a long handout, and well under Postgres's limit for a search column.
const MAX_CHARACTERS = 200_000;
const MAX_UNZIPPED_BYTES = 20_000_000;

/**
 * Reads the words in a PDF, Word file or PowerPoint, so they can be sorted and
 * searched. Returns undefined for photos, scans and anything unreadable: the
 * file is still saved, the bot just knows less about it.
 */
export async function extractText(
  bytes: Uint8Array,
  mimeType: string,
): Promise<string | undefined> {
  try {
    const text = (await readWords(bytes, mimeType))
      // Postgres text can't hold the zero character that some PDFs contain.
      .replaceAll('\0', '')
      .replace(/\s+/g, ' ')
      .trim();
    return text.slice(0, MAX_CHARACTERS) || undefined;
  } catch (error) {
    console.warn('Could not read the text in a file:', (error as Error).message);
    return undefined;
  }
}

async function readWords(bytes: Uint8Array, mimeType: string): Promise<string> {
  if (mimeType === 'application/pdf') {
    // The PDF reader takes over the array it is given, so hand it a copy.
    const pdf = await getDocumentProxy(bytes.slice());
    const { text } = await extractPdfText(pdf, { mergePages: true });
    return text;
  }
  if (mimeType.endsWith('.wordprocessingml.document')) {
    return readOfficeXml(bytes, /^word\/document\.xml$/);
  }
  if (mimeType.endsWith('.presentationml.presentation')) {
    return readOfficeXml(bytes, /^ppt\/slides\/slide\d+\.xml$/);
  }
  if (mimeType === 'text/plain') return new TextDecoder().decode(bytes);
  return '';
}

/** Word and PowerPoint files are zip archives of XML. Words sit in <w:t> or <a:t> tags. */
function readOfficeXml(bytes: Uint8Array, wanted: RegExp): string {
  let budget = MAX_UNZIPPED_BYTES;
  const parts = unzipSync(bytes, {
    filter: (part) => {
      if (!wanted.test(part.name) || part.originalSize > budget) return false;
      budget -= part.originalSize;
      return true;
    },
  });
  return Object.values(parts)
    .map((part) =>
      strFromU8(part)
        .replace(/<\/(?:w|a):p>/g, ' ') // a paragraph ends, so the next word is separate
        .replace(/<[^>]+>/g, '')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&apos;', "'")
        .replaceAll('&amp;', '&'),
    )
    .join(' ');
}
