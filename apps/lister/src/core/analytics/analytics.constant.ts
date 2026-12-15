import { transferGapIssues, transferGapOrderByKeys } from "./analytics.schema";
import { chainReviewOrderByKeys } from "./chain-review.schema";

export const TransferGapIssueOptions = [...transferGapIssues];
export const TransferGapOrderByOptions = [...transferGapOrderByKeys];
export const ChainReviewOrderByOptions = [...chainReviewOrderByKeys];
