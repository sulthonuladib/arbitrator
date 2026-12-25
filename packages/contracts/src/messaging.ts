export const ExchangeType = "topic" as const;

export const RoutingKeys = {
    /** Coarse metadata-change notification emitted by lister. */
    metadataChanged: "metadata.changed",
} as const;

export const Queues = {
    orderbookFor: (exchange: string) => `arbitrator.orderbook.${exchange}`,
    metadataChanged: "arbitrator.metadata.changed",
} as const;
