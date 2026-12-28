import { controlsId } from "../components/SignalToolbar";
import type { Catalog, Signal } from "./signal-frames";
import type { SignalPane } from "./signal-panes";

export type SignalsData =
    | { ok: true; signals: Signal[] }
    | { ok: false; message: string };

const ALARM_TRACKS = [
    { track: 1, file: "audio.mp3" },
    { track: 2, file: "2times-alarm.mp3" },
    { track: 3, file: "3times-alarm.mp3" },
    { track: 4, file: "4times-alarm.mp3" },
    { track: 5, file: "5times-alarm.mp3" },
];

const SignalAlarm = () => (
    <>
        {ALARM_TRACKS.map(({ track, file }) => (
            <audio
                data-signal-alarm={String(track)}
                src={`/public/audio/${file}`}
                preload="auto"
                hidden
            />
        ))}
    </>
);

/** Safe inside a script element, which a `<` in a coin's name could close. */
const toJson = (data: Catalog | Signal[]) =>
    JSON.stringify(data).replaceAll("<", "\\u003c");

/**
 * What a list starts from. Only the browser knows which card size the device
 * uses, so `signal-stream.ts` draws these signals instead of the server.
 */
const BoardData = ({ data }: { data: SignalsData | undefined }) => {
    if (data?.ok) {
        return (
            <script type="application/json" data-signal-snapshot="true">
                {toJson(data.signals)}
            </script>
        );
    }

    return (
        <div class="alert alert-error" role="alert">
            <div>
                <p class="font-medium">Unable to load signals.</p>
                <p class="text-sm opacity-80" safe>
                    {data?.message ?? "No data."}
                </p>
            </div>
        </div>
    );
};

/** Drag, or use the arrow keys, to resize the panes on either side. */
const PaneDivider = ({ before, after }: { before: number; after: number }) => (
    <div
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-label="Resize the lists on either side"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round((before / (before + after)) * 100)}
        data-signal-divider="true"
        class="divider divider-horizontal m-0 w-3 [--divider-color:var(--color-base-content)] hover:divider-primary focus-visible:divider-primary active:divider-primary shrink-0 cursor-col-resize touch-none outline-none select-none max-sm:hidden"
    ></div>
);

type Props = {
    panes: SignalPane[];
    /** One per pane, in the same order. */
    boards: SignalsData[];
};

type PageProps = Props & {
    /** The exchanges and coins that the signals name by ID. */
    catalog: Catalog;
};

const SplitPanes = ({ panes, boards }: Props) => (
    // On a phone each list takes nearly the full width: swipe between them.
    <section
        id="signals"
        data-signal-split="true"
        aria-label="Signal lists"
        class="flex h-full overflow-x-auto max-sm:snap-x max-sm:snap-mandatory max-sm:gap-2"
    >
        {panes.map((pane, index) => {
            const previous = panes[index - 1];

            return (
                <>
                    {previous ? (
                        <PaneDivider before={previous.size} after={pane.size} />
                    ) : null}
                    {/* Always wide enough for two cards: one alone looks lost. */}
                    <div
                        role="region"
                        aria-label={`List ${index + 1}`}
                        data-signal-pane={controlsId(index)}
                        style={`flex-grow:${pane.size}`}
                        class="card min-w-[26rem] basis-0 bg-base-100 -outline-offset-2 shadow-xl data-signal-active:outline-primary max-sm:min-w-[94%] max-sm:snap-start"
                    >
                        <div
                            data-signal-board="true"
                            class="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]"
                        >
                            <BoardData data={boards[index]} />
                        </div>
                    </div>
                </>
            );
        })}
    </section>
);

const LonePane = ({ boards }: Props) => (
    <section id="signals" class="w-full">
        <div class="card w-full bg-base-100 shadow-xl">
            <div class="card-body gap-4 p-3" data-signal-pane={controlsId(0)}>
                <div data-signal-board="true">
                    <BoardData data={boards[0]} />
                </div>
            </div>
        </div>
    </section>
);

export const SignalPage = ({ panes, boards, catalog }: PageProps) => {
    const Lists = panes.length === 1 ? LonePane : SplitPanes;

    return (
        <>
            <SignalAlarm />
            <script type="application/json" data-signal-catalog="true">
                {toJson(catalog)}
            </script>
            <Lists panes={panes} boards={boards} />
        </>
    );
};
