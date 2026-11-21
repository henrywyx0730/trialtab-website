// Ballot score fields are text inputs with a numeric keypad, never
// <input type="number">. Browsers step a focused or hovered number input when
// the mouse wheel or trackpad scrolls over it (Chrome always, Firefox in some
// versions), which silently changed a score while a Judge scrolled the Ballot.
// A text input never reacts to the wheel, so the page scrolls normally, focus
// stays put, and only deliberate typing changes a score. The 0–10 whole-number
// rule is still enforced by each form's own validation; `pattern` keeps the
// browser's built-in submit check that min/max used to provide.
export const SCORE_INPUT_ATTRIBUTES = {
  type: "text",
  inputMode: "numeric",
  pattern: "(10|[0-9])",
  maxLength: 2,
  autoComplete: "off",
  spellCheck: false,
} as const;

// Count fields (such as Championship Ballots) get the same wheel-safe input.
export const COUNT_INPUT_ATTRIBUTES = {
  type: "text",
  inputMode: "numeric",
  pattern: "[0-9]*",
  maxLength: 2,
  autoComplete: "off",
  spellCheck: false,
} as const;

// Returns the typed value when it is digits only (surrounding spaces are
// trimmed), or null to ignore the change. Like a number input refusing a key,
// a letter, sign, decimal point or exponent leaves the current score as it
// was instead of clearing it. Each form's 0–10 range validation is unchanged.
export function acceptedScoreInput(raw: string, maxLength = 2): string | null {
  const value = raw.trim();
  return /^[0-9]*$/.test(value) && value.length <= maxLength ? value : null;
}
