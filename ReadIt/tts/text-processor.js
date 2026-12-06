/*
 * ReadIt text processor.
 *
 * A classic script (not a module) so the content script can load it directly
 * from the manifest. It splits selected text into speakable sentences while
 * keeping the character offsets of each sentence in the original text, because
 * those offsets are what the highlighter uses to find the sentence in the page.
 */
(function () {
  const SENTENCE_END = /[.!?…]/;
  const CLOSERS = /["'”’»)\]]/;
  const ABBREVIATIONS = new Set([
    'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'fig', 'al',
    'no', 'nos', 'inc', 'ltd', 'co', 'corp', 'gov', 'gen', 'sen', 'rep', 'rev',
    'capt', 'sgt', 'lt', 'col', 'mt', 'ft', 'oz', 'lb', 'dept', 'est', 'approx',
    'appt', 'min', 'max', 'vol', 'pp', 'ch', 'sec', 'dept', 'jan', 'feb', 'mar',
    'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'e.g', 'i.e',
    'a.m', 'p.m', 'u.s', 'u.k', 'ph.d'
  ]);

  const MAX_SENTENCE = 320;

  function wordBefore(text, dotIndex) {
    const from = Math.max(0, dotIndex - 16);
    const match = text.slice(from, dotIndex).match(/([A-Za-z][A-Za-z.]*)$/);
    return match ? match[1].toLowerCase() : '';
  }

  function isAbbreviation(text, dotIndex) {
    const word = wordBefore(text, dotIndex).replace(/\.$/, '');
    if (!word) return false;
    if (ABBREVIATIONS.has(word)) return true;
    // Single initials such as "J. K. Rowling" and dotted acronyms like "U.S.A.".
    if (/^[a-z](?:\.[a-z])*$/.test(word)) return true;
    return false;
  }

  function isListMarker(text, start, dotIndex) {
    return /^\s*\d{1,3}$/.test(text.slice(start, dotIndex));
  }

  function isDecimalPoint(text, dotIndex) {
    return /\d/.test(text[dotIndex - 1] || '') && /\d/.test(text[dotIndex + 1] || '');
  }

  function splitLong(sentence, base) {
    // A wall of text with no sentence punctuation would become one huge chunk.
    if (sentence.text.length <= MAX_SENTENCE) return [sentence];
    const pieces = [];
    let start = 0;
    while (start < sentence.text.length) {
      let end = Math.min(start + MAX_SENTENCE, sentence.text.length);
      if (end < sentence.text.length) {
        const window = sentence.text.slice(start, end);
        const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(' — '), window.lastIndexOf(' '));
        if (cut > MAX_SENTENCE * 0.4) end = start + cut + 1;
      }
      const text = sentence.text.slice(start, end).trim();
      if (text) {
        const lead = sentence.text.slice(start, end).indexOf(text);
        pieces.push({
          text,
          start: base + sentence.start + start + lead,
          end: base + sentence.start + start + lead + text.length
        });
      }
      start = end;
    }
    return pieces;
  }

  function splitBlock(text, base) {
    const sentences = [];
    let start = 0;
    let i = 0;

    const push = (from, to) => {
      const raw = text.slice(from, to);
      const trimmed = raw.trim();
      if (!trimmed) return;
      const lead = raw.indexOf(trimmed);
      sentences.push({ text: trimmed, start: base + from + lead, end: base + from + lead + trimmed.length });
    };

    while (i < text.length) {
      const ch = text[i];
      if (ch === '\n') {
        // Single newlines inside a paragraph are line wraps unless a sentence
        // is already long enough to read on its own.
        if (i + 1 < text.length && text[i + 1] === '\n') {
          push(start, i);
          start = i + 1;
          i += 1;
          while (i < text.length && text[i] === '\n') i++;
          start = i;
          continue;
        }
        i++;
        continue;
      }
      if (!SENTENCE_END.test(ch)) {
        i++;
        continue;
      }

      let j = i + 1;
      while (j < text.length && (SENTENCE_END.test(text[j]) || CLOSERS.test(text[j]))) j++;

      const next = text[j];
      const atEnd = j >= text.length;
      const followedByBreak = atEnd || /[\s]/.test(next);
      // An ellipsis usually trails off mid-sentence, so it only ends one at a
      // paragraph break or at the very end of the text.
      const ellipsisEnds = ch !== '…' || atEnd || next === '\n';
      const sentenceEnds = followedByBreak && ellipsisEnds &&
        !(ch === '.' && (isAbbreviation(text, i) || isDecimalPoint(text, i) || isListMarker(text, start, i)));

      if (sentenceEnds) {
        push(start, j);
        start = j;
        i = j;
        continue;
      }
      i = j;
    }
    push(start, text.length);
    return sentences;
  }

  function splitSentences(text) {
    // Offsets must stay aligned with the exact string the page measured, so do
    // not normalise line endings here.
    const clean = String(text || '');
    const result = [];
    // Paragraph pass keeps offsets aligned with the original string.
    const paragraph = /\n\s*\n/g;
    let last = 0;
    let match;
    const blocks = [];
    while ((match = paragraph.exec(clean))) {
      blocks.push({ text: clean.slice(last, match.index), start: last });
      last = match.index + match[0].length;
    }
    blocks.push({ text: clean.slice(last), start: last });

    for (const block of blocks) {
      for (const sentence of splitBlock(block.text, block.start)) {
        for (const piece of splitLong(sentence, 0)) result.push(piece);
      }
    }
    return result;
  }

  function countWords(text) {
    const words = String(text || '').trim().match(/[^\s]+/g);
    return words ? words.length : 0;
  }

  /*
   * Split one sentence into small speakable chunks while keeping absolute
   * character offsets. Small chunks are what let the pipeline start audio
   * after only a few words instead of waiting for an entire paragraph.
   */
  function wordSpans(text) {
    const spans = [];
    const re = /\S+/g;
    let match;
    while ((match = re.exec(text))) {
      spans.push({ text: match[0], start: match.index, end: match.index + match[0].length });
    }
    return spans;
  }

  const CLAUSE_END = /[,;:.!?…—)\]}"'”’]$/;
  const HAS_SPEAKABLE = /[\p{L}\p{N}]/u;

  function pushPiece(out, text, base, start, end) {
    const raw = text.slice(start, end);
    const trimmed = raw.trim();
    if (!trimmed || !HAS_SPEAKABLE.test(trimmed)) return;
    const lead = raw.indexOf(trimmed);
    out.push({
      text: trimmed,
      start: base + start + lead,
      end: base + start + lead + trimmed.length
    });
  }

  function chunkSentence(sentence, maxWords, maxChars, options) {
    const text = sentence.text;
    const spans = wordSpans(text);
    if (spans.length === 0) return [];
    if (spans.length <= maxWords && text.length <= maxChars) {
      const trimmed = text.trim();
      if (!trimmed || !HAS_SPEAKABLE.test(trimmed)) return [];
      return [{
        text: trimmed,
        start: sentence.start + (text.length - text.trimStart().length),
        end: sentence.start + text.trimEnd().length
      }];
    }

    const punctuation = options.punctuation !== false;
    const minClauseWords = Math.max(6, Math.ceil(maxWords * 0.6));
    const out = [];
    let i = 0;
    while (i < spans.length) {
      const start = spans[i].start;
      let end = spans[i].end;
      let count = 1;
      let j = i + 1;

      // Breathe at punctuation only after a substantial chunk. Breaking after
      // four words produced choppy five-word fragments in comma-heavy prose.
      while (j < spans.length) {
        const word = spans[j];
        if (count >= maxWords || word.end - start > maxChars) break;
        end = word.end;
        count++;
        j++;
        if (punctuation && count >= minClauseWords && CLAUSE_END.test(word.text)) break;
      }

      pushPiece(out, text, sentence.start, start, end);
      i = j;
    }
    return out;
  }

  /*
   * The streaming unit: sentences, subdivided into speakable chunks. The first
   * chunk stays smaller so audio can start quickly without chopping later text.
   */
  function splitChunks(text, options = {}) {
    const maxWords = Math.max(4, Math.min(40, Number(options.maxWords) || 14));
    const firstMaxWords = Math.max(2, Math.min(maxWords, Number(options.firstMaxWords) || 10));
    const maxChars = Math.max(24, Math.min(400, Number(options.maxChars) || 120));
    const punctuation = options.punctuation !== false;
    const sentences = splitSentences(text);
    const chunks = [];

    for (const sentence of sentences) {
      // Only the opening chunk is shortened; afterwards we use the full size.
      const limit = chunks.length === 0 ? firstMaxWords : maxWords;
      for (const piece of chunkSentence(sentence, limit, maxChars, { punctuation })) chunks.push(piece);
    }
    return chunks;
  }

  globalThis.ReadItTextProcessor = { splitSentences, splitChunks, countWords };
})();
