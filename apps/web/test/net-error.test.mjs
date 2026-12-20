// Raw socket errors read as words; a missing broker socket is a setup step, not an outage.
import test from "node:test";
import assert from "node:assert/strict";
import { netError } from "../src/net-error.js";

test("a missing broker socket is «not installed», other socket errors are named", () => {
  assert.equal(netError("connect ENOENT /run/griffin/broker.sock").missing, true);
  assert.equal(netError("connect ECONNREFUSED 127.0.0.1:8080").missing, undefined);
  assert.notEqual(netError("connect ECONNREFUSED 127.0.0.1:8080").text, "connect ECONNREFUSED 127.0.0.1:8080");
  assert.notEqual(netError("getaddrinfo ENOTFOUND sandbox").text, "getaddrinfo ENOTFOUND sandbox");
  assert.equal(netError("command not found").text, "command not found");
  assert.equal(netError(undefined).text, "");
});
