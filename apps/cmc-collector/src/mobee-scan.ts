import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { lister } from "@arbitrator/sdk";

import { importSnapshot, must, pingLister, type ImportSummary } from "./import";
import { fetchCoinMapBySlug } from "./metadata";
import {
    buildMobeeReport,
    buildMobeeSnapshot,
    fetchMobeeCoinStats,
    fetchMobeeSummary,
    normalizeMobeeCoins,
    renderMobeeReport,
    resolveMobeeCoins,
    type MobeeReport,
} from "./mobee";

export type MobeeScanOptions = {
    dryRun: boolean;
    /** Delist (delete) Mobee markets missing from the live IDR list. */
    prune: boolean;
    /** Link fresh markets to the `UNMPD` placeholder chain. */
    unmappedChain: boolean;
    dataDir: string;
};

export type MobeeScanResult = {
    summary: ImportSummary;
    report: MobeeReport;
    reportPath: string;
};

/**
 * Live Mobee reconcile.
 *
 * Mobee has no CMC exchange identity, but most of its coins carry a CMC slug,
 * so they resolve to real CMC ids; the rest are matched by ticker like Pintu.
 * The resolution is written to `data/mobee-symbols.json` for review.
 *
 * Missing markets are left untouched unless `--prune`: a coin that became a
 * conflict must not silently delist an existing market on the next scan.
 */
export async function runMobeeScan(
    options: MobeeScanOptions,
): Promise<MobeeScanResult> {
    await pingLister();
    console.log("scanning mobee...");

    const [summaryCoins, stats, coinMap] = await Promise.all([
        fetchMobeeSummary(),
        fetchMobeeCoinStats(),
        fetchCoinMapBySlug(),
    ]);

    const normalized = normalizeMobeeCoins(summaryCoins, stats);

    const dbCoins = must(
        "list cryptocurrencies",
        await lister.cryptocurrency.get({ query: { limit: -1 } }),
    ).data;

    const resolution = resolveMobeeCoins(normalized.coins, coinMap, dbCoins);
    const report = buildMobeeReport(normalized, resolution);

    process.stdout.write(renderMobeeReport(report));

    const reportPath = await writeMobeeReport(options.dataDir, report);

    if (resolution.resolved.length === 0) {
        throw new Error("mobee: no coins resolved; nothing to import");
    }

    const summary = await importSnapshot(buildMobeeSnapshot(resolution), {
        delistMissing: options.prune,
        pruneOrphanCoins: options.prune,
        dryRun: options.dryRun,
        unmappedChain: options.unmappedChain,
    });

    return { summary, report, reportPath };
}

async function writeMobeeReport(
    dataDir: string,
    report: MobeeReport,
): Promise<string> {
    await mkdir(dataDir, { recursive: true });
    const filePath = join(dataDir, "mobee-symbols.json");
    await Bun.write(filePath, `${JSON.stringify(report, null, 2)}\n`);

    return filePath;
}
