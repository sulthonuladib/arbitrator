import type { CardSignal } from "../pages/signal-frames";
import { type CardView, SignalCard } from "./SignalCard";

const EmptyBoard = ({ filtered }: { filtered: boolean }) => (
    <div class="py-16 text-center">
        <p class="font-medium">
            {filtered
                ? "No profitable signals for this route"
                : "No profitable signals"}
        </p>
        <p class="mx-auto mt-1 max-w-prose text-sm opacity-60">
            {filtered ? (
                <>
                    Widen the route filter or{" "}
                    <a href="/workers" class="link">
                        start more exchanges
                    </a>
                    .
                </>
            ) : (
                <>
                    <a href="/workers" class="link">
                        Start at least two exchanges
                    </a>{" "}
                    to stream transferable coins.
                </>
            )}
        </p>
    </div>
);

/** A list's cards. Drawn in the browser, like the cards themselves. */
export const SignalBoard = ({
    signals,
    filtered,
    view,
}: {
    signals: CardSignal[];
    /** Whether the board only holds some of the four routes. */
    filtered: boolean;
    view: CardView;
}) => {
    if (signals.length === 0) return <EmptyBoard filtered={filtered} />;

    return (
        <>
            <div
                data-signal-list={view}
                class="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3 min-[46.8rem]:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-8"
            >
                {signals.map((signal) => (
                    <SignalCard signal={signal} view={view} />
                ))}
            </div>
            {/* Shown by `signal-board.ts` when the local filters hide every card. */}
            <div
                data-signal-filter-empty="true"
                class="hidden py-16 text-center"
            >
                <p class="font-medium">No signals for these filters</p>
                <p class="mx-auto mt-1 max-w-prose text-sm opacity-60">
                    Widen the exchange or route filter to see the board again.
                </p>
            </div>
        </>
    );
};
