// One emoji, with an optional skin tone, emoji style or keycap, or the letters
// that spell out a regional flag.
const ELEMENT =
  "\\p{Emoji}(?:\\p{Emoji_Modifier}|\\uFE0F\\u20E3?|[\\u{E0020}-\\u{E007E}]+\\u{E007F})?";
// A country's flag is a pair of letters. The other joined emoji are several
// emoji with a zero-width joiner between them.
const SEQUENCE = new RegExp(
  `\\p{Regional_Indicator}{2}|${ELEMENT}(?:\\u200D${ELEMENT})*`,
  "gu",
);
// Digits and signs such as © count as emoji too, unless they are drawn as one.
const DRAWN_AS_EMOJI = /\p{Emoji_Presentation}|\p{Emoji}\uFE0F/u;

// The emoji in a text, each as whole as the phone draws it. A pattern rather
// than Intl.Segmenter, which Safari only has since iOS 14.5.
export default function splitEmojis(text: string): string[] {
  return (text.match(SEQUENCE) ?? []).filter((emoji) =>
    DRAWN_AS_EMOJI.test(emoji),
  );
}
