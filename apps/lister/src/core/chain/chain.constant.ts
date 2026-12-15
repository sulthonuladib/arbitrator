import { chainOrderByKeys, chainSearchByKeys } from "./chain.schema";

export const ChainSearchByOptions: string[] = [...chainSearchByKeys];
export const ChainOrderByOptions: string[] = [...chainOrderByKeys];

/**
 * Code of the placeholder chain the collectors link a market to before its
 * real network is known ("Unmapped Chain"). Compare case-insensitively.
 */
export const UNMAPPED_CHAIN_CODE = "UNMPD";
