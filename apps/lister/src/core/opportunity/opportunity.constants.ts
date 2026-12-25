export const OPPORTUNITY_ROUTES = {
    "idr-usdt": { buy: "idr", sell: "usdt" },
    "usdt-idr": { buy: "usdt", sell: "idr" },
    "usdt-usdt": { buy: "usdt", sell: "usdt" },
    "idr-idr": { buy: "idr", sell: "idr" },
} as const;

export const OPPORTUNITY_ROUTE_KEYS = [
    "idr-usdt",
    "usdt-idr",
    "usdt-usdt",
    "idr-idr",
] as const;

export type OpportunityRouteKey = (typeof OPPORTUNITY_ROUTE_KEYS)[number];
