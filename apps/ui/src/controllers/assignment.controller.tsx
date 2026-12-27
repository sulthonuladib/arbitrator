import { Elysia, redirect, status, t } from "elysia";

import { listChainSelectSchema } from "../../../lister/src/core/chain/chain.schema";
import { listExchangeSelectSchema } from "../../../lister/src/core/exchange/exchange.schema";
import { clientsPlugin, type AppClients } from "../plugins/clients";
import { htmx } from "../plugins/htmx";
import { formBoolean, toBoolean } from "../utils";
import {
    AssignmentError,
    ExchangeSymbolInput,
} from "../views/components/AssignmentFields";
import {
    CoinAssignmentEmpty,
    CoinAssignmentModalContent,
    type AssignmentMarketCard,
} from "../views/components/CoinAssignmentModal";
import { ComboboxOptions } from "../views/components/Combobox";
import {
    ChainLinkRow,
    MarketChainEmpty,
} from "../views/components/ExchangeAssignmentCard";

const idParam = t.Object({ id: t.Integer() });

const marketParam = t.Object({
    id: t.Integer(),
    marketId: t.Integer(),
});

const chainLinkParam = t.Object({
    id: t.Integer(),
    marketId: t.Integer(),
    chainLinkId: t.Integer(),
});

const optionQuery = t.Object({
    search: t.Optional(t.String()),
    page: t.Optional(t.Integer({ minimum: 1, default: 1 })),
});

const OPTION_LIMIT = 20;

/** Eden reports the HTTP status; a duplicate assignment is a 409. */
function isConflict(error: { status: number } | null | undefined): boolean {
    return error?.status === 409;
}

async function loadCards(
    lister: AppClients["lister"],
    coinId: number,
): Promise<AssignmentMarketCard[] | null> {
    const { data: markets, error } = await lister.market.detailed.get({
        query: { cryptocurrencyId: coinId },
    });

    if (error || !markets) return null;

    const cards = await Promise.all(
        markets.map(async (market) => {
            const { data: links } = await lister["chain-link"].detailed.get({
                query: { marketId: market.id },
            });

            return { market, links: links ?? [] };
        }),
    );

    return cards;
}

async function renderAssignments(lister: AppClients["lister"], coinId: number) {
    const { data: coin, error } = await lister
        .cryptocurrency({ id: coinId })
        .get();

    if (error || !coin) return null;

    const cards = await loadCards(lister, coinId);

    if (!cards) return null;

    return <CoinAssignmentModalContent coin={coin} cards={cards} />;
}

async function renderChainEmptyPartial(
    lister: AppClients["lister"],
    marketId: number,
) {
    const { data: links, error } = await lister["chain-link"].detailed.get({
        query: { marketId },
    });

    if (error || !links) return null;

    return (
        <hx-partial
            hx-target={`#market-chains-empty-${marketId}`}
            hx-swap="outerMorph"
        >
            <MarketChainEmpty marketId={marketId} hidden={links.length > 0} />
        </hx-partial>
    );
}

export const AssignmentController = new Elysia({
    name: "assignment",
    tags: ["assignment"],
})
    .use(clientsPlugin)
    .use(htmx())

    /** The shared assignment modal's content for one coin. */
    .get(
        "/coins/:id/assignment-modal",
        { params: idParam },
        async ({ params, hx, lister }) => {
            if (!hx.isHTMX) return redirect("/coins");

            const content = await renderAssignments(lister, params.id);

            if (!content) {
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to load assignments. Try again.",
                    },
                });

                return status("No Content");
            }

            return content;
        },
    )

    /** Preserve the old workspace URL by sending visitors to the coins list. */
    .get("/coins/:id/assignment", { params: idParam }, () => redirect("/coins"))

    .get(
        "/coins/:id/available-exchanges/options",
        { params: idParam, query: optionQuery },
        async ({ params, query, lister }) => {
            const search = query.search ?? "";

            const { data, error } = await lister.market[
                "available-exchanges"
            ].get({
                query: {
                    cryptocurrencyId: params.id,
                    page: query.page,
                    limit: OPTION_LIMIT,
                    search,
                    searchBy: "name",
                    orderBy: "name",
                    order: "asc",
                },
            });

            if (error || !data) {
                return (
                    <ComboboxOptions
                        items={[]}
                        emptyMessage="Unable to load exchanges. Try again."
                    />
                );
            }

            return (
                <ComboboxOptions
                    items={data.data.map((exchange) => ({
                        value: String(exchange.id),
                        label: exchange.name,
                        detail: exchange.slug,
                        logo: exchange.logo,
                    }))}
                    nextPage={
                        data.meta.hasNextPage ? data.meta.page + 1 : undefined
                    }
                    emptyMessage={
                        search
                            ? `No exchanges match "${search}".`
                            : "Every exchange is already assigned."
                    }
                />
            );
        },
    )

    .get(
        "/coins/:id/available-exchanges",
        { params: idParam, query: listExchangeSelectSchema },
        async ({ params, query, hx, lister }) => {
            if (!hx.isHTMX) return redirect("/coins");

            const { data, error } = await lister.market[
                "available-exchanges"
            ].get({
                query: {
                    ...query,
                    cryptocurrencyId: params.id,
                    limit: OPTION_LIMIT,
                    searchBy: "name",
                    orderBy: "name",
                    order: "asc",
                },
            });

            if (error || !data) {
                return status(502, "Unable to load exchanges. Try again.");
            }

            return (
                <ComboboxOptions
                    items={data.data.map((exchange) => ({
                        value: String(exchange.id),
                        label: exchange.name,
                        detail: exchange.slug,
                        logo: exchange.logo,
                    }))}
                    nextPage={
                        data.meta.hasNextPage ? data.meta.page + 1 : undefined
                    }
                    emptyMessage="No exchanges match."
                />
            );
        },
    )

    /** Assign without leaving the modal; returns the whole modal content. */
    .post(
        "/coins/:id/assignments",
        {
            params: idParam,
            body: t.Object({
                exchangeId: t.Optional(t.String()),
                exchangeSymbol: t.Optional(t.String()),
                tradeEnabled: t.Optional(formBoolean),
            }),
        },
        async ({ params, body, hx, lister }) => {
            const exchangeId = Number(body.exchangeId);

            if (!Number.isInteger(exchangeId) || exchangeId <= 0) {
                return status(
                    422,
                    <AssignmentError message="Choose an exchange to assign." />,
                );
            }

            const tradeEnabled = toBoolean(body.tradeEnabled);
            let exchangeSymbol: string | undefined;

            if (body.exchangeSymbol !== undefined) {
                const trimmed = body.exchangeSymbol.trim();

                if (trimmed.length > 255) {
                    return status(
                        422,
                        <AssignmentError message="Enter a symbol of 1 to 255 characters." />,
                    );
                }

                if (trimmed.length > 0) exchangeSymbol = trimmed;
            }

            const { data: market, error } = await lister.market.assign.post({
                cryptocurrencyId: params.id,
                exchangeId,
                exchangeSymbol,
                tradeEnabled,
            });

            if (error || !market) {
                if (isConflict(error)) {
                    return status(
                        422,
                        <AssignmentError message="That exchange is already assigned. Choose another exchange." />,
                    );
                }

                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to assign the exchange. Try again.",
                    },
                });

                return status("No Content");
            }

            hx.triggerEvent({
                "make-toast": {
                    level: "success",
                    message: "Exchange assigned",
                },
            });

            const content = await renderAssignments(lister, params.id);

            if (!content) {
                hx.reswap("none");

                return status("No Content");
            }

            return content;
        },
    )

    .patch(
        "/coins/:id/assignments/:marketId",
        {
            params: marketParam,
            body: t.Object({
                tradeEnabled: t.Optional(formBoolean),
                exchangeSymbol: t.Optional(t.String()),
            }),
        },
        async ({ params, body, hx, lister }) => {
            const { data: market, error: findError } = await lister
                .market({ id: params.marketId })
                .get();

            if (findError || !market || market.cryptocurrencyId !== params.id) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Assignment not found. Reopen assignments.",
                    },
                });

                return status("No Content");
            }

            if (body.exchangeSymbol !== undefined) {
                const rawSymbol = body.exchangeSymbol;
                const trimmed = rawSymbol.trim();

                if (trimmed.length === 0 || trimmed.length > 255) {
                    return status(
                        422,
                        <>
                            <AssignmentError message="Enter a symbol of 1 to 255 characters." />
                            <hx-partial
                                hx-target={`#exchange-symbol-${params.marketId}`}
                                hx-swap="outerMorph"
                            >
                                <ExchangeSymbolInput
                                    id={`exchange-symbol-${params.marketId}`}
                                    value={rawSymbol}
                                    invalid
                                    describedBy={`symbol-error-${params.marketId}`}
                                />
                            </hx-partial>
                        </>,
                    );
                }

                const { data: updated, error } = await lister.market.patch({
                    exchangeId: market.exchangeId,
                    cryptocurrencyId: market.cryptocurrencyId,
                    tradeEnabled: market.tradeEnabled,
                    exchangeSymbol: trimmed,
                });

                if (error || !updated) {
                    hx.reswap("none");
                    hx.triggerEvent({
                        "make-toast": {
                            level: "error",
                            message: "Unable to save the symbol. Try again.",
                        },
                    });

                    return status("No Content");
                }

                // Reload the card with its chain links so the chain list stays.
                const cards = await loadCards(lister, params.id);

                const card = cards?.find(
                    (entry) => entry.market.id === params.marketId,
                );

                if (!card) {
                    hx.reswap("none");

                    return status("No Content");
                }

                hx.triggerEvent({
                    "make-toast": { level: "success", message: "Symbol saved" },
                });

                const content = await renderAssignments(lister, params.id);

                return content ?? status("No Content");
            }

            const { error } = await lister.market.patch({
                exchangeId: market.exchangeId,
                cryptocurrencyId: market.cryptocurrencyId,
                tradeEnabled: toBoolean(body.tradeEnabled),
            });

            if (error) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to update trading. Try again.",
                    },
                    "assignment-toggle-error": {
                        tradeEnabled: market.tradeEnabled,
                    },
                });

                return status("No Content");
            }

            return status("No Content");
        },
    )

    .delete(
        "/coins/:id/assignments/:marketId",
        { params: marketParam },
        async ({ params, hx, lister }) => {
            const { data: market, error: findError } = await lister
                .market({ id: params.marketId })
                .get();

            if (findError || !market || market.cryptocurrencyId !== params.id) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Assignment not found.",
                    },
                });

                return status("No Content");
            }

            const { error } = await lister.market.unassign.post({
                exchangeId: market.exchangeId,
                cryptocurrencyId: market.cryptocurrencyId,
            });

            if (error) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to unassign the exchange. Try again.",
                    },
                });

                return status("No Content");
            }

            hx.triggerEvent({
                "make-toast": {
                    level: "success",
                    message: "Exchange assignment removed",
                },
            });

            const cards = await loadCards(lister, params.id);

            const remaining = cards?.length ?? 0;

            return (
                <>
                    <hx-partial
                        hx-target={`#market-card-${params.marketId}`}
                        hx-swap="delete"
                    ></hx-partial>
                    <hx-partial
                        hx-target="#coin-assignment-empty"
                        hx-swap="outerMorph"
                    >
                        <CoinAssignmentEmpty hidden={remaining > 0} />
                    </hx-partial>
                    <hx-partial
                        hx-target="#assignment-count"
                        hx-swap="outerMorph"
                    >
                        <span
                            id="assignment-count"
                            class="badge badge-ghost badge-sm tabular-nums"
                        >
                            {remaining}
                        </span>
                    </hx-partial>
                </>
            );
        },
    )

    .get(
        "/coins/:id/assignments/:marketId/available-chains/options",
        { params: marketParam, query: optionQuery },
        async ({ params, query, hx, lister }) => {
            if (!hx.isHTMX) return redirect("/coins");

            return await availableChainsOptions(
                lister,
                params.marketId,
                query.search ?? "",
                query.page ?? 1,
            );
        },
    )

    .get(
        "/coins/:id/assignments/:marketId/available-chains",
        { params: marketParam, query: listChainSelectSchema },
        async ({ params, query, hx, lister }) => {
            if (!hx.isHTMX) return redirect("/coins");

            return await availableChainsOptions(
                lister,
                params.marketId,
                query.search ?? "",
                query.page ?? 1,
            );
        },
    )

    .post(
        "/coins/:id/assignments/:marketId/chains",
        {
            params: marketParam,
            body: t.Object({ chainId: t.Optional(t.String()) }),
        },
        async ({ params, body, hx, lister }) => {
            const chainId = Number(body.chainId);

            if (!Number.isInteger(chainId) || chainId <= 0) {
                return status(
                    422,
                    <AssignmentError message="Choose a chain to link." />,
                );
            }

            const { data: link, error } = await lister["chain-link"].post({
                marketId: params.marketId,
                chainId,
            });

            if (error || !link) {
                if (isConflict(error)) {
                    return status(
                        422,
                        <AssignmentError message="That chain is already assigned to this market. Choose another." />,
                    );
                }

                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to assign the chain. Try again.",
                    },
                });

                return status("No Content");
            }

            const { data: links } = await lister["chain-link"].detailed.get({
                query: { marketId: params.marketId },
            });

            const created = links?.find((item) => item.id === link.id);

            if (!created) {
                hx.reswap("none");

                return status("No Content");
            }

            hx.triggerEvent({
                "make-toast": { level: "success", message: "Chain linked" },
            });

            return (
                <>
                    <ChainLinkRow
                        coinId={params.id}
                        marketId={params.marketId}
                        link={created}
                    />
                    {await renderChainEmptyPartial(lister, params.marketId)}
                </>
            );
        },
    )

    .patch(
        "/coins/:id/assignments/:marketId/chains/:chainLinkId",
        {
            params: chainLinkParam,
            body: t.Object({
                depositEnabled: t.Optional(formBoolean),
                withdrawEnabled: t.Optional(formBoolean),
            }),
        },
        async ({ params, body, hx, lister }) => {
            const depositEnabled = toBoolean(body.depositEnabled);
            const withdrawEnabled = toBoolean(body.withdrawEnabled);

            const { error } = await lister["chain-link"]({
                id: params.chainLinkId,
            }).patch({
                depositEnabled,
                withdrawEnabled,
            });

            if (error) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to update the chain. Try again.",
                    },
                    "assignment-toggle-error": {
                        depositEnabled:
                            depositEnabled !== undefined
                                ? !depositEnabled
                                : undefined,
                        withdrawEnabled:
                            withdrawEnabled !== undefined
                                ? !withdrawEnabled
                                : undefined,
                    },
                });

                return status("No Content");
            }

            return status("No Content");
        },
    )

    .delete(
        "/coins/:id/assignments/:marketId/chains/:chainLinkId",
        { params: chainLinkParam },
        async ({ params, hx, lister }) => {
            const { error } = await lister["chain-link"]({
                id: params.chainLinkId,
            }).delete();

            if (error) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to unassign the chain. Try again.",
                    },
                });

                return status("No Content");
            }

            hx.triggerEvent({
                "make-toast": {
                    level: "success",
                    message: "Chain assignment removed",
                },
            });

            return (
                (await renderChainEmptyPartial(lister, params.marketId)) ?? ""
            );
        },
    );

async function availableChainsOptions(
    lister: AppClients["lister"],
    marketId: number,
    search: string,
    page: number,
) {
    const { data, error } = await lister["chain-link"]["available-chains"].get({
        query: {
            marketId,
            page,
            limit: OPTION_LIMIT,
            search,
            searchBy: "name",
            orderBy: "name",
            order: "asc",
        },
    });

    if (error || !data) {
        return (
            <ComboboxOptions
                items={[]}
                emptyMessage="Unable to load chains. Try again."
            />
        );
    }

    return (
        <ComboboxOptions
            items={data.data.map((chain) => ({
                value: String(chain.id),
                label: chain.name,
                detail: chain.code,
            }))}
            nextPage={data.meta.hasNextPage ? data.meta.page + 1 : undefined}
            emptyMessage={
                search
                    ? `No chains match "${search}".`
                    : "Every chain is already linked."
            }
        />
    );
}
