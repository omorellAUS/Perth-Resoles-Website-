// Checkout must not be created unless the email typed on the order form is on the payment link,
// and the paid order must keep that form email even if Square has a different buyer email.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker, { validateOrder } from "./worker.js";
import { buildPaidOrder } from "./orders.js";

const FORM_EMAIL = "person@example.com";

function orderBody(extra = {}) {
  return {
    rubber: "vibram-xs-grip",
    rand: "none",
    rand_coverage: "",
    shoe_model: "La Sportiva Solution",
    shoe_size: "EU 41.5",
    dropoff: "urban-jungle",
    customer_name: "Test Customer",
    email: FORM_EMAIL,
    phone: "",
    expected_total: 80,
    ...extra,
  };
}

function memoryKv() {
  const map = new Map();
  return {
    map,
    async get(key, type) {
      if (!map.has(key)) return null;
      const value = map.get(key);
      return type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) { map.set(key, value); },
  };
}

function testEnv(extra = {}) {
  return {
    SQUARE_ACCESS_TOKEN: "test-token",
    SQUARE_ENV: "sandbox",
    SQUARE_LOCATION_ID: "LOC_TEST",
    SQUARE_DRY_RUN: "false",
    SITE_URL: "https://www.perthresoles.com.au",
    ORDER_STATE: memoryKv(),
    ...extra,
  };
}

async function postCheckout(env, body) {
  const res = await worker.fetch(new Request("https://www.perthresoles.com.au/api/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }), env);
  return { status: res.status, data: await res.json() };
}

function squareError(field) {
  return Response.json({
    errors: [{ category: "INVALID_REQUEST_ERROR", code: "INVALID_VALUE", field, detail: "rejected" }],
  }, { status: 400 });
}

function squareLink() {
  return Response.json({
    payment_link: { id: "link_test", order_id: "ord_test", url: "https://square.example/pay" },
  });
}

describe("order form email is required to pay", { concurrency: false }, () => {
  let restore = () => {};

  beforeEach(() => {
    restore = () => {};
  });
  afterEach(() => {
    restore();
  });

  function installFetch(onLink) {
    const original = globalThis.fetch;
    const links = [];
    globalThis.fetch = async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : null;
      const u = String(url);
      if (u.includes("/v2/orders/search")) return Response.json({ orders: [] });
      if (u.includes("/v2/online-checkout/payment-links")) {
        links.push(body);
        return onLink(body, links);
      }
      if (u.includes("/v2/customers/")) {
        return Response.json({ customer: { email_address: "profile@example.com", given_name: "Pat", family_name: "Lee" } });
      }
      return Response.json({ errors: [{ code: "UNEXPECTED_FETCH", field: u }] }, { status: 500 });
    };
    restore = () => { globalThis.fetch = original; };
    return links;
  }

  it("rejects an empty or invalid email before any payment link is created", async () => {
    for (const email of ["", "   ", "not-an-email", "a@b.c"]) {
      const links = installFetch(() => squareLink());
      const { status, data } = await postCheckout(testEnv(), orderBody({ email }));
      assert.equal(status, 400, email);
      assert.equal(data.fields.email, "Please enter a valid email address.");
      assert.equal(data.url, undefined);
      assert.equal(links.length, 0, email);
      restore();
    }
  });

  it("rejects a tampered price before any payment link is created", async () => {
    const links = installFetch(() => squareLink());
    const { status, data } = await postCheckout(testEnv(), orderBody({ expected_total: 1 }));
    assert.equal(status, 409);
    assert.equal(data.url, undefined);
    assert.equal(links.length, 0);
  });

  it("sends the normalised form email on the payment link and stores that same email", async () => {
    const links = installFetch(() => squareLink());
    const env = testEnv();
    const { status, data } = await postCheckout(env, orderBody({ email: "  Person@Example.com ", phone: "0412 345 678" }));
    assert.equal(status, 200);
    assert.equal(links.length, 1);
    assert.equal(links[0].pre_populated_data.buyer_email, "person@example.com");
    assert.equal(links[0].pre_populated_data.buyer_phone_number, "+61412345678");
    const saved = JSON.parse(env.ORDER_STATE.map.get("ref:" + data.ref));
    assert.equal(saved.email, "person@example.com");
  });

  it("does not turn an unrelated Square error into a checkout", async () => {
    const links = installFetch(() => squareError("order.line_items"));
    const { status, data } = await postCheckout(testEnv(), orderBody());
    assert.equal(links.length, 1);
    assert.equal(links[0].pre_populated_data.buyer_email, FORM_EMAIL);
    assert.equal(status, 502);
    assert.equal(data.url, undefined);
  });

  it("does not open checkout when Square rejects the prefilled form email", async () => {
    const links = installFetch(() => squareError("pre_populated_data.buyer_email"));
    const env = testEnv();
    const { status, data } = await postCheckout(env, orderBody());
    assert.equal(links.length, 1);
    assert.equal(links[0].pre_populated_data.buyer_email, FORM_EMAIL);
    assert.equal(status, 400);
    assert.equal(data.url, undefined);
    assert.equal(data.fields.email, "Please enter a valid email address.");
    assert.equal(env.ORDER_STATE.map.size, 0);
  });

  it("does not open checkout when Square rejects the whole prefilled block", async () => {
    const links = installFetch(() => squareError("pre_populated_data"));
    const { status, data } = await postCheckout(testEnv(), orderBody());
    assert.equal(links.length, 1);
    assert.equal(links[0].pre_populated_data.buyer_email, FORM_EMAIL);
    assert.equal(status, 400);
    assert.equal(data.url, undefined);
  });

  it("does not drop the form email when Square rejects both the prefilled email and phone", async () => {
    const links = installFetch(() => Response.json({
      errors: [
        { code: "INVALID_VALUE", field: "pre_populated_data.buyer_email" },
        { code: "INVALID_VALUE", field: "pre_populated_data.buyer_phone_number" },
      ],
    }, { status: 400 }));
    const { status, data } = await postCheckout(testEnv(), orderBody({ phone: "0412 345 678" }));
    assert.equal(links.length, 1);
    assert.equal(status, 400);
    assert.equal(data.url, undefined);
    assert.equal(data.fields.email, "Please enter a valid email address.");
  });

  it("retries without the optional phone and still requires the form email", async () => {
    const links = installFetch(() => links.length === 1
      ? squareError("pre_populated_data.buyer_phone_number")
      : squareLink());
    const env = testEnv();
    const { status, data } = await postCheckout(env, orderBody({ phone: "0412 345 678" }));
    assert.equal(status, 200);
    assert.equal(links.length, 2);
    assert.equal(links[1].pre_populated_data.buyer_email, FORM_EMAIL);
    assert.equal(links[1].pre_populated_data.buyer_phone_number, undefined);
    assert.equal(JSON.parse(env.ORDER_STATE.map.get("ref:" + data.ref)).email, FORM_EMAIL);
  });

  it("attaches the form email to the paid order, not a different Square buyer email", async () => {
    installFetch(() => Response.json({ customer: { email_address: "profile@example.com" } }));
    const paid = await buildPaidOrder(
      { SQUARE_ENV: "sandbox", SQUARE_ACCESS_TOKEN: "test-token" },
      {
        id: "ord_test",
        reference_id: "PR-1234",
        metadata: {
          order_ref: "PR-1234", rubber_key: "vibram-xs-grip", rand_key: "none",
          dropoff_key: "urban-jungle", shoe_model: "Solution", shoe_size: "EU 41.5",
        },
        line_items: [{ name: "Resole", quantity: "1", note: "Customer: Test Customer" }],
        total_money: { amount: 8000, currency: "AUD" },
      },
      {
        id: "pay_test",
        customer_id: "CUS_TEST",
        status: "COMPLETED",
        buyer_email_address: "someone-else@example.com",
        amount_money: { amount: 8000, currency: "AUD" },
        updated_at: "2026-11-30T00:00:00Z",
      },
      { customer_name: "Test Customer", email: FORM_EMAIL, phone: "" },
      "webhook",
    );
    assert.equal(paid.email, FORM_EMAIL);
  });

  it("falls back to Square's buyer email only when no form email was saved", async () => {
    const paid = await buildPaidOrder(
      { SQUARE_ENV: "sandbox" },
      {
        id: "ord_test",
        reference_id: "PR-1234",
        metadata: { order_ref: "PR-1234", rubber_key: "vibram-xs-grip", rand_key: "none", dropoff_key: "urban-jungle" },
        line_items: [{ name: "Resole", quantity: "1" }],
        total_money: { amount: 8000, currency: "AUD" },
      },
      {
        id: "pay_test",
        status: "COMPLETED",
        buyer_email_address: "square@example.com",
        amount_money: { amount: 8000, currency: "AUD" },
      },
      null,
      "webhook",
    );
    assert.equal(paid.email, "square@example.com");
  });

  it("validateOrder still accepts a blank phone and a real email", () => {
    const { errors, order } = validateOrder(orderBody({ phone: "" }));
    assert.deepEqual(errors, {});
    assert.equal(order.email, FORM_EMAIL);
    assert.equal(order.phone_e164, undefined);
  });
});
