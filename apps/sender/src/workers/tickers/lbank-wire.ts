/**
 * LBank V3 public `tick` (verified live 2026-12-13): same socket and framing as
 * the depth worker (`src/workers/lbank.ts`). At most **10 pairs per subscribe
 * frame** — a frame of 11 or 30 is dropped silently (nothing acked, nothing
 * streams). Each pair is acked on its own (`data.code` 200, 40002 unknown);
 * every pair pushes its ticker right after the ack, then on change (BTC ~2/s).
 * 100 pairs on one connection all streamed.
 * Push: `{"tps":{"t":"tick","p":{"pairs":["BTC_USDT"]}},"data":{"s":"BTC_USDT","p":"47860.66",...}}`
 * (`p` = last trade).
 */
export {
    LBANK_WS_URL,
    MAX_PAIRS_PER_FRAME,
    pairForSymbol as pairFor,
    pingFrame,
    pongFrame,
} from "../lbank";

const frame = (op: "sub" | "unsub", pairs: string[], tid: string): string =>
    JSON.stringify({
        op,
        ts: Date.now(),
        tid,
        tps: [{ t: "tick", ch: "spot", p: { pairs } }],
    });

export const subscribeFrame = (pairs: string[], tid: string): string =>
    frame("sub", pairs, tid);
export const unsubscribeFrame = (pairs: string[], tid: string): string =>
    frame("unsub", pairs, tid);

export type LbankTickerFrame =
    | { type: "tick"; pair: string; price: number }
    | {
          type: "ack";
          action: string;
          pair: string;
          code: number;
          message: string;
      }
    | { type: "ping"; ts: number }
    | { type: "other" };

type Topic = { t?: string; p?: { pairs?: string[] } };
type Raw = {
    op?: string;
    ts?: number;
    tps?: Topic | Topic[];
    data?: {
        op?: string;
        code?: number;
        message?: string;
        s?: string;
        p?: string;
    };
};

export function parseFrame(text: string): LbankTickerFrame {
    let raw: Raw;
    try {
        raw = JSON.parse(text) as Raw;
    } catch {
        return { type: "other" };
    }
    if (raw?.op === "ping") return { type: "ping", ts: Number(raw.ts ?? 0) };
    const data = raw?.data;
    if (!data) return { type: "other" };
    const topic = Array.isArray(raw.tps) ? raw.tps[0] : raw.tps;
    if (typeof data.op === "string") {
        const pair = topic?.p?.pairs?.[0];
        if (!pair || topic?.t !== "tick") return { type: "other" };
        return {
            type: "ack",
            action: data.op,
            pair,
            code: Number(data.code ?? 0),
            message: data.message ?? "",
        };
    }
    if (
        topic?.t === "tick" &&
        typeof data.s === "string" &&
        data.p !== undefined
    ) {
        return { type: "tick", pair: data.s, price: Number(data.p) };
    }
    return { type: "other" };
}
