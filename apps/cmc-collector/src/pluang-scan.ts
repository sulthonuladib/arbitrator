import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { lister } from "@arbitrator/sdk";

import { importSnapshot, must, pingLister, type ImportSummary } from "./import";
import { fetchCoinMapBySlug } from "./metadata";
import {
    buildPluangReport,
    buildPluangSnapshot,
    fetchPluangCoins,
    normalizePluangCoins,
    renderPluangReport,
    resolvePluangCoins,
    type PluangReport,
} from "./pluang";

export type PluangScanOptions = {
    dryRun: boolean;
    /** Delist (delete) Pluang markets missing from the live catalogue. */
    prune: boolean;
    /** Link fresh markets to the `UNMPD` placeholder chain. */
    unmappedChain: boolean;
    dataDir: string;
};

export type PluangScanResult = {
    summary: ImportSummary;
    report: PluangReport;
    reportPath: string;
};

/**
 * Live Pluang reconcile.
 *
 * Pluang has no CMC exchange identity, but its catalogue carries a CMC slug per
 * coin, so most markets resolve to real CMC ids; the rest are matched by ticker
 * like Pintu. The resolution is written to `data/pluang-symbols.json` for
 * review.
 *
 * Missing markets are left untouched unless `--prune`: a coin that became a
 * conflict must not silently delist an existing market on the next scan.
 */
export async function runPluangScan(
    options: PluangScanOptions,
): Promise<PluangScanResult> {
    await pingLister();
    console.log("scanning pluang...");

    const [rawCoins, coinMap] = await Promise.all([
        fetchPluangCoins(),
        fetchCoinMapBySlug(),
    ]);

    const normalized = normalizePluangCoins(rawCoins);

    const dbCoins = must(
        "list cryptocurrencies",
        await lister.cryptocurrency.get({ query: { limit: -1 } }),
    ).data;

    const resolution = resolvePluangCoins(normalized.coins, coinMap, dbCoins);
    const report = buildPluangReport(normalized, resolution);

    process.stdout.write(renderPluangReport(report));

    const reportPath = await writePluangReport(options.dataDir, report);

    if (resolution.resolved.length === 0) {
        throw new Error("pluang: no coins resolved; nothing to import");
    }

    const summary = await importSnapshot(buildPluangSnapshot(resolution), {
        delistMissing: options.prune,
        pruneOrphanCoins: options.prune,
        dryRun: options.dryRun,
        unmappedChain: options.unmappedChain,
    });

    return { summary, report, reportPath };
}

async function writePluangReport(
    dataDir: string,
    report: PluangReport,
): Promise<string> {
    await mkdir(dataDir, { recursive: true });
    const filePath = join(dataDir, "pluang-symbols.json");
    await Bun.write(filePath, `${JSON.stringify(report, null, 2)}\n`);

    return filePath;
}
