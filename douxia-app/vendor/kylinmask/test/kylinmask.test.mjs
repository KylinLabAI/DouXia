// Smoke test for the KylinMask Node addon. Run after `npm run build`.
// Vendored copy: entry points to lib/ (CommonJS build) and covers the
// vendored structured-masking binding (maskJson).
import assert from "assert";
import { Engine, version } from "../lib/index.js";

console.log("version:", version());

const eng = new Engine();
assert.strictEqual(eng.mask("电话 13812345678"), "电话 138****5678");
assert.ok(eng.mask("邮箱 a.b@c.com").endsWith("a****@c.com"));

const batch = eng.maskBatch(["13812345678", "13900001111"]);
assert.strictEqual(batch[0], "138****5678");

const st = eng.stream();
let acc = "";
acc += st.push("A".repeat(200) + "138");
acc += st.push("12345678尾");
acc += st.finish();
assert.ok(acc.includes("138****5678"));
assert.ok(acc.includes("尾"));

// Structured (key-based) masking via the logger-v1 profile.
const profile = JSON.stringify({
  include_builtin: false,
  rules: [],
  structured: {
    key_denylist: ["password", "api_key"],
    value_mask: "***",
    max_depth: 64,
  },
});
const seng = new Engine(profile);
const masked = JSON.parse(
  seng.maskJson(JSON.stringify({ password: "s3cret", nested: { api_key: "k" }, ok: 1 }))
);
assert.strictEqual(masked.password, "***");
assert.strictEqual(masked.nested.api_key, "***");
assert.strictEqual(masked.ok, 1);
// Case-insensitive key matching.
const ci = JSON.parse(seng.maskJson(JSON.stringify({ Password: "p", API_KEY: "k" })));
assert.strictEqual(ci.Password, "***");
assert.strictEqual(ci.API_KEY, "***");

console.log("Node SDK smoke test PASSED");
