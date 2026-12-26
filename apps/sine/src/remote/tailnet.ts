import { isTailscaleIpv4Address } from "@t3tools/tailscale";
import { NodeChildProcess, NodeCrypto, NodeFS, NodeNet, NodeOS } from "../bot/platform.ts";
import { pairLifetime, tailName } from "../../../../divano/macos/native/remotePolicy.mjs";
import { nativeHelper } from "../bot/nativeHelper.ts";
import { localError, need } from "../bot/guards.ts";

export const disconnected = "未能核实 Tailscale 私网，远程审批已关闭。请检查本机客户端和网络。";
export const noCertificate =
  "未能核实私网 HTTPS 证书。请检查 Tailscale 的 MagicDNS、HTTPS 和证书权限。";
export const bindFailed = "无法将远程审批锁定到私网接口，监听已关闭。";
const cli = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
type Interfaces = ReturnType<typeof NodeOS.networkInterfaces>;
export type Endpoint = { name: string; address: string; dns: string; node: string };

export function isTailAddress(value: unknown): value is string {
  return typeof value === "string" && NodeNet.isIPv4(value) && isTailscaleIpv4Address(value);
}

function owner(address: string, interfaces: Interfaces) {
  const matches = Object.entries(interfaces).flatMap(([name, rows]) =>
    (rows ?? []).filter((row) => row.address === address).map((row) => ({ name, row })),
  );
  const match = matches[0];
  if (
    matches.length !== 1 ||
    !match ||
    match.row.internal ||
    match.row.family !== "IPv4" ||
    !/^utun[0-9]+$/u.test(match.name)
  )
    return null;
  return match.name;
}

type Identity = {
  BackendState?: unknown;
  Self?: {
    Online?: unknown;
    ID?: unknown;
    DNSName?: unknown;
    TailscaleIPs?: unknown;
    Expired?: unknown;
  };
  CertDomains?: unknown;
};
export function endpoint(status: Identity, interfaces: Interfaces): Endpoint {
  const peer = status?.Self;
  need(
    status?.BackendState === "Running" &&
      peer?.Online === true &&
      peer.Expired !== true &&
      typeof peer.ID === "string" &&
      peer.ID.length > 0 &&
      Array.isArray(peer.TailscaleIPs),
    disconnected,
  );
  const addresses = peer.TailscaleIPs.filter(isTailAddress);
  const address = addresses[0];
  need(address && addresses.length === 1, disconnected);
  const name = owner(address, interfaces);
  need(name, disconnected);
  const dns =
    typeof peer.DNSName === "string" ? peer.DNSName.toLowerCase().replace(/\.$/u, "") : "";
  need(
    tailName(dns) && Array.isArray(status.CertDomains) && status.CertDomains.includes(dns),
    noCertificate,
  );
  return { name, address, dns, node: peer.ID };
}

export function stillBound(bound: Endpoint, interfaces: Interfaces) {
  return isTailAddress(bound.address) && owner(bound.address, interfaces) === bound.name;
}
export function identical(a: Endpoint, b: Endpoint) {
  return a.name === b.name && a.address === b.address && a.dns === b.dns && a.node === b.node;
}

// The Mac client also hosts a GUI. Never search PATH, invoke a shell, use Serve,
// or expose cert output in argv, stderr, application logs or a temporary file.
function execute(
  command: string,
  args: string[],
  timeout: number,
  signal: AbortSignal,
  issue: string,
) {
  return new Promise<Buffer>((resolve, reject) => {
    NodeChildProcess.execFile(
      command,
      args,
      {
        cwd: "/",
        signal,
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: 256 * 1024,
        encoding: "buffer",
        env: { PATH: "/usr/bin:/bin", HOME: NodeOS.homedir(), TAILSCALE_BE_CLI: "1" },
      },
      (err, out) => {
        if (err) {
          out?.fill(0);
          reject(localError(issue));
        } else resolve(out);
      },
    );
  });
}

// Tailscale emits the leaf and any intermediate certificates, then the key.
// Do not retain CLI output, including on parser, time, identity or key mismatch.
export function certificateMaterial(pem: Buffer, bound: Endpoint, now: number) {
  try {
    const start = pem.lastIndexOf("-----BEGIN ", pem.indexOf("PRIVATE KEY-----"));
    need(start > 0 && pem.indexOf("-----BEGIN CERTIFICATE-----") === 0, noCertificate);
    const cert = pem.subarray(0, start);
    const key = pem.subarray(start);
    const leaf = new NodeCrypto.X509Certificate(cert);
    need(
      leaf.checkHost(bound.dns, { wildcards: false, subject: "never" }) === bound.dns &&
        leaf.validFromDate.getTime() <= now &&
        leaf.validToDate.getTime() > now + pairLifetime &&
        leaf.checkPrivateKey(NodeCrypto.createPrivateKey(key)),
      noCertificate,
    );
    return {
      cert: Buffer.from(cert),
      key: Buffer.from(key),
      expiresAt: leaf.validToDate.getTime(),
    };
  } catch {
    throw localError(noCertificate);
  } finally {
    pem.fill(0);
  }
}

export class MacTailnet {
  private readonly helper = nativeHelper("SineTailnet", bindFailed);
  private pin?: string;
  private readonly clock: () => number;
  constructor(clock: () => number) {
    this.clock = clock;
  }
  private currentBinary() {
    need(NodeOS.platform() === "darwin" && NodeFS.realpathSync.native(cli) === cli, disconnected);
    const st = NodeFS.lstatSync(cli, { bigint: true });
    need(st.isFile() && (st.mode & 0o022n) === 0n, disconnected);
    return [st.dev, st.ino, st.ctimeNs].join("/");
  }
  async inspect(signal: AbortSignal): Promise<Endpoint> {
    const pin = this.currentBinary();
    if (this.pin !== pin) {
      await execute(
        "/usr/bin/codesign",
        [
          "--verify",
          "--strict",
          '-R=anchor apple generic and certificate leaf[subject.OU] = "W5364U7YZB"',
          cli,
        ],
        4000,
        signal,
        disconnected,
      );
      need(this.currentBinary() === pin, disconnected);
      this.pin = pin;
    }
    const status = await execute(
      cli,
      ["status", "--json", "--peers=false"],
      1800,
      signal,
      disconnected,
    );
    return endpoint(JSON.parse(status.toString("utf8")), NodeOS.networkInterfaces());
  }
  connected(bound: Endpoint) {
    return stillBound(bound, NodeOS.networkInterfaces());
  }
  async certificate(bound: Endpoint, signal: AbortSignal) {
    need(this.pin === this.currentBinary() && this.connected(bound), disconnected);
    await this.helper.prepare(signal);
    need(this.pin === this.currentBinary() && this.connected(bound), disconnected);
    const pem = await execute(
      cli,
      ["cert", "--cert-file=-", "--key-file=-", bound.dns],
      26000,
      signal,
      noCertificate,
    );
    return certificateMaterial(pem, bound, this.clock());
  }
  bind(server: NodeNet.Server, bound: Endpoint) {
    // Node has no public IP_BOUND_IF option. Pin the inherited descriptor
    // before the first accept, and fail closed on a runtime without this fd.
    const fd = (server as { _handle?: { fd?: number } })._handle?.fd;
    need(fd !== undefined && Number.isInteger(fd) && fd >= 3 && this.connected(bound), bindFailed);
    const helper = this.helper.ready();
    const r = NodeChildProcess.spawnSync(helper, [bound.name, bound.address], {
      cwd: "/",
      env: {},
      stdio: ["ignore", "ignore", "ignore", fd],
      timeout: 750,
      killSignal: "SIGKILL",
    });
    need(r.status === 0 && !r.error && this.helper.ready() === helper, bindFailed);
  }
}
