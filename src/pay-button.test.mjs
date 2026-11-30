// The Pay control must be unable to submit until the order form, including a real email, is valid.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PAGE = pathToFileURL(path.resolve("index.html")).href;

function startChrome(userDataDir) {
  const chrome = spawn("google-chrome", [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--no-first-run",
    `--user-data-dir=${userDataDir}`,
    "--remote-debugging-port=0",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const port = new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("Chrome did not open a DevTools port")), 20000);
    chrome.stderr.on("data", (chunk) => {
      buf += chunk.toString();
      const match = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited before DevTools was ready (${code})`));
    });
  });
  return { chrome, port };
}

async function connect(port) {
  let list;
  for (let i = 0; i < 40; i++) {
    try {
      list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      if (list.some((t) => t.type === "page" && t.webSocketDebuggerUrl)) break;
    } catch { /* Chrome is still starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const waits = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const wait of waits) if (wait.method === msg.method) wait.resolve(msg.params);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
  const waitFor = (method) => new Promise((resolve) => waits.push({ method, resolve }));
  return { ws, send, waitFor };
}

async function evaluate(send, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text + " " + JSON.stringify(result.exceptionDetails.exception));
  }
  return result.result.value;
}

describe("Pay button cannot submit without a valid email", { concurrency: false }, () => {
  it("keeps Pay disabled and does not submit until the form email is valid", { timeout: 60000 }, async () => {
    const userDataDir = await mkdtemp(path.join(tmpdir(), "perth-pay-"));
    const { chrome, port } = startChrome(userDataDir);
    try {
      const { send, waitFor, ws } = await connect(await port);
      await send("Page.enable");
      const loaded = waitFor("Page.loadEventFired");
      await send("Page.navigate", { url: PAGE });
      await loaded;

      const initial = await evaluate(send, `(() => {
        const pay = document.getElementById("pay");
        const form = document.getElementById("order-form");
        window.__submits = 0;
        window.__posts = [];
        form.addEventListener("submit", () => { window.__submits++; });
        window.fetch = async (url, init) => {
          window.__posts.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
          return new Response(JSON.stringify({ error: "stopped in test" }), {
            status: 422,
            headers: { "content-type": "application/json" },
          });
        };
        pay.click();
        return { disabled: pay.disabled, submits: window.__submits, posts: window.__posts.length };
      })()`);
      assert.equal(initial.disabled, true, "Pay must start disabled");
      assert.equal(initial.submits, 0, "clicking disabled Pay must not submit");
      assert.equal(initial.posts, 0, "clicking disabled Pay must not call checkout");

      const invalid = await evaluate(send, `(() => {
        const set = (id, value) => {
          const el = document.getElementById(id);
          el.value = value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        };
        set("shoe-model", "La Sportiva Solution");
        set("shoe-size", "EU 41.5");
        set("customer-name", "Alex Smith");
        set("email", "not-an-email");
        set("phone", "");
        const email = document.getElementById("email");
        email.dispatchEvent(new Event("blur", { bubbles: true }));
        const pay = document.getElementById("pay");
        pay.click();
        const err = document.getElementById("email-err");
        return {
          disabled: pay.disabled,
          submits: window.__submits,
          posts: window.__posts.length,
          emailError: err.textContent,
          emailErrorHidden: err.classList.contains("hidden"),
        };
      })()`);
      assert.equal(invalid.disabled, true);
      assert.equal(invalid.submits, 0);
      assert.equal(invalid.posts, 0);
      assert.equal(invalid.emailErrorHidden, false);
      assert.match(invalid.emailError, /valid email/i);

      await send("Runtime.evaluate", { expression: `document.getElementById("email").focus()` });
      await send("Input.dispatchKeyEvent", {
        type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r",
      });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      const afterEnter = await evaluate(send, `({ submits: window.__submits, posts: window.__posts.length, disabled: document.getElementById("pay").disabled })`);
      assert.equal(afterEnter.disabled, true);
      assert.equal(afterEnter.posts, 0, "Enter on an invalid email must not start checkout");

      const valid = await evaluate(send, `(() => {
        const email = document.getElementById("email");
        email.value = "  Person@Example.com  ";
        email.dispatchEvent(new Event("input", { bubbles: true }));
        const pay = document.getElementById("pay");
        const phone = document.getElementById("phone");
        return { disabled: pay.disabled, phoneRequired: phone.required };
      })()`);
      assert.equal(valid.disabled, false, "a valid email and the other required fields enable Pay");
      assert.equal(valid.phoneRequired, false, "phone stays optional");

      await evaluate(send, `document.getElementById("pay").click()`);
      const posted = await evaluate(send, `window.__posts`);
      assert.equal(posted.length, 1);
      assert.equal(posted[0].url.endsWith("/api/checkout"), true);
      assert.equal(posted[0].body.email, "Person@Example.com");
      assert.equal(posted[0].body.phone, "");

      const cleared = await evaluate(send, `(() => {
        const email = document.getElementById("email");
        email.value = "";
        email.dispatchEvent(new Event("input", { bubbles: true }));
        const before = window.__posts.length;
        document.getElementById("pay").click();
        return { disabled: document.getElementById("pay").disabled, posts: window.__posts.length - before };
      })()`);
      assert.equal(cleared.disabled, true);
      assert.equal(cleared.posts, 0);
      ws.close();
    } finally {
      chrome.kill("SIGKILL");
      await new Promise((r) => setTimeout(r, 300));
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
