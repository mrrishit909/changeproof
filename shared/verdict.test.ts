import { describe, expect, it } from "vitest";
import { redactPath, redactText } from "./redact";
import { stepStatus } from "./verdict";

describe("status is derived from attempts", () => {
  const a = (...r: ("pass" | "fail")[]) => r.map((result) => ({ result }));
  it("no attempts is not reached, first-try pass is pass, pass after a failure is flaky, last failure is fail", () => {
    expect(stepStatus([])).toBe("skip");
    expect(stepStatus(a("pass"))).toBe("pass");
    expect(stepStatus(a("fail", "pass"))).toBe("flaky");
    expect(stepStatus(a("fail", "fail", "fail"))).toBe("fail");
    expect(stepStatus(a("pass", "fail"))).toBe("fail");
  });
});

describe("redaction", () => {
  it("strips bearer tokens, cookies, session values, card numbers and emails, and is stable when applied twice", () => {
    const raw = "Authorization: Bearer abc.DEF-123 fx_session=s3cr3t; card 4242 4242 4242 4242 for buyer+1@example.test";
    const once = redactText(raw);
    for (const leak of ["abc.DEF-123", "s3cr3t", "4242 4242", "buyer+1@example.test"]) expect(once).not.toContain(leak);
    expect(redactText(once)).toBe(once);
    expect(redactText("Cookie: a=1; b=2\nnext line")).toBe("Cookie: [redacted]\nnext line");
  });
  it("keeps the path and harmless query values, drops sensitive ones and the origin", () => {
    expect(redactPath("http://127.0.0.1:8799/api/delivery/options?pc=FX1&session_token=abc123")).toBe("/api/delivery/options?pc=FX1&session_token=[redacted]");
  });
});
