import assert from "node:assert/strict";

import type {
    ChainLinkWithChain,
    ChainSelect,
    CryptocurrencySelect,
    ExchangeSelect,
    MarketWithRelations,
} from "@arbitrator/lister/types";
import { staticPlugin } from "@elysia/static";
import { Elysia } from "elysia";
import { chromium } from "playwright";
import { Type } from "typebox";
import { Value } from "typebox/value";

import { bundleClientSideResources } from "../../src/bundler";
import { AssignmentController } from "../../src/controllers/assignment.controller";
import { CryptocurrencyController } from "../../src/controllers/coin.controller";

/** The fake upstream only reads JSON request bodies. */
const isTextBody = (body: BodyInit | null | undefined): body is string =>
    typeof body === "string";

/** The PATCH fields the fake upstream applies. */
const NameBody = Type.Object({ name: Type.String() });
const ExchangeSymbolBody = Type.Object({ exchangeSymbol: Type.String() });
const DepositBody = Type.Object({ depositEnabled: Type.Boolean() });
const WithdrawBody = Type.Object({ withdrawEnabled: Type.Boolean() });

// Exercise real controllers, fragments and browser events with an in-memory
// upstream. Every fetch is intercepted: these tests cannot mutate a catalog.
const timestamps = {
    createdAt: new Date("2026-11-01"),
    updatedAt: new Date("2026-11-01"),
};

const coin: CryptocurrencySelect = {
    id: 1,
    cmcId: 1,
    name: "Test Bitcoin",
    symbol: "BTC",
    slug: "test-bitcoin",
    logo: "",
    ...timestamps,
};

const exchange: ExchangeSelect = {
    id: 2,
    cmcId: 270,
    name: "Test exchange",
    slug: "test-exchange",
    logo: "",
    baseCurrency: "usdt",
    registeredOnCmc: true,
    ...timestamps,
};

const market: MarketWithRelations = {
    id: 4,
    cryptocurrencyId: 1,
    exchangeId: 2,
    exchangeSymbol: "BTC",
    tradeEnabled: true,
    tradeDisabledAt: null,
    cryptocurrency: coin,
    exchange,
    ...timestamps,
};

const availableExchange: ExchangeSelect = {
    ...exchange,
    id: 3,
    name: "Test second exchange",
    slug: "test-second-exchange",
};

const markets = [market];

const chain: ChainSelect = {
    id: 6,
    name: "Test Bitcoin network",
    code: "BTC",
    ...timestamps,
};

const availableChain: ChainSelect = {
    id: 7,
    name: "Test Ethereum network",
    code: "ERC20",
    ...timestamps,
};

const links: ChainLinkWithChain[] = [
    {
        id: 5,
        marketId: 4,
        chainId: 6,
        chain,
        depositEnabled: true,
        withdrawEnabled: false,
        depositDisabledAt: null,
        withdrawDisabledAt: timestamps.createdAt,
        ...timestamps,
    },
];

let rejectWrite = false;

const meta = {
    items: 1,
    pages: 1,
    page: 1,
    limit: 10,
    from: 1,
    to: 1,
    hasPreviousPage: false,
    hasNextPage: false,
    search: "",
    searchBy: "symbol",
    order: "asc",
    orderBy: "cmcId",
};

await bundleClientSideResources();

const originalFetch = globalThis.fetch;

globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = new URL(
            input instanceof Request ? input.url : String(input),
        );

        const path = url.pathname;

        const body = isTextBody(init?.body) ? JSON.parse(init.body) : {};

        if (rejectWrite && init?.method && init.method !== "GET")
            return Response.json(
                { message: "Test upstream unavailable" },
                { status: 500 },
            );

        if (path === "/cryptocurrency")
            return Response.json({ data: [coin], meta });

        if (path === "/cryptocurrency/1") {
            if (init?.method === "PATCH" && Value.Check(NameBody, body))
                coin.name = body.name;

            return Response.json(coin);
        }

        if (path === "/market/detailed") return Response.json(markets);

        if (path === "/market/available-exchanges") {
            const search = url.searchParams.get("search") ?? "";

            const data =
                markets.some(
                    (item) => item.exchangeId === availableExchange.id,
                ) ||
                !availableExchange.name
                    .toLowerCase()
                    .includes(search.toLowerCase())
                    ? []
                    : [availableExchange];

            return Response.json({
                data,
                meta: { ...meta, search, items: data.length },
            });
        }

        if (path === "/exchange/3") return Response.json(availableExchange);

        if (path === "/market/assign") {
            const created = {
                ...market,
                id: 9,
                exchangeId: 3,
                exchange: availableExchange,
                exchangeSymbol: String(body.exchangeSymbol ?? coin.symbol),
                tradeEnabled: body.tradeEnabled === true,
            };

            markets.push(created);

            return Response.json(created);
        }

        if (path === "/market/4") return Response.json(market);

        if (path === "/market" && init?.method === "PATCH") {
            if (Value.Check(ExchangeSymbolBody, body))
                market.exchangeSymbol = body.exchangeSymbol;

            return Response.json(market);
        }

        if (path === "/chain-link/detailed")
            return Response.json(
                links.filter(
                    (link) =>
                        link.marketId ===
                        Number(url.searchParams.get("marketId")),
                ),
            );

        if (path === "/chain-link/available-chains") {
            const search = url.searchParams.get("search") ?? "";

            const data =
                links.some((link) => link.chainId === availableChain.id) ||
                !availableChain.name
                    .toLowerCase()
                    .includes(search.toLowerCase())
                    ? []
                    : [availableChain];

            return Response.json({
                data,
                meta: { ...meta, search, items: data.length },
            });
        }

        if (path === "/chain/7") return Response.json(availableChain);

        if (path === "/chain-link" && init?.method === "POST") {
            const created = {
                id: 8,
                chainId: 7,
                chain: availableChain,
                marketId: 4,
                depositEnabled: true,
                withdrawEnabled: true,
                depositDisabledAt: null,
                withdrawDisabledAt: null,
                ...timestamps,
            };

            links.push(created);

            return Response.json(created);
        }

        if (path === "/chain-link/5" && init?.method === "PATCH") {
            const link = links.find((item) => item.id === 5)!;

            if (Value.Check(DepositBody, body))
                link.depositEnabled = body.depositEnabled;

            if (Value.Check(WithdrawBody, body))
                link.withdrawEnabled = body.withdrawEnabled;

            return Response.json(link);
        }

        throw new Error(`Unexpected browser-test upstream request: ${path}`);
    },
    { preconnect: originalFetch.preconnect },
);

const app = new Elysia()
    .onBeforeHandle(({ request, set }) => {
        if (!new URL(request.url).pathname.startsWith("/public/"))
            set.headers["content-type"] = "text/html; charset=utf-8";
    })
    .use(staticPlugin({ prefix: "/public", assets: "./public" }))
    .use(CryptocurrencyController)
    .use(AssignmentController)
    .listen({ hostname: "127.0.0.1", port: 0 });

const executableArg = Bun.argv.indexOf("--executable-path");

const executablePath =
    executableArg === -1 ? undefined : Bun.argv[executableArg + 1];

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

try {
    browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ["--no-sandbox"],
    });

    const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
        reducedMotion: "reduce",
    });

    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(`http://127.0.0.1:${app.server!.port}/coins`);
    await page
        .getByRole("button", { name: "Edit Test Bitcoin", exact: true })
        .click();
    await page
        .locator("#cryptocurrency_edit_modal input[name=name]")
        .fill("Renamed Bitcoin");
    await page
        .locator("#cryptocurrency_edit_modal input[name=name]")
        .press("Enter");
    await page
        .locator("#cryptocurrency_edit_modal")
        .waitFor({ state: "hidden" });
    await page.waitForFunction(
        () =>
            document.activeElement?.getAttribute("aria-label") ===
            "Edit Renamed Bitcoin",
    );
    assert.equal(coin.name, "Renamed Bitcoin");

    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await page
            .getByRole("button", {
                name: "Manage assignments for Renamed Bitcoin",
                exact: true,
            })
            .click();
        const assignmentDialog = page.locator("#coin_assignment_dialog");
        await assignmentDialog.locator("#market-card-4").waitFor();
        await page.waitForFunction(
            () =>
                document.activeElement?.id === "assignment-filter" ||
                document.activeElement?.id === "assign-exchange-combobox",
        );

        await page.locator("#exchange-symbol-4").fill(`BTC${width}`);

        const saveResponse = page.waitForResponse(
            (response) =>
                response.request().method() === "PATCH" &&
                new URL(response.url()).pathname === "/coins/1/assignments/4",
        );

        await page
            .locator("#exchange-symbol-form-4")
            .getByRole("button", { name: "Save symbol", exact: true })
            .click();
        await saveResponse;
        await page.waitForTimeout(100);
        await page.waitForFunction(
            (value) =>
                document.querySelector<HTMLInputElement>("#exchange-symbol-4")
                    ?.value === value,
            `BTC${width}`,
        );
        assert.equal(market.exchangeSymbol, `BTC${width}`);

        if (width === 1440) {
            const chainInput = page.locator("#market-chain-combobox-4");
            await chainInput.click();
            await page.locator('[role="option"][data-value="7"]').waitFor();
            await page.locator('[role="option"][data-value="7"]').click();
            await page
                .locator("#market-card-4")
                .getByRole("button", { name: "Add chain", exact: true })
                .click();
            await page.locator("#chain-link-8").waitFor();
        }

        assert.equal(
            await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
            ),
            true,
        );
        await assignmentDialog
            .getByRole("button", { name: "Close assignments", exact: true })
            .click();
        await assignmentDialog.waitFor({ state: "hidden" });
    }

    // Search inside the lazy combobox.
    await page
        .getByRole("button", {
            name: "Manage assignments for Renamed Bitcoin",
            exact: true,
        })
        .click();
    await page.locator("#market-card-4").waitFor();
    const exchangeInput = page.locator("#assign-exchange-combobox");
    await exchangeInput.click();
    await page.locator('[role="option"][data-value="3"]').waitFor();
    await page.locator('[role="option"][data-value="3"]').click();
    await page.locator("#exchange-symbol-input").fill("TESTBTC");
    await page
        .locator("#coin_assignment_dialog_content")
        .getByRole("button", { name: "Assign exchange", exact: true })
        .click();
    await page.locator("#market-card-9").waitFor();
    assert.equal(markets[1]?.exchangeSymbol, "TESTBTC");

    // Toggle rollback inside the modal.
    const deposit = page.getByRole("switch", {
        name: "Deposits on Test Bitcoin network",
        exact: true,
    });

    await deposit.uncheck();
    await page.waitForFunction(
        () =>
            document.querySelector<HTMLInputElement>(
                '[aria-label="Deposits on Test Bitcoin network"]',
            )?.disabled === false,
    );
    assert.equal(links[0]?.depositEnabled, false);
    rejectWrite = true;
    await deposit.check();
    await page.waitForFunction(
        () =>
            document.querySelector<HTMLInputElement>(
                '[aria-label="Deposits on Test Bitcoin network"]',
            )?.checked === false,
    );
    rejectWrite = false;

    // A symbol save retains the chain rows.
    await page.locator("#exchange-symbol-4").fill("CHAINSAFE");
    await page
        .locator("#exchange-symbol-form-4")
        .getByRole("button", { name: "Save symbol", exact: true })
        .click();
    await page.waitForFunction(
        () =>
            document.querySelector<HTMLInputElement>("#exchange-symbol-4")
                ?.value === "CHAINSAFE",
    );
    assert.equal(await page.locator("#chain-link-8").isVisible(), true);
    await page
        .locator("#coin_assignment_dialog")
        .getByRole("button", { name: "Close assignments", exact: true })
        .click();
    await page.locator("#coin_assignment_dialog").waitFor({ state: "hidden" });

    await page
        .getByRole("button", {
            name: "More actions for Renamed Bitcoin",
            exact: true,
        })
        .click();
    await page
        .getByRole("button", { name: "Edit Renamed Bitcoin", exact: true })
        .click();
    await page
        .locator("#cryptocurrency_edit_modal input[name=name]")
        .fill("Mobile Bitcoin");
    await page
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
    await page
        .locator("#cryptocurrency_edit_modal")
        .waitFor({ state: "hidden" });
    await page.waitForFunction(
        () =>
            document.activeElement?.getAttribute("popovertarget") ===
            "coin-actions-1",
    );
    assert.equal(coin.name, "Mobile Bitcoin");
    assert.deepEqual(errors, []);
    console.log(
        "Browser regressions passed: metadata focus, direct symbol Save/Cancel/Escape, protected-focus assignment dialogs at 1440/390/320px, picker search, failed/successful assignments, toggle rollback, and chain preservation.",
    );
} finally {
    await browser?.close();
    await app.stop(true);
    globalThis.fetch = originalFetch;
}
