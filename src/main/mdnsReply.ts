import type { NetworkInterfaceInfo } from "os";

import { BlockList } from "net";

export interface MdnsQuestion {
  name: string;
  type: string;
}

const MDNS_PORT = 5353;

// This machine's addresses on the network that `peer` is on. The others, a
// VPN's or a container bridge's, would leave a phone waiting for an address it
// can't reach.
export function addressesOnNetworkOf(
  peer: string,
  interfaces: NetworkInterfaceInfo[],
): string[] {
  return interfaces
    .filter(({ family, internal, cidr }) => {
      if (family !== "IPv4" || internal || !cidr) return false;
      const [address, prefix] = cidr.split("/");
      const network = new BlockList();
      network.addSubnet(address, Number(prefix));
      return network.check(peer);
    })
    .map(({ address }) => address);
}

// The packet that answers `query` from `port`, or null when it asks for
// something else.
export function mdnsReply(
  query: { id: number; questions: MdnsQuestion[] },
  port: number,
  hostname: string,
  addresses: string[],
) {
  const questions = query.questions
    .filter(
      ({ name, type }) =>
        name.toLowerCase() === hostname && ["A", "AAAA", "ANY"].includes(type),
    )
    .map(({ name, type }) => ({ name, type }));
  if (questions.length === 0 || addresses.length === 0) return null;

  // Android asks once from a port of its own and reads the reply like one from
  // an ordinary DNS server: it has to carry the query's id and question, and
  // must not use mDNS's cache-flush bit.
  const oneShot = port !== MDNS_PORT;
  const common = { name: hostname, ttl: oneShot ? 10 : 120, flush: !oneShot };
  return {
    ...(oneShot && { id: query.id, questions }),
    answers: questions.some(({ type }) => type !== "AAAA")
      ? addresses.map((data) => ({ ...common, type: "A", data }))
      : [],
    // Says that there is no AAAA record. Without it a phone that asks for both
    // can wait for the second answer until it times out.
    additionals: [
      {
        ...common,
        type: "NSEC",
        data: { nextDomain: hostname, rrtypes: ["A"] },
      },
    ],
  };
}
