/**
 * Inflection-tolerant occurrence matching (GLOSSARY.md: Occurrence).
 *
 * Words match through snowball stems, so a term's form is found under any
 * surface inflection (лук/лука/луку -> "лук", look/looked/looking -> "look").
 * Tokenization draws the word boundaries; per-token language detection picks
 * the algorithm (Cyrillic -> russian, anything else -> english).
 */
import { createRequire } from "node:module";

interface SnowballStemmer {
  stem(word: string): string;
}
interface SnowballModule {
  newStemmer(language: string): SnowballStemmer;
}

// CommonJS runtime require kept opaque to esbuild: the build guard only
// Accepts src/ inputs, so runtime dependencies must stay in node_modules and
// Resolve from the installed plugin's dependencies.
const requireRuntime = createRequire(__filename),
  snowball = requireRuntime("snowball-stemmers") as SnowballModule,
  stemmers = new Map<string, SnowballStemmer>(),
  stemmerFor = (language: string): SnowballStemmer => {
    let stemmer = stemmers.get(language);
    if (!stemmer) {
      stemmer = snowball.newStemmer(language);
      stemmers.set(language, stemmer);
    }
    return stemmer;
  },
  /**
   * Stem one word with its language's algorithm: Cyrillic words use the
   * russian snowball, everything else the english one.
   */
  stemWord = (word: string): string =>
    stemmerFor(/[\u0400-\u04FF]/.test(word) ? "russian" : "english").stem(word);

/** Lowercased words of `text`; token edges are the word boundaries. */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Stems of every word in `text`, as a set for occurrence tests. */
export function textStems(text: string): Set<string> {
  const stems = new Set<string>();
  for (const word of tokenize(text)) {
    stems.add(stemWord(word));
  }
  return stems;
}

/** Stems of the words of a term's form, in order. */
export function termStems(form: string): string[] {
  return tokenize(form).map(stemWord);
}

/** True when every word of the term's form occurs (stemmed) in the window. */
export function occurs(termWords: readonly string[], windowStems: ReadonlySet<string>): boolean {
  return termWords.length > 0 && termWords.every((word) => windowStems.has(word));
}
