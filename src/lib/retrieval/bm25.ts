/**
 * BM25 over the chunk corpus.
 *
 * Dense retrieval alone loses on the queries this assistant gets most: a user types
 * `t2listing.history` or `ROCKS` and wants the chunk containing that exact identifier,
 * not a semantically adjacent paraphrase. BM25 gets those right by construction, so it
 * runs alongside the vector search and the two are fused.
 *
 * ~2.5k documents, so the index is built in memory at load time (tens of milliseconds)
 * rather than persisted.
 */

const K1 = 1.5;
const B = 0.75;

/**
 * Tokenises for technical text: keeps dotted and underscored identifiers whole
 * (`t2listing.history`, `fix_blocknames`) *and* also emits their parts, so both
 * `history` and the full path match.
 */
export function tokenize(text: string): string[] {
  const lowered = text.toLowerCase();
  const raw = lowered.match(/[a-z0-9][a-z0-9_.]*[a-z0-9]|[a-z0-9]/g) ?? [];
  const tokens: string[] = [];

  for (const token of raw) {
    tokens.push(token);
    if (token.includes(".") || token.includes("_")) {
      for (const part of token.split(/[._]/)) {
        if (part.length > 1) tokens.push(part);
      }
    }
  }
  return tokens.filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/**
 * Note the two-letter entries. Domain tokens of the same length — `dx`, `3d`, `eos` —
 * are deliberately absent, because in these manuals they carry as much meaning as any
 * long identifier and dropping them would break queries like "set dx in MESHMAKER".
 */
const STOPWORDS = new Set([
  "an", "as", "at", "be", "by", "do", "if", "in", "is", "it", "of", "on", "or", "to",
  "we", "he", "me", "my", "no", "so", "up", "us", "am", "re",
  "the", "and", "for", "are", "but", "not", "you", "all", "can", "her", "was", "one",
  "our", "out", "his", "has", "had", "how", "its", "may", "now", "see", "who", "did",
  "get", "him", "let", "put", "say", "she", "too", "that", "this", "with", "from",
  "they", "have", "been", "were", "will", "would", "there", "their", "what", "when",
  "which", "them", "then", "than", "into", "some", "such", "only", "other", "also",
  "very", "does", "each", "your", "about", "these", "those", "here", "being", "both",
]);

export interface Bm25Index {
  search: (query: string, limit: number) => Array<{ index: number; score: number }>;
  documentCount: number;
}

export function buildBm25(documents: string[]): Bm25Index {
  const termFreqs: Array<Map<string, number>> = [];
  const docLengths: number[] = [];
  const docFreq = new Map<string, number>();

  for (const doc of documents) {
    const tokens = tokenize(doc);
    const tf = new Map<string, number>();
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
    for (const term of tf.keys()) docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    termFreqs.push(tf);
    docLengths.push(tokens.length);
  }

  const n = documents.length;
  const avgLength = n === 0 ? 0 : docLengths.reduce((a, b) => a + b, 0) / n;

  // Postings list, so a query only touches documents that actually contain a term.
  const postings = new Map<string, number[]>();
  termFreqs.forEach((tf, docIndex) => {
    for (const term of tf.keys()) {
      const list = postings.get(term);
      if (list) list.push(docIndex);
      else postings.set(term, [docIndex]);
    }
  });

  return {
    documentCount: n,
    search(query, limit) {
      const queryTerms = tokenize(query);
      if (queryTerms.length === 0 || n === 0) return [];

      const scores = new Map<number, number>();
      // Repeated query terms should not double-count; weight by query frequency instead.
      const queryFreq = new Map<string, number>();
      for (const term of queryTerms) queryFreq.set(term, (queryFreq.get(term) ?? 0) + 1);

      for (const [term, qf] of queryFreq) {
        const docs = postings.get(term);
        if (!docs) continue;
        const df = docFreq.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));

        for (const docIndex of docs) {
          const tf = termFreqs[docIndex]!.get(term) ?? 0;
          const len = docLengths[docIndex] ?? 0;
          const norm = tf * (K1 + 1) / (tf + K1 * (1 - B + (B * len) / (avgLength || 1)));
          scores.set(docIndex, (scores.get(docIndex) ?? 0) + qf * idf * norm);
        }
      }

      return [...scores.entries()]
        .map(([index, score]) => ({ index, score }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    },
  };
}
