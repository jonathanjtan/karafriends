import { networkInterfaces } from "os";

// IPv4 only: these go into links and QR codes, and a phone can't open a
// link-local IPv6 address, which needs an interface id.
export default function ipAddresses() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((iface) => iface && !iface.internal && iface.family === "IPv4")
    .map((iface) => iface!.address);
}
