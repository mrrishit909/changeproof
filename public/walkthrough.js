// ChangeProof walkthrough. Self-contained: synthetic data, drawn frames, no network, no storage.
(function () {
  var STEPS = [
    { name: "Enter test card", asr: "[data-test=card-ok] is visible" },
    { name: "Review and pay", asr: "click resolves; POST /api/orders is sent" },
    { name: "See order confirmation", asr: "heading 'Order FX-000418 confirmed' is visible" }
  ];
  // Runner results per build. Only these decide pass or fail; nothing below rewrites them.
  var RUNS = {
    "2291": ["pass", "pass", "pass"],
    "2304": ["pass", "fail", "skip"],
    "2305": ["pass", "pass", "pass"]
  };
  var WORD = { pass: "✓ pass", fail: "✕ fail", skip: "○ not reached" };
  var S = { step: 2, after: "2304", pos: 50, decision: null };
  var $ = function (id) { return document.getElementById(id); };

  function frame(build, step) {
    var st = RUNS[build][step - 1], promo = build !== "2291", fixedBar = build === "2304";
    var o = '<svg viewBox="0 0 300 560" role="img" aria-label="Drawing of the fixture shop, build ' + build + ", step " + step + (fixedBar && step === 2 ? ". A promo bar fixed to the bottom covers the Pay button." : ".") + '">';
    o += '<rect width="300" height="560" fill="#F5F3EE"/>';
    var top = promo && !fixedBar ? 24 : 0;
    if (top) o += '<rect width="300" height="24" fill="#2F5D50"/><text x="150" y="16" font-size="10" fill="#fff" text-anchor="middle">Free delivery over £40</text>';
    o += '<rect y="' + top + '" width="300" height="40" fill="#fff"/><text x="12" y="' + (top + 26) + '" font-size="15" font-weight="700" fill="#2F5D50">Fernhill Supply</text>';
    if (st === "skip") return o + '<rect y="' + (top + 40) + '" width="300" height="520" fill="#262A2F"/><text x="150" y="290" font-size="14" fill="#ECEEF0" text-anchor="middle">No frame: step not reached</text></svg>';
    var title = ["Card", "Review and pay", "Order confirmed"][step - 1];
    o += '<text x="12" y="' + (top + 76) + '" font-size="18" font-weight="700" fill="#1E2226">' + title + "</text>";
    if (step === 1) o += '<rect x="12" y="' + (top + 96) + '" width="200" height="26" fill="#8A8F96"/><text x="12" y="' + (top + 150) + '" font-size="12" fill="#2F5D50">✓ Test card accepted</text><rect x="12" y="' + (top + 170) + '" width="276" height="40" rx="' + (promo ? 20 : 4) + '" fill="#2F5D50"/><text x="150" y="' + (top + 195) + '" font-size="13" fill="#fff" text-anchor="middle">Review order</text>';
    if (step === 2) {
      o += '<text x="12" y="' + (top + 104) + '" font-size="12" fill="#1E2226">Enamel kettle · £34.00</text><text x="12" y="' + (top + 124) + '" font-size="12" fill="#1E2226">Delivery · £4.50</text><text x="12" y="' + (top + 150) + '" font-size="13" font-weight="700" fill="#1E2226">Total £38.50</text>';
      o += '<rect y="490" width="300" height="70" fill="#fff"/><rect x="12" y="504" width="276" height="42" rx="' + (promo ? 21 : 4) + '" fill="#2F5D50"/><text x="150" y="530" font-size="13" fill="#fff" text-anchor="middle">Pay £38.50</text>';
      o += '<rect x="10" y="502" width="280" height="46" fill="none" stroke="#111" stroke-width="2" stroke-dasharray="6 4"/>';
      if (fixedBar) o += '<rect y="500" width="300" height="60" fill="#2F5D50"/><text x="150" y="526" font-size="12" font-weight="700" fill="#fff" text-anchor="middle">Free delivery over £40</text><text x="150" y="544" font-size="10" fill="#DDE8E3" text-anchor="middle">Add £1.50 more to qualify</text><rect x="1.5" y="501.5" width="297" height="57" fill="none" stroke="#B3261E" stroke-width="3"/>';
    }
    if (step === 3) o += '<circle cx="34" cy="' + (top + 120) + '" r="20" fill="#2F5D50"/><text x="64" y="' + (top + 126) + '" font-size="14" font-weight="700" fill="#1E2226">Order FX-000418</text>';
    return o + "</svg>";
  }

  function failing() { return RUNS[S.after].indexOf("fail") >= 0; }
  function render() {
    var a = RUNS["2291"], b = RUNS[S.after], n = S.step;
    $("hB").textContent = S.after;
    $("steps").innerHTML = STEPS.map(function (s, i) {
      return '<button type="button" data-step="' + (i + 1) + '" aria-pressed="' + (n === i + 1) + '"><span>0' + (i + 1) + " " + s.name + '</span><span class="' + (b[i] === "pass" ? "" : "fail") + '">A ' + WORD[a[i]] + " · B " + WORD[b[i]] + "</span></button>";
    }).join("");
    $("stepN").textContent = "0" + n + ": " + STEPS[n - 1].name;
    $("la").innerHTML = frame("2291", n); $("lb").innerHTML = frame(S.after, n);
    $("cmp").style.setProperty("--pos", S.pos + "%");
    $("pos").value = S.pos; $("pos").setAttribute("aria-valuetext", S.pos + "% before, " + (100 - S.pos) + "% after");
    var id = S.after + "-P-02.asr";
    $("fact").innerHTML = "<p>A before (2291): 3/3 pass</p><p>B after (" + S.after + "): " + (failing() ? "1/3 pass, 1 fail, 1 not reached" : "3/3 pass") + "</p>" +
      (failing() ? '<p><span class="st fail">✕ FAIL</span> ' + id + "</p><p>click: Timeout 2000ms exceeded. &lt;div class=\"promo-bar\"&gt; intercepts pointer events</p><p>3 of 3 attempts failed. Every attempt is kept.</p>"
        : '<p><span class="st">✓ PASS</span> All 3 assertions passed on the first attempt.</p>') + "<p>Signed import verified.</p>";
    $("ai").innerHTML = failing()
      ? "<p><b>Observed failure.</b> On build 2304 the click on Pay was not delivered at step 02; step 03 was not reached. Build 2291 passed.</p><p class=\"ids\">2304-P-02.asr 2291-P-02.asr</p><p><b>Possible explanation.</b> The runner measured div.promo-bar across the bottom of the screen, over the Pay button. The change summary adds that bar.</p><p class=\"ids\">2304-P-02</p><p><b>Not established.</b> Other phone widths, and whether scrolling frees the button.</p><p><b>Next check.</b> Rerun step 02 at 360 and 430 wide. A person decides.</p>"
      : "<p>Every assertion passed on the first attempt on both builds, so there is nothing to explain. No explanation is generated.</p>";
    $("why").textContent = failing() ? "Approval is unavailable: assertion " + id + " failed. An explanation, however confident, does not change that." : "Nothing blocks approval: the runner recorded 3 of 3 passing on build " + S.after + ".";
    $("approve").textContent = "Approve build " + S.after; $("approve").setAttribute("aria-disabled", String(failing()));
    $("hold").textContent = "Record a hold on " + S.after;
    $("rerun").hidden = S.after === "2305";
    $("out").textContent = S.decision || "";
  }
  document.addEventListener("click", function (e) {
    var t = e.target.closest("button"); if (!t) return;
    if (t.dataset.step) S.step = Number(t.dataset.step);
    else if (t.id === "approve") S.decision = failing() ? "Not approved. The runner's failed assertion blocks sign-off." : "Build " + S.after + " approved by you. In the product your name is stored with the decision.";
    else if (t.id === "hold") S.decision = "Hold recorded on build " + S.after + ".";
    else if (t.id === "rerun") { S.after = "2305"; S.step = 2; S.decision = "Fixed build 2305 imported: the promo bar now sits above the header. Compare again."; }
    else if (t.id === "reset") { S.after = "2304"; S.step = 2; S.pos = 50; S.decision = null; }
    render();
    var again = t.dataset.step ? document.querySelector('[data-step="' + S.step + '"]') : t.id === "rerun" ? $("approve") : null;
    if (again) again.focus();
  });
  $("pos").addEventListener("input", function (e) { S.pos = Number(e.target.value); $("cmp").style.setProperty("--pos", S.pos + "%"); e.target.setAttribute("aria-valuetext", S.pos + "% before, " + (100 - S.pos) + "% after"); });
  render();
})();
