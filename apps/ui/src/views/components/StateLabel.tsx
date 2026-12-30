export type StateTone = "error" | "warning" | "info" | "muted";

const DOT: Record<StateTone, string> = {
    error: "status-error",
    warning: "status-warning",
    info: "status-info",
    muted: "",
};

/** The dot carries the colour, so the text stays readable in every theme. */
export const StateLabel = ({
    tone,
    label,
}: {
    tone: StateTone;
    label: string;
}) => (
    <span class="inline-flex items-center gap-2 whitespace-nowrap">
        <span class={`status shrink-0 ${DOT[tone]}`} aria-hidden="true"></span>
        <span safe>{label}</span>
    </span>
);
