/** Aggregate .bench JSONL runs into per-label medians. */
const path = process.argv[2];

if (!path) throw new Error("usage: summarize.ts <file.jsonl>");

// SAFETY: `measure.ts` writes one flat JSON object of numbers and strings per
// line; nothing else lands in this file.
const rows = (await Bun.file(path).text())
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, number | string>);

const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);

    return sorted.length % 2 === 0
        ? (sorted[mid - 1]! + sorted[mid]!) / 2
        : sorted[mid]!;
};

const groups = new Map<string, Record<string, number | string>[]>();

for (const row of rows) {
    const key = String(row.label);
    groups.set(key, [...(groups.get(key) ?? []), row]);
}

const header = [
    "label",
    "n",
    "startupMs",
    "rssStartMb",
    "rssEndMb",
    "rps",
    "p50ms",
    "p99ms",
    "non2xx",
];

const lines = [header.join("\t")];

for (const [label, group] of [...groups].sort()) {
    if (group.length === 0) continue;
    const pick = (key: string) => group.map((row) => Number(row[key] ?? 0));
    lines.push(
        [
            label,
            group.length,
            median(pick("startupMs")),
            median(pick("rssStartMb")),
            median(pick("rssEndMb")),
            Math.round(median(pick("rps"))),
            median(pick("latencyP50Ms")),
            median(pick("latencyP99Ms")),
            pick("non2xx").reduce((a, b) => a + b, 0),
        ].join("\t"),
    );
}

console.log(lines.join("\n"));
