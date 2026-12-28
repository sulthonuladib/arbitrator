import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";

import type {
    ChainSelect,
    CryptocurrencySelect,
    ExchangeSelect,
    MarketWithRelations,
} from "@arbitrator/lister/types";
import { Elysia } from "elysia";

import { AssignmentController } from "./assignment.controller";
import { ChainController } from "./chain.controller";
import { CryptocurrencyController } from "./coin.controller";
import { ExchangeController } from "./market.controller";

/** The fake upstream only reads JSON request bodies. */
const isTextBody = (body: BodyInit | null | undefined): body is string =>
    typeof body === "string";

const timestamps = {
    createdAt: new Date("2026-11-01"),
    updatedAt: new Date("2026-11-01"),
};

const coin: CryptocurrencySelect = {
    id: 1,
    cmcId: 1,
    name: "Bitcoin",
    symbol: "btc",
    slug: "bitcoin",
    logo: "https://example.com/coin.png",
    ...timestamps,
};

const exchange: ExchangeSelect = {
    id: 2,
    cmcId: 270,
    name: "Binance",
    slug: "binance",
    logo: "https://example.com/exchange.png",
    baseCurrency: "usdt",
    registeredOnCmc: true,
    ...timestamps,
};

const chain: ChainSelect = {
    id: 3,
    name: "Bitcoin",
    code: "BTC",
    ...timestamps,
};

const market: MarketWithRelations = {
    id: 4,
    exchangeId: 2,
    cryptocurrencyId: 1,
    exchangeSymbol: "BTC",
    tradeEnabled: true,
    tradeDisabledAt: null,
    exchange,
    cryptocurrency: coin,
    ...timestamps,
};

const meta = {
    page: 1,
    pages: 1,
    items: 1,
    from: 1,
    to: 1,
    limit: 5,
    search: "",
    searchBy: "name",
    orderBy: "name",
    order: "asc",
    hasNextPage: false,
    hasPreviousPage: false,
};

const app = new Elysia()
    .use(CryptocurrencyController)
    .use(ExchangeController)
    .use(ChainController)
    .use(AssignmentController);

let calls: Array<{ path: string; method: string; body: unknown }> = [];
let failure: { status: number; message: string } | undefined;
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeAll(() => {
    const fakeFetch: typeof fetch = Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            const url = new URL(
                input instanceof Request ? input.url : String(input),
            );

            const method = init?.method ?? "GET";

            const body = isTextBody(init?.body)
                ? JSON.parse(init.body)
                : undefined;

            calls.push({ path: url.pathname, method, body });

            if (failure && method !== "GET")
                return Response.json(
                    { message: failure.message },
                    { status: failure.status },
                );

            if (url.pathname === "/market/available-exchanges")
                return Response.json({ data: [exchange], meta });

            if (url.pathname === "/chain-link/available-chains")
                return Response.json({ data: [chain], meta });

            if (url.pathname === "/market/detailed")
                return Response.json([market]);

            if (url.pathname === "/chain-link/detailed")
                return Response.json([]);

            if (url.pathname === "/market/4") return Response.json(market);

            if (url.pathname === "/cryptocurrency")
                return Response.json({ data: [coin], meta });

            if (url.pathname === "/exchange")
                return Response.json({ data: [exchange], meta });

            if (url.pathname === "/chain")
                return Response.json({ data: [chain], meta });

            if (url.pathname === "/cryptocurrency/1/routes")
                return Response.json({ exchanges: [], routes: [] });

            if (url.pathname === "/market" || url.pathname === "/market/assign")
                return Response.json(market);

            if (url.pathname === "/market/unassign")
                return Response.json(market);

            if (url.pathname === "/cryptocurrency/1")
                return Response.json(
                    method === "PATCH" ? { ...coin, ...body } : coin,
                );

            if (url.pathname === "/exchange/2")
                return Response.json(
                    method === "PATCH" ? { ...exchange, ...body } : exchange,
                );

            if (url.pathname === "/chain/3")
                return Response.json(
                    method === "PATCH" ? { ...chain, ...body } : chain,
                );

            if (url.pathname === "/chain-link/5")
                return Response.json({
                    id: 5,
                    marketId: 4,
                    chainId: 3,
                    depositEnabled: true,
                    withdrawEnabled: false,
                    depositDisabledAt: null,
                    withdrawDisabledAt: timestamps.createdAt,
                    ...timestamps,
                });
            throw new Error(
                `Unexpected upstream request: ${method} ${url.pathname}`,
            );
        },
        { preconnect: fetch.preconnect },
    );

    fetchMock = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
});

beforeEach(() => {
    calls = [];
    failure = undefined;
});

afterAll(() => fetchMock.mockRestore());

function request(
    path: string,
    method = "GET",
    values?: Record<string, string>,
) {
    const headers = new Headers({ "HX-Request": "true" });
    const init: RequestInit = { method, headers };

    if (values) {
        headers.set("content-type", "application/x-www-form-urlencoded");
    }

    if (values && method !== "GET" && method !== "DELETE") {
        init.body = new URLSearchParams(values);
    }

    return app.handle(new Request(`http://localhost${path}`, init));
}

test("coin edits validate inline without writing or announcing success", async () => {
    const response = await request("/coins/1/edit", "PATCH", {
        name: "   ",
        cmcId: "0",
    });

    expect(response.status).toBe(422);
    expect(await response.text()).toContain("Enter the coin name.");
    expect(response.headers.get("HX-Trigger")).toContain(
        '"fields":["name","cmcId"]',
    );
    expect(response.headers.get("HX-Trigger")).not.toContain("coin-updated");
    expect(calls).toHaveLength(0);
});

test("successful coin edits coerce form numbers and return only the updated row", async () => {
    const response = await request("/coins/1/edit", "PATCH", {
        name: " Bitcoin ",
        cmcId: "1",
    });

    expect(response.status).toBe(200);
    expect(calls).toEqual([
        {
            path: "/cryptocurrency/1",
            method: "PATCH",
            body: { name: "Bitcoin", cmcId: 1 },
        },
    ]);
    expect(await response.text()).toContain('id="coin-table-row-1"');
    expect(response.headers.get("HX-Trigger")).toContain("coin-updated");
});

test("duplicate values stay in the editor with a field-specific error", async () => {
    failure = { status: 409, message: "cmcId is already in use" };
    const response = await request("/coins/1/edit", "PATCH", { cmcId: "2" });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("That CMC ID is already in use");
    expect(response.headers.get("HX-Trigger")).not.toContain("coin-updated");
});

test("upstream save failures never close the editor or replace its row", async () => {
    failure = { status: 500, message: "Internal server error" };

    const response = await request("/coins/1/edit", "PATCH", {
        name: "Bitcoin",
    });

    expect(response.status).toBe(502);
    expect(response.headers.get("HX-Reswap")).toBe("none");
    expect(response.headers.get("HX-Trigger")).not.toContain("coin-updated");
    expect(await response.text()).toBe("");
});

test("exchange editing preserves an explicit false CoinMarketCap setting", async () => {
    const response = await request("/markets/2/edit", "PATCH", {
        registeredOnCmc: "false",
        cmcId: "270",
    });

    expect(response.status).toBe(200);
    expect(calls[0]?.body).toEqual({ registeredOnCmc: false, cmcId: 270 });
    expect(await response.text()).toContain('id="market-table-row-2"');
});

test("chain editing reports duplicate codes inline", async () => {
    failure = { status: 409, message: "code is already in use" };
    const response = await request("/chain/3/edit", "PATCH", { code: "BTC" });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("That code is already in use");
    expect(response.headers.get("HX-Trigger")).not.toContain("chain-updated");
});

const deletionCases: Array<[string, string, string]> = [
    ["/coins/1", "/cryptocurrency/1", "coin-deleted"],
    ["/markets/2", "/exchange/2", "exchange-deleted"],
    ["/chain/3", "/chain/3", "chain-deleted"],
];

for (const [path, upstream, event] of deletionCases) {
    test(`${path}: deletion uses the existing service operation and refreshes list state`, async () => {
        const response = await request(path, "DELETE");
        expect(response.status).toBe(200);
        expect(calls[0]).toEqual({
            path: upstream,
            method: "DELETE",
            body: undefined,
        });
        expect(await response.text()).toBe("");
        expect(response.headers.get("HX-Trigger")).toContain(event);
        expect(
            JSON.parse(response.headers.get("HX-Trigger")!)[event].target,
        ).toBe("body");
    });

    test(`${path}: a failed deletion cannot remove the row`, async () => {
        failure = { status: 500, message: "Unavailable" };
        const response = await request(path, "DELETE");
        expect(response.headers.get("HX-Reswap")).toBe("none");
        expect(response.headers.get("HX-Trigger")).not.toContain(event);
    });
}

test("the assignment modal renders cards with their chains inline", async () => {
    const response = await request("/coins/1/assignment-modal");
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain("Bitcoin");
    expect(html).toContain('id="market-card-4"');
    expect(html).toContain("Search exchanges");
    expect(html).not.toContain("expand-chains-button");
    expect(calls.every(({ method }) => method === "GET")).toBe(true);
});

test("combobox option pages are searchable, paginated and lazy", async () => {
    const exchanges = await request(
        "/coins/1/available-exchanges/options?search=Bin&page=1",
    );

    expect(exchanges.status).toBe(200);
    const exchangeHtml = await exchanges.text();
    expect(exchangeHtml).toContain('data-value="2"');
    expect(exchangeHtml).toContain('data-label="Binance"');

    const chains = await request(
        "/coins/1/assignments/4/available-chains/options?search=Bit&page=1",
    );

    expect(chains.status).toBe(200);
    const chainHtml = await chains.text();
    expect(chainHtml).toContain('data-value="3"');
    expect(chainHtml).toContain('data-label="Bitcoin"');
});

test("an exchange symbol save keeps the chain rows in the card", async () => {
    const response = await request("/coins/1/assignments/4", "PATCH", {
        exchangeSymbol: " XBT ",
    });

    expect(response.status).toBe(200);
    expect(calls.find(({ method }) => method === "PATCH")?.body).toEqual({
        exchangeId: 2,
        cryptocurrencyId: 1,
        tradeEnabled: true,
        exchangeSymbol: "XBT",
    });
    const html = await response.text();
    expect(html).toContain('id="market-card-4"');
    expect(html).toContain('id="market-chains-list-4"');
    expect(response.headers.get("HX-Trigger")).toContain("Symbol saved");
});

test("an invalid symbol reports a field error without saving", async () => {
    const response = await request("/coins/1/assignments/4", "PATCH", {
        exchangeSymbol: " ",
    });

    expect(response.status).toBe(422);
    expect(await response.text()).toContain('aria-invalid="true"');
    expect(calls.every(({ method }) => method === "GET")).toBe(true);
});

test("a failed trade switch restores its saved value", async () => {
    failure = { status: 500, message: "Unavailable" };

    const response = await request("/coins/1/assignments/4", "PATCH", {
        tradeEnabled: "false",
    });

    expect(response.headers.get("HX-Reswap")).toBe("none");
    expect(response.headers.get("HX-Trigger")).toContain('"tradeEnabled":true');
});

test("an assignment cannot be changed through another coin's editor", async () => {
    const response = await request("/coins/9/assignments/4", "DELETE");
    expect(response.headers.get("HX-Reswap")).toBe("none");
    expect(calls.every(({ method }) => method === "GET")).toBe(true);
});

test("the assignment modal replaces the dedicated assignment page", async () => {
    const response = await app.handle(
        new Request("http://localhost/coins/1/assignment"),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/coins");

    const modal = await request("/coins/1/assignment-modal");
    const html = await modal.text();
    expect(html).toContain('id="coin-assignment-list"');
    expect(html).toContain('id="market-chains-list-4"');
    expect(html).toContain('id="assignment-count"');
    expect(html).not.toContain("assign-exchange-dialog");
    expect(html).not.toContain("assign-chain-dialog");
});

test("workspace editing updates its identity rather than targeting an absent table row", async () => {
    const editor = await request("/coins/1/edit-modal?view=workspace");
    expect(await editor.text()).toContain(
        'hx-target="#coin-workspace-identity"',
    );

    const response = await request("/coins/1/edit?view=workspace", "PATCH", {
        name: "New coin name",
    });

    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('id="coin-workspace-identity"');
    expect(html).toContain("New coin name");
    expect(html).not.toContain('id="coin-table-row-1"');
});

test("transfer routes are a reloadable workspace destination", async () => {
    const response = await app.handle(
        new Request("http://localhost/coins/1/routes"),
    );

    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('id="coin-workspace-identity"');
});

for (const [path, name] of [
    ["/coins", "coin"],
    ["/markets", "market"],
    ["/chain", "chain"],
] as const) {
    test(`${path}: the list controls sit in the navbar, outside the page body`, async () => {
        const response = await app.handle(
            new Request(`http://localhost${path}`),
        );

        const html = await response.text();
        const [navbar = "", page = ""] = html.split('id="main-content"');

        expect(navbar).toContain('id="page-toolbar"');
        expect(navbar).toContain(`id="${name}-filter"`);
        expect(page).not.toContain(`id="${name}-filter"`);
        // Sorting and paging still submit the form from across the document.
        expect(page).toContain(`form="${name}-filter"`);
    });

    test(`${path}: an htmx page response replaces the previous toolbar`, async () => {
        const html = await (await request(path)).text();

        expect(html).toMatch(/id="page-toolbar"[^>]*hx-swap-oob="true"/);
        expect(html).toContain(`id="${name}-filter"`);
    });
}
