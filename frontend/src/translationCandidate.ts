export type TranslationSpan = { start: number; end: number };
export type TranslationMarks = { source?: TranslationSpan[]; candidate?: TranslationSpan[] };
export type RejectedTranslation = { text: string; target?: string; marks?: TranslationMarks };

export function translationLiteralSpans(text: string, fragments: readonly string[]): TranslationSpan[] {
  return [...new Set(fragments)].filter(Boolean).flatMap(fragment => {
    const spans: TranslationSpan[] = [];
    for (let start = text.indexOf(fragment); start !== -1; start = text.indexOf(fragment, start + fragment.length))
      spans.push({ start, end: start + fragment.length });
    return spans;
  });
}

export function gameTranslationHeading(source: string, candidate: string) {
  const marker = /^[\t \u3000]*(?:〖待翻译文本〗|【待翻译文本】)[\t \u3000]*(?:\r\n|\n|\r)/u.exec(candidate);
  return marker && !source.includes(marker[0].trim()) ? marker[0] : "";
}

/** Carries model output for inspection without treating it as a valid translation. */
export class RejectedTranslationError extends Error {
  constructor(message: string, readonly candidate: string, options?: ErrorOptions, readonly marks?: TranslationMarks) {
    super(message, options);
  }
}
