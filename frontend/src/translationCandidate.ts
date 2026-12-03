export type RejectedTranslation = { text: string; target?: string };

/** Carries model output for inspection without treating it as a valid translation. */
export class RejectedTranslationError extends Error {
  constructor(message: string, readonly candidate: string, options?: ErrorOptions) {
    super(message, options);
  }
}
