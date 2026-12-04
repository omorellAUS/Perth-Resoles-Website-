// Unit tests for apps-script/Code.gs using simple mocks (node --test apps-script/test/).
import test from "node:test";
import assert from "node:assert/strict";
import { createGas, PRICE_LIST } from "./gas-mock.mjs";

const base = {
  type: "order.paid", via: "thank-you", environment: "sandbox", order_id: "PR-4827",
  square_order_id: "ORDER1", square_payment_id: "PAY1", paid_at: "2026-10-25T06:00:00Z",
  customer_name: "Alex Smith", email: "alex@example.org", phone: "+61412345678",
  service: "Resole: Vibram XS Grip 4.0mm + Toe cap (both shoes)",
  rubber: "Vibram XS Grip", thickness: "4.0mm", rand_repair: "Toe cap", rand_coverage: "Both shoes", pairs: 1,
  shoe_model: "La Sportiva Solution", shoe_size: "EU 41.5", amount_aud: 120,
  dropoff: "Drop off and Pick up at Urban Jungle Climbing Gym", dropoff_key: "urban-jungle",
  receipt_url: "https://squareupsandbox.com/receipt/preview/PAY1",
};
const post = (gas, body) => JSON.parse(gas.context.doPost({ postData: { contents: JSON.stringify(body) } }).getContent());

test("rejects a wrong or missing secret, writes nothing", () => {
  const gas = createGas();
  assert.deepEqual(post(gas, { ...base, auth: "nope" }), { ok: false, error: "unauthorized" });
  assert.deepEqual(post(gas, { ...base }), { ok: false, error: "unauthorized" });
  assert.equal(gas.sheets.get("Orders Tracking").display(4, 1), "");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "");
  assert.equal(gas.drafts.length, 0);
});

test("appends one row with exact column mapping, Price List service name, formula columns untouched", () => {
  const gas = createGas();
  const backupBefore = gas.sheets.get("Backup 2026");
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.ok, true); assert.equal(res.status, "appended"); assert.equal(res.sheet, "Orders Tracking");
  assert.equal(res.row, 4, "goes right after the last Order ID, not after ARRAYFORMULA blanks (getLastRow=1000)");
  assert.equal(res.backup, "Backup 2026");
  const s = gas.sheets.get("Orders Tracking");
  const row = s.getRange(4, 1, 1, 22).getDisplayValues()[0];
  assert.deepEqual(row, ["PR-4827", "Alex Smith", "alex@example.org", "+61412345678", "2026-10-25",
    "Vibram XS Grip 4.0mm - Resole and Toe Cap Repair (pair)", "Vibram XS Grip", "4.0mm", "Toe cap", "Both shoes", "1",
    "La Sportiva Solution", "EU 41.5", "120", "120", "Drop off and Pick up at Urban Jungle Climbing Gym", "Paid", "", "", "",
    "https://squareupsandbox.com/receipt/preview/PAY1",
    "Website order via thank-you (SANDBOX TEST). Square order ORDER1, payment PAY1."]);
  assert.equal(s.get(4, 15).v, null, "O not written"); assert.equal(s.get(4, 19).v, null, "S not written");
  const b = gas.sheets.get("Backup 2026");
  assert.equal(b, backupBefore, "uses the existing Backup 2026 tab");
  assert.deepEqual(b.getRange(2, 1, 1, 22).getDisplayValues()[0], row, "same row copied to Backup 2026");
  assert.equal(b.get(2, 15).v, null, "backup O not written");
  assert.equal(b.get(2, 19).v, null, "backup S not written");
  assert.equal(gas.sheets.has("Test Orders"), false);
});

test("duplicate Order ID with the same payment is skipped (webhook + thank-you page)", () => {
  const gas = createGas();
  assert.equal(post(gas, { ...base, auth: "test-secret" }).status, "appended");
  const again = post(gas, { ...base, via: "webhook", auth: "test-secret" });
  assert.equal(again.status, "duplicate"); assert.equal(again.row, 4);
  assert.equal(gas.sheets.get("Orders Tracking").display(5, 1), "");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "PR-4827");
  assert.equal(gas.sheets.get("Backup 2026").display(3, 1), "", "backup not duplicated");
  assert.equal(gas.drafts.length, 1, "only one draft");
});

test("same 4-digit number but a different Square payment = new row + warning", () => {
  const gas = createGas();
  post(gas, { ...base, auth: "test-secret" });
  const res = post(gas, { ...base, square_payment_id: "PAY2", receipt_url: "https://squareupsandbox.com/receipt/preview/PAY2", auth: "test-secret" });
  assert.equal(res.status, "appended"); assert.equal(res.row, 5);
  const log = gas.sheets.get("Automation Log").toCSV();
  assert.match(log, /WARN,PR-4827,Order number reused/);
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "PR-4827");
  assert.equal(gas.sheets.get("Backup 2026").display(3, 1), "", "backup keeps a single row per Order ID");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 21), "https://squareupsandbox.com/receipt/preview/PAY1");
});

test("every website option maps to a real Price List service (all 28)", () => {
  const gas = createGas();
  const ss = gas.ss;
  const rubbers = [["Unparallel RH", "4.2mm"], ["Unparallel RH", "5.5mm"], ["Vibram XS Grip", "4.0mm"], ["Vibram XS Edge", "4.0mm"]];
  let n = 0;
  for (const [r, t] of rubbers) for (const rand of ["None", "Toe cap", "Half rand", "Full rand"])
    for (const cov of rand === "None" ? [""] : ["Both shoes", "Single shoe only"]) {
      const svc = gas.context.lookupService_(ss, r, t, rand, cov);
      const row = PRICE_LIST.find((p) => p[0] === svc);
      assert.ok(row, `no service for ${r} ${t} ${rand} ${cov}`);
      assert.deepEqual(row.slice(2, 6), [r, t, rand, cov]);
      n++;
    }
  assert.equal(n, 28);
});

test("values outside the dropdowns fall back to Other/None and are logged", () => {
  const gas = createGas();
  const m = gas.context.mapOrder_({ ...base, rubber: "Cheap rubber", thickness: "3mm", rand_repair: "Patch" }, gas.ss);
  assert.equal(m.row[6], "Other"); assert.equal(m.row[7], "Other"); assert.equal(m.row[8], "None"); assert.equal(m.row[9], "");
  assert.equal(m.warnings.length >= 3, true);
});

test("a leftover TEST_MODE property still writes to Orders Tracking, never a test tab", () => {
  const gas = createGas({ props: { TEST_MODE: "true" } });
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.ok, true);
  assert.equal(res.sheet, "Orders Tracking");
  assert.equal(res.row, 4);
  assert.equal(gas.sheets.has("Test Orders"), false);
  assert.equal(gas.sheets.get("Orders Tracking").display(4, 1), "PR-4827");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "PR-4827");
  assert.equal(gas.context.props_().testMode, undefined);
});

test("Gmail DRAFT only (never sent), built from template fields with the new wording", () => {
  const gas = createGas();
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.draft, "created");
  const d = gas.drafts[0];
  assert.equal(d.to, "alex@example.org");
  assert.equal(d.subject, "Thanks for your order - here is what happens next (PR-4827)");
  for (const s of ["Grab a tag and note from the Perth Resoles wooden board at the gym.",
    "Write your name and order number (PR-4827) on the note, attach the tag to your shoes, and hand them in at the counter.",
    "Let us know once they're dropped off by replying to this email or messaging us on Instagram.",
    "3 weeks from when we collect your shoes", "perthresoles@gmail.com", "@perthresoles", "Hi Alex,", "$120.00 AUD"])
    assert.ok(d.text.includes(s), "text missing: " + s);
  assert.ok(d.html.includes("Write your name and order number (<strong>PR-4827</strong>)"));
  assert.ok(!/hills/i.test(d.html + d.text));
});

test("HOME-ADDRESS GUARD: 'Perth Hills' in the shoe model blocks the draft and logs it", () => {
  const gas = createGas();
  const res = post(gas, { ...base, shoe_model: "Solution from perth hills", auth: "test-secret" });
  assert.equal(res.status, "appended"); assert.equal(res.draft, "blocked");
  assert.equal(gas.drafts.length, 0);
  assert.match(gas.sheets.get("Automation Log").toCSV(), /BLOCKED,PR-4827,Email blocked by address guard/);
  assert.match(gas.sheets.get("Automation Log").toCSV(), /Perth Hills/);
});

test("owner's own blocked word (e.g. street name) blocks too; Perth Hills always stays on", () => {
  const gas = createGas({ props: { BLOCKED_WORDS: "Example Street" } });
  assert.equal(post(gas, { ...base, shoe_model: "Solution, Example Street", auth: "test-secret" }).draft, "blocked");
  assert.ok(gas.context.props_().blocked.includes("Perth Hills"));
});

test("Notes are never used in the email; HTML is escaped", () => {
  const gas = createGas();
  const e = gas.context.renderConfirmationEmail_({ ...base, shoe_model: "<script>x</script>", notes: "18 Secret Road Perth Hills" }, "Svc");
  assert.ok(!e.html.includes("<script>x"));
  assert.ok(!e.html.includes("Secret Road") && !e.text.includes("Secret Road"));
});

test("non-Urban-Jungle drop-off: row added, no automated email (manual)", () => {
  const gas = createGas();
  const res = post(gas, { ...base, dropoff: "TBC", dropoff_key: "arrange", auth: "test-secret" });
  assert.equal(res.draft, "skipped (not Urban Jungle)");
  assert.equal(gas.drafts.length, 0);
});

test("header mismatch stops the write", () => {
  const gas = createGas();
  gas.sheets.get("Orders Tracking").set(1, 4, { v: "Mobile", f: "" });
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.ok, false); assert.match(res.error, /Column 4/);
  assert.equal(gas.sheets.get("Orders Tracking").display(4, 1), "");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "");
});

test("missing Orders Tracking tab writes nothing", () => {
  const gas = createGas();
  gas.sheets.delete("Orders Tracking");
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.ok, false);
  assert.match(res.error, /Orders Tracking/);
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "");
  assert.equal(gas.drafts.length, 0);
});

test("Order ID header in the wrong column stops the write", () => {
  const gas = createGas();
  gas.sheets.get("Orders Tracking").set(1, 1, { v: "Reference", f: "" });
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.ok, false);
  assert.match(res.error, /Order ID/);
  assert.equal(gas.sheets.get("Orders Tracking").display(4, 1), "");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "");
});

test("a #REF! on the List Price or Due Date header still writes the order and the backup", () => {
  const gas = createGas();
  const s = gas.sheets.get("Orders Tracking");
  s.set(1, 15, { v: "#REF!", f: s.get(1, 15).f });
  s.set(1, 19, { v: "#REF!", f: s.get(1, 19).f });
  assert.equal(s.display(1, 15), "#REF!");
  assert.equal(s.display(1, 19), "#REF!");
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.ok, true);
  assert.equal(res.status, "appended");
  assert.equal(res.sheet, "Orders Tracking");
  assert.equal(s.display(4, 1), "PR-4827");
  assert.equal(s.get(4, 15).v, null);
  assert.equal(s.get(4, 19).v, null);
  const b = gas.sheets.get("Backup 2026");
  assert.equal(b.display(2, 1), "PR-4827");
  assert.equal(b.get(2, 15).v, null);
  assert.equal(b.get(2, 19).v, null);
  assert.equal(gas.drafts.length, 1);
});

test("an order already on Orders Tracking is copied once onto the yearly backup", () => {
  const gas = createGas();
  const s = gas.sheets.get("Orders Tracking");
  const cols = {
    1: "PR-4827", 2: "Alex Smith", 3: "alex@example.org", 4: "+61412345678", 5: new Date("2026-10-25T06:00:00Z"),
    6: "Vibram XS Grip 4.0mm - Resole and Toe Cap Repair (pair)", 7: "Vibram XS Grip", 8: "4.0mm", 9: "Toe cap",
    10: "Both shoes", 11: 1, 12: "La Sportiva Solution", 13: "EU 41.5", 14: 120, 16: base.dropoff, 17: "Paid",
    21: base.receipt_url, 22: "Website order via thank-you (SANDBOX TEST). Square order ORDER1, payment PAY1.",
  };
  for (const [c, v] of Object.entries(cols)) s.set(4, Number(c), { v, f: "" });
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.status, "duplicate");
  assert.equal(res.row, 4);
  assert.equal(s.display(5, 1), "");
  assert.equal(gas.drafts.length, 0, "a retry does not create another email");
  const b = gas.sheets.get("Backup 2026");
  assert.equal(b.display(2, 1), "PR-4827");
  assert.equal(b.display(2, 2), "Alex Smith");
  assert.equal(b.display(2, 21), base.receipt_url);
  assert.equal(b.get(2, 15).v, null);
  assert.equal(b.get(2, 19).v, null);
  assert.equal(b.display(3, 1), "");
  const again = post(gas, { ...base, via: "webhook", auth: "test-secret" });
  assert.equal(again.status, "duplicate");
  assert.equal(b.display(3, 1), "");
  assert.equal(s.display(2, 2), "Existing One", "existing tracking rows stay put");
});

test("backup appends after existing rows and does not overwrite them", () => {
  const gas = createGas();
  const b = gas.sheets.get("Backup 2026");
  b.set(2, 1, { v: "PR-0001", f: "" });
  b.set(2, 2, { v: "Keep Me", f: "" });
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.status, "appended");
  assert.equal(b.display(2, 1), "PR-0001");
  assert.equal(b.display(2, 2), "Keep Me");
  assert.equal(b.display(3, 1), "PR-4827");
  assert.equal(b.get(3, 15).v, null);
  assert.equal(b.get(3, 19).v, null);
});

test("an Order ID already on the yearly backup is not copied again", () => {
  const gas = createGas();
  const b = gas.sheets.get("Backup 2026");
  b.set(2, 1, { v: "PR-4827", f: "" });
  b.set(2, 2, { v: "Original", f: "" });
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.status, "appended");
  assert.equal(res.backupStatus, "present");
  assert.equal(gas.sheets.get("Orders Tracking").display(4, 1), "PR-4827");
  assert.equal(b.display(2, 2), "Original");
  assert.equal(b.display(3, 1), "");
});

test("Perth dates before 1 Jan 2027 copy to Backup 2026, including earlier years", () => {
  const gas = createGas();
  const res = post(gas, { ...base, order_id: "PR-1001", paid_at: "2026-12-31T15:59:59.000Z", auth: "test-secret" });
  assert.equal(res.backup, "Backup 2026");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "PR-1001");
  assert.equal(gas.sheets.has("Backup 2027"), false);
  const earlier = post(gas, { ...base, order_id: "PR-1002", paid_at: "2025-06-01T02:00:00.000Z", auth: "test-secret" });
  assert.equal(earlier.backup, "Backup 2026");
  assert.equal(gas.sheets.has("Backup 2025"), false);
  assert.equal(gas.sheets.get("Backup 2026").display(3, 1), "PR-1002");
});

test("from 1 Jan 2027 Perth time, a missing yearly backup is created and the row is copied there", () => {
  const gas = createGas();
  const src = gas.sheets.get("Orders Tracking");
  const res = post(gas, { ...base, paid_at: "2026-12-31T16:00:00.000Z", auth: "test-secret" });
  assert.equal(res.ok, true);
  assert.equal(res.backup, "Backup 2027");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "");
  const created = gas.sheets.get("Backup 2027");
  assert.ok(created);
  assert.equal(created.frozen, 1);
  assert.equal(created.get(1, 15).f, src.get(1, 15).f);
  assert.equal(created.get(1, 19).f, src.get(1, 19).f);
  assert.equal(created.getRange(1, 1, 1, 22).getDisplayValues()[0].join("|"),
    src.getRange(1, 1, 1, 22).getDisplayValues()[0].join("|"));
  assert.equal(created.display(2, 1), "PR-4827");
  assert.equal(created.get(2, 15).v, null);
  assert.equal(created.get(2, 19).v, null);
  assert.equal(src.display(4, 1), "PR-4827");
});

test("a bad backup header leaves the Orders Tracking row and the email in place", () => {
  const gas = createGas();
  gas.sheets.get("Backup 2026").set(1, 4, { v: "Mobile", f: "" });
  const res = post(gas, { ...base, auth: "test-secret" });
  assert.equal(res.ok, false);
  assert.match(res.error, /Backup 2026/);
  assert.match(res.error, /Column 4/);
  assert.match(res.error, /Orders Tracking was kept/);
  assert.equal(gas.sheets.get("Orders Tracking").display(4, 1), "PR-4827");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "");
  assert.equal(gas.drafts.length, 1);
  gas.sheets.get("Backup 2026").set(1, 4, { v: "Phone", f: "" });
  const again = post(gas, { ...base, via: "webhook", auth: "test-secret" });
  assert.equal(again.status, "duplicate");
  assert.equal(again.backup, "Backup 2026");
  assert.equal(gas.sheets.get("Orders Tracking").display(5, 1), "");
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "PR-4827");
  assert.equal(gas.sheets.get("Backup 2026").get(2, 15).v, null);
  assert.equal(gas.sheets.get("Backup 2026").get(2, 19).v, null);
  assert.equal(gas.drafts.length, 1, "retry does not send a second email");
});

test("a later Perth year gets its own backup tab", () => {
  const gas = createGas();
  const res = post(gas, { ...base, order_id: "PR-2028", paid_at: "2028-01-01T00:00:00+08:00", auth: "test-secret" });
  assert.equal(res.backup, "Backup 2028");
  const created = gas.sheets.get("Backup 2028");
  const src = gas.sheets.get("Orders Tracking");
  assert.equal(created.get(1, 15).f, src.get(1, 15).f);
  assert.equal(created.get(1, 19).f, src.get(1, 19).f);
  assert.equal(created.display(2, 1), "PR-2028");
  assert.equal(created.get(2, 15).v, null);
  assert.equal(created.get(2, 19).v, null);
  assert.equal(gas.sheets.get("Backup 2026").display(2, 1), "");
});
