declare module "multicast-dns" {
  import { RemoteInfo, Socket } from "dgram";

  export default function mdns(options: { socket: Socket }): {
    on(
      packetType: "query",
      callback: (
        query: {
          id: number;
          questions: {
            name: string;
            type: string;
          }[];
        },
        peer: RemoteInfo,
      ) => void,
    ): void;
    // Goes to everyone on the network when there is no peer.
    respond(packet: object, peer?: RemoteInfo): void;
    // Joins the multicast group on interfaces that have come up.
    update(): void;
  };
}
