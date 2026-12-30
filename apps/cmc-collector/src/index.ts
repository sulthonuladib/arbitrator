#!/usr/bin/env bun
import { formatError } from "./cmc";
import { EXCHANGE_TARGETS, INDODAX_TARGET } from "./config";
import type { ImportSummary } from "./import";
import { printSnapshotLive } from "./live-verify";
import { scrape } from "./scrape";
import { defaultDataDir, readSnapshot, writeSnapshot } from "./storage";

type Mode =
    | "scrape"
    | "import"
    | "all"
    | "live"
    | "unlisted"
    | "indodax"
    | "indodax-symbols"
    | "pintu"
    | "mobee"
    | "pluang";

type CliOptions = {
    mode: Mode;
    prune: boolean;
    dryRun: boolean;
    unmappedChain: boolean;
    liveCheck: boolean;
    dataDir: string;
    outPath: string | undefined;
    only: string[] | undefined;
    json: boolean;
    help: boolean;
};

function parseArgs(argv: string[]): CliOptions {
    const wantsHelp = argv.includes("--help") || argv.includes("-h");
    const wantsAll = argv.includes("--all");

    const wantsIndodax =
        argv.includes("--indodax") || argv.includes("--indodax-scan");

    const wantsSymbols = argv.includes("--indodax-symbols");
    const wantsLive = argv.includes("--live");
    const wantsUnlisted = argv.includes("--unlisted");
    const wantsPintu = argv.includes("--pintu");
    const wantsMobee = argv.includes("--mobee");
    const wantsPluang = argv.includes("--pluang");
    const wantsScrape = argv.includes("--scrape") || wantsAll;
    const wantsImport = argv.includes("--import") || wantsAll;

    let mode: Mode = "scrape";

    if (wantsPluang) mode = "pluang";
    else if (wantsMobee) mode = "mobee";
    else if (wantsPintu) mode = "pintu";
    else if (wantsSymbols) mode = "indodax-symbols";
    else if (wantsIndodax) mode = "indodax";
    else if (wantsLive) mode = "live";
    else if (wantsUnlisted) mode = "unlisted";
    else if (wantsImport && wantsScrape) mode = "all";
    else if (wantsImport) mode = "import";

    let dataDir = defaultDataDir();

    const dataDirIndex = argv.findIndex(
        (arg) => arg === "--data-dir" || arg === "--dataDir",
    );

    if (dataDirIndex !== -1) {
        const value = argv[dataDirIndex + 1];

        if (value && !value.startsWith("-")) dataDir = value;
    }

    const outIndex = argv.findIndex((arg) => arg === "--out");
    const outValue = outIndex === -1 ? undefined : argv[outIndex + 1];

    const outPath =
        outValue && !outValue.startsWith("-") ? outValue : undefined;

    const onlyIndex = argv.findIndex((arg) => arg === "--only");
    const onlyValue = onlyIndex === -1 ? undefined : argv[onlyIndex + 1];

    const only = onlyValue
        ? onlyValue
              .split(",")
              .map((part) => part.trim().toLowerCase())
              .filter(Boolean)
        : undefined;

    const json = argv.includes("--json");

    const known = new Set([
        "--scrape",
        "--import",
        "--all",
        "--indodax",
        "--indodax-scan",
        "--indodax-symbols",
        "--live",
        "--unlisted",
        "--only",
        "--json",
        "--pintu",
        "--mobee",
        "--pluang",
        "--prune",
        "--dry-run",
        "--no-unmapped-chain",
        "--no-live-check",
        "--data-dir",
        "--dataDir",
        "--out",
        "--help",
        "-h",
    ]);

    for (const arg of argv) {
        if (
            arg.startsWith("-") &&
            !known.has(arg) &&
            arg !== dataDir &&
            arg !== outPath
        ) {
            console.warn(`warning: unknown argument "${arg}"`);
        }
    }

    return {
        mode,
        prune: argv.includes("--prune"),
        dryRun: argv.includes("--dry-run"),
        unmappedChain: !argv.includes("--no-unmapped-chain"),
        liveCheck: !argv.includes("--no-live-check"),
        dataDir,
        outPath,
        only,
        json,
        help: wantsHelp,
    };
}

function printHelp(): void {
    console.log(`cmc-collector — scrape CoinMarketCap + Indodax + Pintu + Mobee + Pluang into lister

Usage:
  bun run src/index.ts [options]

Modes (default: --scrape):
  --scrape           Scrape CMC and write the snapshot to the data directory.
                     Also checks the result against each exchange's own API
                     (--no-live-check to skip), dropping markets gone from the
                     exchange and recording live pairs CMC does not know yet.
  --import           Import the stored snapshot into the lister database.
  --all              Scrape, then import.
  --live             Scan each exchange's own public API (Binance, KuCoin,
                     Bybit, MEXC, LBank, Gate, OKX, Bitget, HTX, Aster,
                     Reku, Tokocrypto) and compare against lister. New listings
                     already on CMC are created with their UNMPD link; missing
                     markets are delisted from lister (even when mapped to real
                     chains, because the exchange itself confirmed the pair is
                     gone). New listings not on CMC yet are printed, written to
                     data/new-listings.json and tracked until assigned. The full
                     scan snapshot is written to data/live-scan.json.
                     Indodax is excluded (use --indodax).
  --unlisted         Check each CMC venue's live market pairs and print the
                     markets lister has no assignment for yet (read-only;
                     tokenized stocks/ETFs excluded). Supports --only <a,b>
                     and --json.
  --indodax          Scan https://indodax.com/api/pairs live and reconcile only
                     Indodax: toggle trade and every chain's withdraw/deposit
                     from is_market_suspended/is_maintenance, delist markets no
                     longer listed, and delete coins left with no market.
                     No CMC pair scrape.
  --indodax-symbols  Regenerate the sender worker's Indodax websocket pair
                     table (apps/sender/src/workers/orderbooks/
                     indodax-symbols.ts) from https://indodax.com/api/pairs.
                     Uses the same IDR-only filter, CMC id aliases and
                     old_ticker_id preference as the importer.
  --pintu            Scan Pintu Pro live. Pintu is not on CMC, so its tickers
                     are matched against lister coins; a ticker with several
                     candidates is reported and skipped, an unmatched one gets
                     a synthetic CMC id in the reserved 1,999,000+ range.
                     Tokenized stocks and non-IDR pairs are skipped. The
                     resolution audit is written to data/pintu-symbols.json.
                     Missing markets are left untouched unless --prune.
  --mobee            Scan Mobee live (IDR pairs only). Mobee is not on CMC,
                     but its coin metadata carries CMC slugs, which resolve to
                     real CMC ids; coins without one are matched by ticker like
                     Pintu. The resolution audit is written to
                     data/mobee-symbols.json. Missing markets are left
                     untouched unless --prune.
  --pluang           Scan Pluang live (IDR pairs only). Pluang is not on CMC,
                     but every catalogue row carries a CMC slug, which resolves
                     to a real CMC id; coins without one are matched by ticker
                     like Pintu. Only coins Pluang gives a live order book
                     (enableProMode) can be streamed; the rest are still
                     imported as markets. The resolution audit is written to
                     data/pluang-symbols.json. Missing markets are left
                     untouched unless --prune.

Import behaviour (--import, --all, --indodax):
  New listings are created and linked to the UNMPD placeholder chain.
  Existing listings only follow the exchange's trade state: their chain links
  and ticker are never reset, so mapped chains survive every import. Listings
  missing from the scrape are delisted (deleted, with their chain links).

Import options:
  --prune            With --pintu / --mobee / --pluang: delist that venue's
                     markets absent from the live list (and coins left with no
                     market). Without it they are left untouched. The other
                     imports always delist.
  --dry-run          Print the diff without writing (also works with --indodax,
                     --pintu, --mobee, --pluang and --live).
  --no-live-check    With --scrape/--all: skip verifying CMC's rows against
                     the exchange APIs.
  --only <a,b>       With --unlisted: only check these exchange slugs.
  --json             With --unlisted: print machine-readable JSON.
  --out <path>       With --indodax-symbols: write somewhere other than the
                     sender worker file.
  --no-unmapped-chain
                     Do not link new markets to the placeholder UNMPD chain.

General:
  --data-dir <path>  Snapshot directory (default: <app>/data).
  -h, --help         Show this help.

Environment:
  DATABASE_URL       lister database (required for --import/--indodax/--pintu/
                     --mobee/--pluang).

All scraping is keyless: CMC's public data-api for the CMC venues, Indodax's
public pair list, Pintu's Pro web APIs, Mobee's web APIs and Pluang's web
APIs.`);
}

async function runScrape(dataDir: string, liveCheck: boolean): Promise<void> {
    console.log(
        `scraping ${EXCHANGE_TARGETS.length} exchanges (CMC + Indodax)...`,
    );

    const snapshot = await scrape(EXCHANGE_TARGETS, {
        verifyLive: liveCheck,
    });

    await writeSnapshot(dataDir, snapshot);

    console.log(
        `snapshot written to ${dataDir}: ` +
            `${snapshot.exchanges.length} exchanges, ` +
            `${snapshot.cryptocurrencies.length} cryptocurrencies, ` +
            `${snapshot.markets.length} markets`,
    );

    if (snapshot.live) printSnapshotLive(snapshot.live);
}

async function runLiveScan(options: {
    dryRun: boolean;
    unmappedChain: boolean;
    dataDir: string;
}): Promise<void> {
    const { runLive } = await import("./live-command");

    await runLive(options);
}

async function runUnlisted(options: {
    only: string[] | undefined;
    json: boolean;
}): Promise<void> {
    const { runUnlisted } = await import("./unlisted-command");

    await runUnlisted({ only: options.only, json: options.json });
}

async function runImport(
    dataDir: string,
    options: {
        dryRun: boolean;
        unmappedChain: boolean;
    },
): Promise<void> {
    console.log(`reading snapshot from ${dataDir}...`);
    const snapshot = await readSnapshot(dataDir);
    const { importSnapshot, pingLister } = await import("./import");

    await pingLister();
    const summary = await importSnapshot(snapshot, options);

    if (snapshot.live) {
        const { writeSnapshotUnlistedTracker } = await import("./live-command");

        await writeSnapshotUnlistedTracker(dataDir, snapshot);
    }

    printSummary(summary, "import");
}

async function runIndodaxScan(options: {
    dryRun: boolean;
    unmappedChain: boolean;
}): Promise<void> {
    const { importSnapshot, pingLister } = await import("./import");

    await pingLister();
    console.log("scanning indodax...");
    const snapshot = await scrape([INDODAX_TARGET]);

    const summary = await importSnapshot(snapshot, {
        pruneOrphanCoins: true,
        dryRun: options.dryRun,
        unmappedChain: options.unmappedChain,
    });

    printSummary(summary, "indodax scan");
}

async function runPintuReconcile(options: {
    dryRun: boolean;
    prune: boolean;
    unmappedChain: boolean;
    dataDir: string;
}): Promise<void> {
    const { runPintuScan } = await import("./pintu-scan");

    const { summary, reportPath } = await runPintuScan(options);

    console.log(`pintu report: ${reportPath}`);
    printSummary(summary, "pintu scan");
}

async function runPluangReconcile(options: {
    dryRun: boolean;
    prune: boolean;
    unmappedChain: boolean;
    dataDir: string;
}): Promise<void> {
    const { runPluangScan } = await import("./pluang-scan");

    const { summary, reportPath } = await runPluangScan(options);

    console.log(`pluang report: ${reportPath}`);
    printSummary(summary, "pluang scan");
}

async function runMobeeReconcile(options: {
    dryRun: boolean;
    prune: boolean;
    unmappedChain: boolean;
    dataDir: string;
}): Promise<void> {
    const { runMobeeScan } = await import("./mobee-scan");

    const { summary, reportPath } = await runMobeeScan(options);

    console.log(`mobee report: ${reportPath}`);
    printSummary(summary, "mobee scan");
}

async function runIndodaxSymbols(options: {
    dryRun: boolean;
    outPath: string | undefined;
}): Promise<void> {
    const {
        buildIndodaxSubscriptionTable,
        regenerateIndodaxSymbols,
        renderIndodaxSymbolsModule,
    } = await import("./indodax-symbols");

    const { fetchIndodaxPairs } = await import("./indodax");

    console.log("fetching indodax pairs...");
    const pairs = await fetchIndodaxPairs();

    if (options.dryRun) {
        const table = buildIndodaxSubscriptionTable(pairs);
        process.stdout.write(renderIndodaxSymbolsModule(table));

        return;
    }

    const { filePath, count } = await regenerateIndodaxSymbols({
        filePath: options.outPath,
        pairs,
    });

    console.log(`wrote ${count} indodax pair ids to ${filePath}`);
}

function printSummary(summary: ImportSummary, label: string): void {
    const prefix = summary.dryRun ? "[dry-run] " : "";
    console.log(`${prefix}${label} complete.`);
    console.log(
        `${prefix}exchanges:       +${summary.exchanges.created} ~${summary.exchanges.updated}`,
    );
    console.log(
        `${prefix}cryptocurrencies: +${summary.cryptocurrencies.created} ` +
            `~${summary.cryptocurrencies.updated} -${summary.cryptocurrencies.removed}`,
    );
    console.log(
        `${prefix}markets:          +${summary.markets.created} ~${summary.markets.updated} ` +
            `delisted:${summary.markets.delisted} ` +
            `retired:${summary.markets.retired} ` +
            `kept-disabled:${summary.markets.keptDisabled}`,
    );
    console.log(
        `${prefix}chain links:      +${summary.chainLinks.created} ` +
            `updated:${summary.chainLinks.updated}`,
    );

    if (summary.warnings.length > 0) {
        console.log(`${prefix}warnings: ${summary.warnings.length}`);
    }
}

async function main(): Promise<void> {
    const options = parseArgs(process.argv.slice(2));

    if (options.help) {
        printHelp();

        return;
    }

    if (options.mode === "scrape" || options.mode === "all") {
        await runScrape(options.dataDir, options.liveCheck);
    }

    if (options.mode === "import" || options.mode === "all") {
        await runImport(options.dataDir, {
            dryRun: options.dryRun,
            unmappedChain: options.unmappedChain,
        });
    }

    if (options.mode === "live") {
        await runLiveScan({
            dryRun: options.dryRun,
            unmappedChain: options.unmappedChain,
            dataDir: options.dataDir,
        });
    }

    if (options.mode === "unlisted") {
        await runUnlisted({ only: options.only, json: options.json });
    }

    if (options.mode === "indodax") {
        await runIndodaxScan({
            dryRun: options.dryRun,
            unmappedChain: options.unmappedChain,
        });
    }

    if (options.mode === "indodax-symbols") {
        await runIndodaxSymbols({
            dryRun: options.dryRun,
            outPath: options.outPath,
        });
    }

    if (options.mode === "pluang") {
        await runPluangReconcile({
            dryRun: options.dryRun,
            prune: options.prune,
            unmappedChain: options.unmappedChain,
            dataDir: options.dataDir,
        });
    }

    if (options.mode === "mobee") {
        await runMobeeReconcile({
            dryRun: options.dryRun,
            prune: options.prune,
            unmappedChain: options.unmappedChain,
            dataDir: options.dataDir,
        });
    }

    if (options.mode === "pintu") {
        await runPintuReconcile({
            dryRun: options.dryRun,
            prune: options.prune,
            unmappedChain: options.unmappedChain,
            dataDir: options.dataDir,
        });
    }
}

main()
    .then(() => process.exit(0))
    .catch((cause: unknown) => {
        console.error(`cmc-collector failed: ${formatError(cause)}`);
        process.exit(1);
    });
