/**
 * What wrote a capture's "Use it when" line: the model and the prompt, kept
 * next to the line in the file. A line written by one model is later read by
 * another, and the writer can't be recovered afterwards, so it is saved with
 * the line. This is the only place that names, writes and reads the two fields.
 */

import { createHash } from "node:crypto";

export interface LineWriter {
  /** "provider/model". */
  model: string;
  /** The prompt's name and fingerprint, such as "extract-1a2b3c4d". */
  prompt: string;
}

/** For a line with no record. The writer is never guessed. */
export const UNKNOWN = "unknown";

/**
 * A model name safe to put in a file. The provider's answer is outside text: a
 * line break in it would add a frontmatter field of its own.
 */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/;

/** "provider/model" from the first usable name: the one that answered, else the one asked for. */
export function writerModel(provider: string, reported: unknown, asked: string): string {
  const name = [reported, asked].find((v): v is string => typeof v === "string" && MODEL_NAME.test(v));
  return name ? `${provider}/${name}` : UNKNOWN;
}

/** A version that changes with the prompt's text, so nobody has to remember to raise it. */
export function promptVersion(name: string, text: string): string {
  return `${name}-${createHash("sha256").update(text).digest("hex").slice(0, 8)}`;
}

/** The frontmatter rows for a line and what wrote it, without line breaks. */
export function lineRows(line: string, writer: LineWriter): string[] {
  return [`use_it_when: ${line}`, `line_model: ${writer.model}`, `line_prompt: ${writer.prompt}`];
}

/** True for a frontmatter row that records a writer. */
export const isWriterRow = (row: string): boolean => /^line_(model|prompt):/.test(row);

/** The writer recorded in a capture's frontmatter; only meaningful when it has a line. */
export function readLineWriter(fields: ReadonlyMap<string, string>): LineWriter {
  return { model: fields.get("line_model") || UNKNOWN, prompt: fields.get("line_prompt") || UNKNOWN };
}
