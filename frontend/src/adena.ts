// Adena wallet integration (window.adena browser extension).
// Writes are signed by the user's own wallet — no keys on any server.

import { CHAIN_ID, REALM, RPC_URL } from "./gno";

interface AdenaAccountResponse {
  code?: number;
  message?: string;
  data?: { address?: string; chainId?: string };
  address?: string;
  chainId?: string;
}

interface AdenaTxResponse {
  code?: number;
  status?: string;
  message?: string;
  data?: { hash?: string; height?: string | number };
}

declare global {
  interface Window {
    adena?: {
      AddEstablish: (siteName: string, chainId?: string) => Promise<unknown>;
      GetAccount: () => Promise<AdenaAccountResponse>;
      DoContract: (
        tx: unknown,
        options?: unknown
      ) => Promise<AdenaTxResponse>;
    };
  }
}

export const ADENA_INSTALL_URL = "https://adena.app";

export function hasAdena(): boolean {
  return typeof window !== "undefined" && !!window.adena;
}

export interface ConnectedWallet {
  address: string;
  /** Adena's active chain id, when reported. DoContract still switches to Onyx via networkInfo. */
  chainId?: string;
}

export async function connectAdena(): Promise<ConnectedWallet> {
  if (!window.adena) {
    throw new Error("Adena wallet not found. Install the Adena extension to sign transactions.");
  }
  type EstRes = { code?: number; message?: string } | undefined;
  const estOk = (e: EstRes) =>
    !e || typeof e.code !== "number" || e.code === 0 || e.code === 4001; // 4001 = already connected
  let est: EstRes;
  try {
    est = (await window.adena.AddEstablish("OxLend", CHAIN_ID)) as EstRes;
    if (!estOk(est)) {
      // Some Adena builds reject unknown chains here; retry without chainIds
      // (DoContract networkInfo still switches to Onyx at signing time).
      const retry = (await window.adena.AddEstablish("OxLend")) as EstRes;
      if (estOk(retry)) est = retry;
    }
  } catch {
    est = (await window.adena.AddEstablish("OxLend")) as EstRes;
  }
  if (!estOk(est)) {
    throw new Error(est?.message || `Adena connection failed (code ${est?.code})`);
  }
  const res = await window.adena.GetAccount();
  const address = res?.data?.address || res?.address || "";
  if (!address) throw new Error("No account returned by Adena.");
  return { address, chainId: res?.data?.chainId || res?.chainId };
}

export interface TxResult {
  hash: string;
  height: string;
}

/** Call a realm function via Adena (prompts the user to approve). */
export async function callRealm(
  caller: string,
  func: string,
  args: string[]
): Promise<TxResult> {
  if (!window.adena) {
    throw new Error("Adena wallet not found. Install the Adena extension to sign transactions.");
  }
  // Start Adena first so a synchronous throw there cannot orphan the timer.
  const txPromise = window.adena.DoContract({
    messages: [
      {
        type: "/vm.m_call",
        value: {
          caller,
          send: "",
          pkg_path: REALM,
          func,
          args,
        },
      },
    ],
    // Documented DoContract params only (messages/memo/networkInfo);
    // Adena prompts for fee/gas in its approval popup.
    networkInfo: { chainId: CHAIN_ID, rpcUrl: RPC_URL },
  } as Parameters<NonNullable<Window["adena"]>["DoContract"]>[0]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            "Timed out waiting for Adena (3 min) — the popup may have been dismissed. Check Adena history before retrying."
          )
        ),
      180_000
    );
  });
  let res: AdenaTxResponse;
  try {
    res = await Promise.race([txPromise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  // Documented success shape: {code:0, status:"success", data:{hash,height}}.
  // Older Adena may omit code/status or return a flat {hash,height} — then a
  // hash alone is the success evidence. Coerce code/status leniently.
  const flat = res as unknown as { hash?: string; height?: string | number };
  const hash = res?.data?.hash || flat?.hash || "";
  const codeOk =
    res?.code === undefined || res.code === null || Number(res.code) === 0;
  const statusOk =
    res?.status === undefined ||
    String(res.status).toLowerCase() === "success";
  if (!hash || !codeOk || !statusOk) {
    throw new Error(
      res?.message ||
        `Transaction was not confirmed by Adena (code ${res?.code}, status ${res?.status})`
    );
  }
  return {
    hash,
    height: String(res?.data?.height ?? flat?.height ?? ""),
  };
}

function shellQuote(s: string): string {
  return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$").replace(/`/g, "\\`") + '"';
}

export function gnokeyCommand(func: string, args: string[]): string {
  const argFlags = args.map((a) => `-args ${shellQuote(a)}`).join(" ");
  return `gnokey maketx call -pkgpath ${shellQuote(REALM)} -func ${shellQuote(func)} ${argFlags} -gas-fee 2000ugnot -gas-wanted 3000000 -broadcast -chainid ${CHAIN_ID} -remote ${RPC_URL} <your-key>`;
}
