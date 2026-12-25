import { createSocket } from "dgram";
import { EventEmitter } from "events";
import mdns from "multicast-dns";
import { networkInterfaces } from "os";

import { HOSTNAME } from "../common/constants";
import { addressesOnNetworkOf, mdnsReply } from "./mdnsReply";

export default function setupMdns() {
  // On a Mac the system's own responder listens on this port too, hence
  // reuseAddr.
  const socket = createSocket({ type: "udp4", reuseAddr: true });
  const mdnsObj = mdns({ socket });
  // The mDNS socket is an EventEmitter; an unhandled "error" event (e.g. a
  // transient network/socket error) would throw and take down the whole app.
  // mDNS is best-effort discovery, so log and keep running instead. (The
  // multicast-dns typings only declare the "query" event, hence the cast.)
  (mdnsObj as unknown as EventEmitter).on("error", (err: unknown) => {
    console.error("mDNS error:", err);
  });
  // It also lists the network interfaces from a timer of its own, which throws
  // while the process is out of file descriptors.
  const { update } = mdnsObj;
  mdnsObj.update = () => {
    try {
      update();
    } catch (err) {
      console.error("mDNS could not list the network interfaces:", err);
    }
  };
  mdnsObj.on("query", (query, peer) => {
    try {
      const addresses = addressesOnNetworkOf(
        peer.address,
        Object.values(networkInterfaces()).flatMap((iface) => iface ?? []),
      );
      const reply = mdnsReply(query, peer.port, HOSTNAME, addresses);
      if (reply === null) return;
      if (reply.id === undefined) {
        // Multicast leaves by one interface only, and the default one can be a
        // VPN rather than the network the question came from.
        socket.setMulticastInterface(addresses[0]);
        mdnsObj.respond(reply);
      } else {
        mdnsObj.respond(reply, peer);
      }
    } catch (err) {
      // Runs in an event-emitter callback, so a throw here is uncaught.
      console.error("Failed to respond to mDNS query:", err);
    }
  });
}
