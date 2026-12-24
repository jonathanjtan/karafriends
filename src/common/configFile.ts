// The parsing half of config.ts, kept free of Electron so it can be tested.
// config.yaml is edited by hand and holds passwords, so nothing here ever
// rewrites what the user typed.
import { isMap, parseDocument, Scalar } from "yaml";

export interface ParsedConfig<T> {
  config: T;
  // What the file should now contain, or null to leave it alone.
  newText: string | null;
  // Settings that were ignored, worded for the person who wrote the file.
  problems: string[];
}

const INVALID = Symbol("invalid");

// `source` is the text as typed, so that a password like 0123 keeps its zero.
function asText(value: unknown, source: unknown): string | typeof INVALID {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return typeof source === "string" ? source : String(value);
  }
  return INVALID;
}

function coerce(
  key: string,
  fallback: unknown,
  value: unknown,
  node: unknown,
): unknown {
  const sourceOf = (item: unknown) => (item as Scalar | undefined)?.source;

  if (Array.isArray(fallback)) {
    // A single name written without the list dash.
    const items = Array.isArray(value) ? value : [value];
    const nodes: unknown[] = (node as any)?.items ?? [node];
    const texts = items.map((item, i) => asText(item, sourceOf(nodes[i])));
    return texts.includes(INVALID) ? INVALID : texts;
  }

  if (typeof fallback === "boolean") {
    const word = String(value).toLowerCase();
    if (word === "true" || word === "yes") return true;
    if (word === "false" || word === "no") return false;
    return INVALID;
  }

  if (typeof fallback === "number") {
    const parsed =
      typeof value === "number" || (typeof value === "string" && value.trim())
        ? Number(value)
        : NaN;
    if (!Number.isFinite(parsed)) return INVALID;
    // Anything but a port number makes listen() open something else.
    if (
      key.endsWith("Port") &&
      !(Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535)
    ) {
      return INVALID;
    }
    return parsed;
  }

  return asText(value, sourceOf(node));
}

// `text` is null when there is no file yet. Throws when the file is not a list
// of settings, in which case it must not be written over.
export function parseConfig<T extends object>(
  text: string | null,
  defaults: T,
): ParsedConfig<T> {
  const doc = parseDocument(text ?? "");

  if (doc.errors.length > 0) {
    // The rest of the message quotes the file, which may show a password.
    throw new Error(doc.errors[0].message.split("\n")[0].replace(/:$/, ""));
  }
  if (doc.contents !== null && !isMap(doc.contents)) {
    throw new Error(
      'It is not a list of "name: value" lines. Check for a missing space after a colon.',
    );
  }

  const written: Record<string, unknown> = doc.toJS() ?? {};
  const config: Record<string, unknown> = { ...(defaults as any) };
  const problems: string[] = [];
  const missing: string[] = [];

  for (const [key, fallback] of Object.entries(defaults)) {
    if (!(key in written)) {
      missing.push(key);
      continue;
    }
    // "name:" with nothing after it means the default.
    if (written[key] === null) continue;

    const value = coerce(key, fallback, written[key], doc.get(key, true));
    if (value === INVALID) {
      problems.push(`"${key}" has a value of the wrong kind`);
    } else {
      config[key] = value;
    }
  }

  // Add settings the file does not mention yet, keeping its comments.
  for (const key of missing) doc.set(key, (defaults as any)[key]);

  return {
    config: config as T,
    newText: missing.length > 0 ? doc.toString() : null,
    problems,
  };
}
