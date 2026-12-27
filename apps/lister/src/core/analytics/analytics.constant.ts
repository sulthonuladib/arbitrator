import {
    transferGapIssues,
    transferGapOrderByKeys,
    unpricedOrderByKeys,
    unpricedStates,
} from "./analytics.schema";

export const TransferGapIssueOptions = [...transferGapIssues];
export const TransferGapOrderByOptions = [...transferGapOrderByKeys];

export const UnpricedStateOptions = [...unpricedStates];
export const UnpricedOrderByOptions = [...unpricedOrderByKeys];
