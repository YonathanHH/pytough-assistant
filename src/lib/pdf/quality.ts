import type { TextQuality } from "../types";

/**
 * Grades an extracted page's text layer without calling a model.
 *
 * This exists because `tough2_documentation.pdf` is a scan whose OCR layer is decades
 * old and visibly broken — real extracted output includes `T ABLE OF CONTENTS` and
 * tables shredded into single characters. Indexing that verbatim would fill the vector
 * store with noise that retrieves well (it is topically adjacent) and answers badly.
 *
 * The thresholds below were set against the two PDFs actually in `knowledge-base/`:
 * clean Sphinx pages score a space ratio around 0.17 and a short-token ratio near
 * 0.20, while damaged scan pages run well above both.
 */

export const THRESHOLDS = {
  /** Below this, there is essentially no text layer to work with. */
  minChars: 200,
  /** A page mostly made of spaces is letter-spacing damage. */
  maxSpaceRatio: 0.32,
  /** Text shredded into 1-2 character fragments. */
  maxShortTokenRatio: 0.42,
  /** Symbol and punctuation noise. */
  maxNonWordRatio: 0.25,
  /** An image-bearing page needs more text than this to be trusted as text. */
  imagePageMinChars: 600,
} as const;

/** Short words that are legitimately 1-2 characters and must not count as noise. */
const LEGIT_SHORT = new Set([
  "a", "i", "an", "as", "at", "be", "by", "do", "go", "he", "if", "in", "is", "it",
  "me", "my", "no", "of", "on", "or", "so", "to", "up", "us", "we", "the",
  // domain-specific short tokens that appear constantly in these two manuals
  "2d", "3d", "eos", "k", "t", "p", "x", "y", "z", "dx", "dy", "dz", "km", "kg", "mw",
]);

export function gradeText(text: string, hasImages: boolean): TextQuality {
  const reasons: string[] = [];
  const charCount = text.length;

  const spaceCount = (text.match(/[ \t]/g) ?? []).length;
  const spaceRatio = charCount === 0 ? 0 : spaceCount / charCount;

  const tokens = text.split(/\s+/).filter((t) => t.length > 0);
  const shortTokens = tokens.filter((t) => {
    const bare = t.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    return bare.length > 0 && bare.length <= 2 && !LEGIT_SHORT.has(bare);
  });
  const shortTokenRatio = tokens.length === 0 ? 0 : shortTokens.length / tokens.length;

  const nonWordCount = (text.match(/[^\p{L}\p{N}\s]/gu) ?? []).length;
  const nonWordRatio = charCount === 0 ? 0 : nonWordCount / charCount;

  if (charCount < THRESHOLDS.minChars) {
    reasons.push(`only ${charCount} characters of text`);
  }
  if (spaceRatio > THRESHOLDS.maxSpaceRatio) {
    reasons.push(`space ratio ${spaceRatio.toFixed(2)} suggests OCR letter-spacing damage`);
  }
  if (shortTokenRatio > THRESHOLDS.maxShortTokenRatio) {
    reasons.push(`${(shortTokenRatio * 100).toFixed(0)}% of tokens are 1-2 character fragments`);
  }
  if (nonWordRatio > THRESHOLDS.maxNonWordRatio) {
    reasons.push(`symbol density ${nonWordRatio.toFixed(2)} is above the noise threshold`);
  }
  if (hasImages && charCount < THRESHOLDS.imagePageMinChars) {
    reasons.push("image-bearing page with little text (figure, table, or un-OCR'd scan)");
  }

  // Two independent failures, or a page with no usable text at all, is `bad`.
  // One failure is `suspect`: worth a vision read if budget allows, but the text layer
  // is still better than nothing.
  let verdict: TextQuality["verdict"] = "good";
  if (charCount < THRESHOLDS.minChars || reasons.length >= 2) {
    verdict = "bad";
  } else if (reasons.length === 1) {
    verdict = "suspect";
  }

  return { verdict, charCount, spaceRatio, shortTokenRatio, nonWordRatio, hasImages, reasons };
}

/** Pages worth spending vision budget on, most-damaged first. */
export function shouldUseVision(quality: TextQuality, includeSuspect: boolean): boolean {
  if (quality.verdict === "bad") return true;
  return includeSuspect && quality.verdict === "suspect";
}
