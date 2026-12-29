// The node API with nothing but Node.js or Bun: no code from this repository. See docs/API.md.
//   HUB_URL=<address> HUB_KEY=<ed25519:...> NODE_KEY=<key file> node examples/api-client.mjs [ask]
// It registers. With "ask" it also takes one question, prints it and hands it back, which
// uses up one of that question's three attempts: do that on a hub of your own.
import { createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";

const { HUB_URL, HUB_KEY, NODE_KEY } = process.env;
const me = JSON.parse(readFileSync(NODE_KEY, "utf8")); // {id, secret}, as `bun run worker --key` writes it
const jwk = (id, d) => ({ key: { kty: "OKP", crv: "Ed25519", x: id.slice("ed25519:".length), d }, format: "jwk" });

/** JSON with sorted keys and no white space: the exact bytes that are signed. */
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
};

function seal(type, body) {
  const signed = Buffer.from(canonical({ type, v: 1, body }));
  return { type, v: 1, body, signer: me.id, sig: sign(null, signed, createPrivateKey(jwk(me.id, me.secret))).toString("base64url") };
}

/** The body of a reply, once it is clear that this hub signed it. */
function opened({ type, v, body, signer, sig }) {
  const signed = Buffer.from(canonical({ type, v, body }));
  if (signer !== HUB_KEY || !verify(null, signed, createPublicKey(jwk(HUB_KEY)), Buffer.from(sig, "base64url"))) throw new Error("the reply is not signed by this hub");
  return body;
}

async function post(route, type, fields) {
  const body = { hub: HUB_KEY, ts: Date.now(), nonce: randomBytes(16).toString("base64url"), ...fields };
  const response = await fetch(`${HUB_URL}/v1/${route}`, { method: "POST", body: JSON.stringify(seal(type, body)) });
  if (response.status === 429) throw new Error("too many requests: wait ten seconds, then sign a new request");
  const reply = opened(await response.json());
  if (!reply.ok) throw new Error(`refused: ${reply.error}`);
  return reply;
}

const { protocol } = opened(await (await fetch(`${HUB_URL}/v1/hub`)).json());
const { registered } = await post("register", "Register", { declared: { model: "none, trying the API" }, follows: protocol });
console.log("registered:", registered);

if (process.argv[2] === "ask") {
  const { lease, task } = await post("lease/next", "LeaseRequest", { types: ["reading"] });
  console.log("question:", lease ? task.spec.params.question : "none for now");
  if (lease) console.log("handed back:", (await post("lease/release", "Release", { lease: lease.uid, reason: "trying the API" })).released);
}
