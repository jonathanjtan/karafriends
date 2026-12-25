import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { addressesOnNetworkOf, mdnsReply } from "./mdnsReply.ts";

const HOST = "karafriends.local";
const ADDRESSES = ["192.168.1.23"];
const reply = (questions: [string, string][], port = 5353) =>
  mdnsReply(
    { id: 77, questions: questions.map(([type, name]) => ({ type, name })) },
    port,
    HOST,
    ADDRESSES,
  );
const answered = (questions: [string, string][], port?: number) =>
  reply(questions, port)?.answers.map(({ type, data }) => `${type} ${data}`);

function iface(cidr: string, family: "IPv4" | "IPv6" = "IPv4") {
  const internal = cidr.startsWith("127.");
  return { address: cidr.split("/")[0], cidr, family, internal } as any;
}

test("answers wherever in the packet, and in whatever case, it is asked", () => {
  for (const questions of [
    [["A", HOST]],
    [["ANY", HOST]],
    [["A", "Karafriends.local"]],
    [
      ["AAAA", HOST],
      ["A", HOST],
    ],
    [
      ["PTR", "_airplay._tcp.local"],
      ["A", HOST],
    ],
  ] as [string, string][][]) {
    assert.deepEqual(answered(questions), ["A 192.168.1.23"]);
  }
});

test("says there is no IPv6 address instead of keeping quiet", () => {
  assert.deepEqual(answered([["AAAA", HOST]]), []);
  assert.deepEqual(reply([["AAAA", HOST]])?.additionals[0].data, {
    nextDomain: HOST,
    rrtypes: ["A"],
  });
});

test("ignores questions about anything else", () => {
  assert.equal(reply([]), null);
  assert.equal(reply([["TXT", HOST]]), null);
  assert.equal(reply([["A", "other.local"]]), null);
});

test("answers a one-shot query the way an ordinary DNS server would", () => {
  const { id, questions, answers } = reply([["A", HOST]], 40123)!;
  assert.deepEqual([id, questions], [77, [{ type: "A", name: HOST }]]);
  assert.deepEqual([answers[0].flush, answers[0].ttl], [false, 10]);
  assert.equal(reply([["A", HOST]])!.id, undefined);
});

test("only offers addresses on the network the question came from", () => {
  const interfaces = [
    iface("127.0.0.1/8"),
    iface("172.17.0.1/16"),
    iface("10.8.0.2/24"),
    iface("fe80::1c2b:3d4e:5f6a:7b8c/64", "IPv6"),
    iface("192.168.1.23/24"),
    { ...iface("192.168.1.24/24"), cidr: null },
  ];
  const near = (peer: string) => addressesOnNetworkOf(peer, interfaces);
  assert.deepEqual(near("192.168.1.99"), ["192.168.1.23"]);
  assert.deepEqual(near("10.8.0.7"), ["10.8.0.2"]);
  assert.deepEqual(near("8.8.8.8"), []);
});
