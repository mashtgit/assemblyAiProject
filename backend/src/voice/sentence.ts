// LLM text → speech chunks. TTS synthesizes per sentence so the caller hears
// the first words while the model is still writing the rest.

const MAX_CHUNK = 160;

// Strip markdown/URLs the model emits for chat but should not read aloud.
export function sanitizeForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[*_#>~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// "Dr." / "J." / "e.g." must not end a sentence.
const ABBREVIATION = /(?:^|\s)(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|vs|etc|approx|e\.g|i\.e|[A-Z])\.$/;

function capLength(sentence: string): string[] {
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > MAX_CHUNK) {
    const cut = Math.max(rest.lastIndexOf(",", MAX_CHUNK), rest.lastIndexOf(" ", MAX_CHUNK));
    const at = cut > 40 ? cut + 1 : MAX_CHUNK;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export class SentenceSplitter {
  private buf = "";

  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    const re = /[.!?…]+["')\]]?\s+/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.buf))) {
      const end = m.index + m[0].length;
      const candidate = this.buf.slice(last, end).trim();
      if (!candidate) continue;
      if (ABBREVIATION.test(candidate)) continue;
      out.push(...capLength(candidate));
      last = end;
    }
    this.buf = this.buf.slice(last);
    return out;
  }

  flush(): string[] {
    const rest = this.buf.trim();
    this.buf = "";
    return rest ? capLength(rest) : [];
  }
}

// Convenience for canned strings (greeting, goodbye, apology).
export function speechChunks(text: string): string[] {
  const clean = sanitizeForSpeech(text);
  if (!clean) return [];
  const splitter = new SentenceSplitter();
  return [...splitter.push(`${clean} `), ...splitter.flush()];
}
