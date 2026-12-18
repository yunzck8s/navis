const CALL_BYTES = 2 * 1024 * 1024;
export const OMITTED = "[Sensitive content withheld]";
const SENSITIVE = /(?:authorization|proxy-authorization|cookie|password|passwd|access[_-]?key|api[_-]?key|token|secret|credential|client[_-]?key|private[_-]?key|session[_-]?id|cluster[_-]?id)["']?\s*[:=]|(?:basic|bearer)\s+\S+|-----\s*(?:begin|end)\b|(?:ssh-(?:rsa|ed25519)|AKIA[A-Z0-9]{16}|gh[pousr]_[a-z0-9]+|sk-[\w-]{10,}|eyJ[\w-]+\.[\w-]+\.)|:\/\/[^/\s]+:[^/\s]+@/i;

/** A match discards the whole input, including continuations and PEM bodies. */
export function redactEvidenceText(text: string): string {
  if (Buffer.byteLength(text) > CALL_BYTES || text.includes("\0")) return OMITTED;
  const normalized = text.normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/g, "");
  return SENSITIVE.test(normalized) || SENSITIVE.test(normalized.replace(/[\r\n]+/g, ""))
    ? OMITTED : text;
}
