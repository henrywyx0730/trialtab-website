import { domainToASCII } from "node:url";

const EDGE_ASCII_WHITESPACE = /^[\t ]+|[\t ]+$/g;
const FORBIDDEN_CONTROL_CHARACTERS = /[\u0000-\u0008\u000a-\u001f\u007f]/;
const ASCII_DOT_ATOM = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const ASCII_DOMAIN_INPUT_CHARACTER = /^[A-Za-z0-9.-]$/;
const ASCII_DOMAIN_LABEL = /^[A-Za-z0-9-]+$/;
const NUMERIC_HOST = /^\d+(?:\.\d+)*$/;

export class InvalidAuthenticationEmailError extends Error {
  readonly code = "INVALID_AUTHENTICATION_EMAIL";

  constructor() {
    super("Invalid authentication email.");
    this.name = "InvalidAuthenticationEmailError";
  }
}

function invalidEmail(): never {
  throw new InvalidAuthenticationEmailError();
}

export function normalizeAuthenticationEmail(input: string) {
  if (FORBIDDEN_CONTROL_CHARACTERS.test(input)) invalidEmail();

  const displayEmail = input.replace(EDGE_ASCII_WHITESPACE, "");
  if (displayEmail.length === 0 || displayEmail.length > 254) invalidEmail();

  const separatorIndex = displayEmail.lastIndexOf("@");
  if (
    separatorIndex <= 0 ||
    separatorIndex !== displayEmail.indexOf("@") ||
    separatorIndex === displayEmail.length - 1
  ) {
    invalidEmail();
  }

  const localPart = displayEmail.slice(0, separatorIndex);
  const sourceDomain = displayEmail.slice(separatorIndex + 1);
  if (
    localPart.length > 64 ||
    !ASCII_DOT_ATOM.test(localPart) ||
    localPart.startsWith(".") ||
    localPart.endsWith(".") ||
    localPart.includes("..")
  ) {
    invalidEmail();
  }
  if (
    [...sourceDomain].some(
      (character) =>
        character.charCodeAt(0) <= 0x7f &&
        !ASCII_DOMAIN_INPUT_CHARACTER.test(character)
    )
  ) {
    invalidEmail();
  }

  let asciiDomain: string;
  try {
    asciiDomain = domainToASCII(sourceDomain).toLowerCase();
  } catch {
    invalidEmail();
  }

  const domainLabels = asciiDomain.split(".");
  if (
    asciiDomain.length === 0 ||
    asciiDomain.length > 253 ||
    NUMERIC_HOST.test(asciiDomain) ||
    domainLabels.some(
      (label) =>
        label.length === 0 ||
        label.length > 63 ||
        !ASCII_DOMAIN_LABEL.test(label) ||
        label.startsWith("-") ||
        label.endsWith("-")
    )
  ) {
    invalidEmail();
  }

  const normalizedEmail = `${localPart.toLowerCase()}@${asciiDomain}`;
  if (normalizedEmail.length > 254) invalidEmail();

  return { displayEmail, normalizedEmail };
}
