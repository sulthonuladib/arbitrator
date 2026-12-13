/**
 * Benchmark harness: start a server, wait for the first 200, load it with
 * autocannon, and print startup / RSS / throughput / latency as JSON.
 *
 *   bun .bench/measure.ts --cwd apps/lister --cmd "bun dist/index.js" \
 *     --path "/exchange?limit=10" --port 3001 --label "lister aot rc.0"
 */

type Args = {
    cwd: string;
    cmd: string;
    path: string;
    port: number;
    label: string;
    connections: number;
    duration: number;
    pipelining: number;
    method: string;
    body: string;
};

const argv = process.argv.slice(2);

const arg = (name: string, fallback: string): string => {
    const i = argv.indexOf(`--${name}`);

    return i === -1 ? fallback : (argv[i + 1] ?? fallback);
};

const args: Args = {
    cwd: arg("cwd", "."),
    cmd: arg("cmd", "bun src/index.ts"),
    path: arg("path", "/exchange?limit=10"),
    port: Number(arg("port", "3001")),
    label: arg("label", "bench"),
    connections: Number(arg("connections", "128")),
    duration: Number(arg("duration", "8")),
    pipelining: Number(arg("pipelining", "1")),
    method: arg("method", "GET"),
    body: arg("body", ""),
};

const base = `http://127.0.0.1:${args.port}`;

const rssOf = async (pid: number): Promise<number> => {
    const proc = Bun.spawn(["ps", "-o", "rss=", "-p", String(pid)], {
        stdout: "pipe",
    });

    const text = await new Response(proc.stdout).text();

    return Math.round(Number(text.trim()) / 1024);
};

const waitForReady = async () => {
    const started = performance.now();
    let lastError = "";

    while (performance.now() - started < 30_000) {
        try {
            const res = await fetch(`${base}${args.path}`, {
                method: args.method,
            });

            if (res.ok || res.status === 422) {
                await res.arrayBuffer();

                return Math.round(performance.now() - started);
            }

            lastError = `status ${res.status}`;
            await res.arrayBuffer();
        } catch (error) {
            lastError = String(error);
        }

        await Bun.sleep(20);
    }

    throw new Error(`server did not become ready: ${lastError}`);
};

const server = Bun.spawn(["bash", "-lc", args.cmd], {
    cwd: args.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, PORT: String(args.port) },
});

const stderrChunks: string[] = [];

void (async () => {
    for await (const chunk of server.stderr) {
        stderrChunks.push(new TextDecoder().decode(chunk));
    }
})();

const startupMs = await waitForReady();
const rssStart = await rssOf(server.pid);

const load = Bun.spawn(
    [
        "bunx",
        "autocannon",
        "-j",
        "-c",
        String(args.connections),
        "-d",
        String(args.duration),
        "-p",
        String(args.pipelining),
        "-m",
        args.method,
        ...(args.body
            ? ["-b", args.body, "-H", "content-type=application/json"]
            : []),
        `${base}${args.path}`,
    ],
    { stdout: "pipe", stderr: "pipe" },
);

const loadOut = await new Response(load.stdout).text();

await load.exited;

const rssEnd = await rssOf(server.pid);

server.kill();

await server.exited;

let report: any;

try {
    report = JSON.parse(loadOut);
} catch {
    throw new Error(`autocannon failed: ${loadOut}\n${stderrChunks.join("")}`);
}

const result = {
    label: args.label,
    route: args.path,
    startupMs,
    rssStartMb: rssStart,
    rssEndMb: rssEnd,
    rps: Math.round(report.requests.average),
    latencyP50Ms: report.latency.p50,
    latencyP99Ms: report.latency.p99,
    non2xx: report.non2xx,
};

console.log(JSON.stringify(result));
