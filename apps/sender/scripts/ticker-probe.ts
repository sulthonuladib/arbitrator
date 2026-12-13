/**
 * Run one ticker worker outside the orchestrator and print what it publishes.
 * Needs local RabbitMQ (`docker compose up -d rabbitmq`); does not need lister.
 *
 *   bun scripts/ticker-probe.ts <slug> <file> <cmcId:SYMBOL,...> [seconds]
 *   bun scripts/ticker-probe.ts binance binance 1:BTC,1027:ETH 20
 *
 * Mid-run it unsubscribes the first coin and subscribes it again, so dynamic
 * (un)subscribe is exercised too. The worker runs as exchange `probe-<slug>`
 * (queue `arbitrator.ticker.probe-<slug>`), so a running receiver is unaffected.
 */
import { Worker } from "node:worker_threads";

import { Queues, type TickerBatchEvent } from "@arbitrator/contracts";
import { ensureQueue, subscribe, closeMessaging } from "@arbitrator/messaging";

import { resolveWorkerFile } from "../src/orchestrator/registry";

const [slug, file, list, secs = "20"] = process.argv.slice(2);
if (!slug || !file || !list) {
    console.error(
        "usage: ticker-probe.ts <slug> <file> <cmcId:SYMBOL,...> [seconds]",
    );
    process.exit(2);
}
const symbols = list.split(",").map((pair) => {
    const [cmcId, symbol] = pair.split(":");
    return { cmcId: Number(cmcId), symbol: symbol! };
});
const bySymbol = new Map(symbols.map((s) => [s.cmcId, s.symbol]));

// The worker publishes under `probe-<slug>`, so the probe reads its own queue:
// a running receiver competes on `arbitrator.ticker.<slug>` and would steal
// batches (it never consumes `probe-*`, which lister does not know).
const probeExchange = `probe-${slug}`;
const queue = Queues.tickerFor(probeExchange);
await ensureQueue(queue);
const consumer = subscribe({ queue, durable: true });

const worker = new Worker(resolveWorkerFile(file, "tickers"), {
    workerData: { exchange: probeExchange, threadId: `${slug}-probe`, symbols },
});
worker.on("message", (m) => console.log("control", JSON.stringify(m)));
worker.on("error", (e) => console.log("worker error", e));
worker.on("exit", (c) => console.log("worker exit", c));

const seen = new Map<number, number>();
let batches = 0;
const t0 = Date.now();
void (async () => {
    for await (const delivery of consumer) {
        const batch = delivery.json<TickerBatchEvent>();
        batches++;
        for (const p of batch.prices) seen.set(p.cmcId, p.price);
        console.log(
            `+${((Date.now() - t0) / 1000).toFixed(1)}s batch ${batch.prices.length}:`,
            batch.prices
                .slice(0, 6)
                .map((p) => `${bySymbol.get(p.cmcId) ?? p.cmcId}=${p.price}`)
                .join(" "),
        );
        delivery.ack();
    }
})();

const half = (Number(secs) * 1000) / 2;
setTimeout(() => {
    console.log("-- unsubscribe + resubscribe", symbols[0]);
    worker.postMessage({ type: "unsubscribe", symbols: [symbols[0]] });
    setTimeout(
        () => worker.postMessage({ type: "subscribe", symbols: [symbols[0]] }),
        1500,
    );
}, half);

setTimeout(
    async () => {
        const missing = symbols
            .filter((s) => !seen.has(s.cmcId))
            .map((s) => s.symbol);
        console.log(
            `\nSUMMARY ${slug}: batches=${batches} priced=${seen.size}/${symbols.length} missing=${missing.join(",") || "-"}`,
        );
        worker.postMessage({ type: "shutdown" });
        await new Promise((r) => setTimeout(r, 500));
        await consumer.close();
        await closeMessaging();
        process.exit(0);
    },
    Number(secs) * 1000,
);
