// Redaction shared by the runner (before a bundle is written) and the Worker (before evidence is sent to the model).
const SECRET_KEY = /token|key|secret|session|auth|password|passwd|card|cvc|email|sig/i;
export function redactText(s: string, max = 300): string {
  const out = s
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(cookie|set-cookie|authorization)\s*:\s*[^\n]+/gi, "$1: [redacted]")
    .replace(/\b([A-Za-z0-9_-]*(?:session|token|secret|password|api[_-]?key)[A-Za-z0-9_-]*)\s*=\s*[^\s;&"']+/gi, "$1=[redacted]")
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, "[redacted number]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted email]");
  return out.length > max ? out.slice(0, max - 1) + "…" : out;
}
// Path plus query keys. Values of sensitive-looking keys are dropped; the origin, headers, cookies and bodies are never recorded at all.
export function redactPath(url: string): string {
  const u = new URL(url);
  const q = [...u.searchParams].map(([k, v]) => `${k}=${SECRET_KEY.test(k) ? "[redacted]" : v.slice(0, 40)}`).join("&");
  return redactText(u.pathname + (q ? "?" + q : ""), 160);
}
// First line of a Playwright error plus the line that names an intercepting element, if there is one.
export function cleanError(e: unknown): string {
  const lines = String(e instanceof Error ? e.message : e).replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const hit = lines.find((l) => /intercepts pointer events/.test(l));
  return redactText([lines[0] ?? "error", hit ? hit.replace(/^-\s*/, "") : ""].filter(Boolean).join(" "), 400);
}

