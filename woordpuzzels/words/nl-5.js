/** Compat shim: 5-letter lists live in nl-words.js (load that first). */
if (!window.NL_WORDS || !window.NL_WORDS[5]) {
  throw new Error("Laad words/nl-words.js vóór words/nl-5.js");
}
window.NL5_WORDS = window.NL_WORDS[5];
window.NL5_GUESSES = window.NL_GUESSES[5];
window.NL5_WORD_SET =
  (window.NL_WORD_SETS && window.NL_WORD_SETS[5]) || new Set(window.NL5_GUESSES);
window.WOORDPUZZELS_WORDS = window.NL5_WORDS;
window.WOORDPUZZELS_GUESSES = window.NL5_GUESSES;
