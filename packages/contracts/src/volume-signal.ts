import { type Static, Type as t } from "typebox";
import { Compile } from "typebox/compile";

/**
 * Redis key with everything the engine found in its last pass. It expires when
 * the engine stops, so a missing key means nobody is searching.
 */
export const VolumeSignalsKey = "volume-signals" as const;

/** Trade sizes in Rupiah that are worked out for every signal. */
export const SIGNAL_SIZES = [
    500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000, 20_000_000,
] as const;

/** What spending one size comes to. Prices are averages for one coin. */
const volumeTradeSchema = t.Object({
    /** Before fees, and negative when the size costs more than it earns. */
    profit: t.Number(),
    buyPrice: t.Number(),
    sellPrice: t.Number(),
});

export type VolumeTrade = Static<typeof volumeTradeSchema>;

/** Buy a coin on one exchange and sell it on another. All money in Rupiah. */
export const volumeSignalSchema = t.Object({
    cmcId: t.Integer(),
    buyExchangeId: t.Integer(),
    sellExchangeId: t.Integer(),
    buyExchangeSymbol: t.String(),
    sellExchangeSymbol: t.String(),
    /** What to spend so that every part of the trade still earns enough. */
    bestSize: t.Number(),
    /** What `bestSize` earns, before fees. */
    bestProfit: t.Number(),
    /** Average price of one coin over `bestSize`, on each side. */
    buyPrice: t.Number(),
    sellPrice: t.Number(),
    /**
     * What ends `bestSize`: the prices meeting, or a book running out of
     * levels. After `depth` more could be possible than the books show.
     */
    limitedBy: t.Enum(["price", "depth"]),
    /** The trade at each of `sizes`; `null` when the books are not that deep. */
    trades: t.Array(t.Union([volumeTradeSchema, t.Null()])),
    /** Since when this gap has been open without a break, in Unix ms. */
    openedAt: t.Number(),
    /** When the older of the two books was published, in Unix ms. */
    bookAt: t.Number(),
});

export type VolumeSignal = Static<typeof volumeSignalSchema>;

export const volumeSignalsSchema = t.Object({
    computedAt: t.Number(),
    /** Rupiah per USDT, applied to every USDT book of this pass. */
    rate: t.Number(),
    /** The sizes that `trades` lists, in the same order. */
    sizes: t.Array(t.Number()),
    /** Highest `bestProfit` first. */
    signals: t.Array(volumeSignalSchema),
});

export type VolumeSignals = Static<typeof volumeSignalsSchema>;

/** Compiled: `Value.Check` is far slower, and this is ~1,000 signals a second. */
const volumeSignals = Compile(volumeSignalsSchema);

/** Read the engine's results; `undefined` when missing or malformed. */
export function decodeVolumeSignals(
    raw: string | null,
): VolumeSignals | undefined {
    if (raw === null) return undefined;

    try {
        const parsed: unknown = JSON.parse(raw);

        return volumeSignals.Check(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}
