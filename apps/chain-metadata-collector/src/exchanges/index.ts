import type { ExchangeSlug } from "../config";
import { binanceAdapter } from "./binance";
import { bitgetAdapter } from "./bitget";
import { bybitAdapter } from "./bybit";
import { gateIoAdapter } from "./gate-io";
import { indodaxAdapter } from "./indodax";
import { kucoinAdapter } from "./kucoin";
import { lbankAdapter } from "./lbank";
import { mexcAdapter } from "./mexc";
import { mobeeAdapter } from "./mobee";
import { okxAdapter } from "./okx";
import { pintuAdapter } from "./pintu";
import { pluangAdapter } from "./pluang";
import { rekuAdapter } from "./reku";
import { tokocryptoAdapter } from "./tokocrypto";
import type { ExchangeAdapter } from "./types";

const ADAPTERS: Record<ExchangeSlug, ExchangeAdapter> = {
    binance: binanceAdapter,
    gate: gateIoAdapter,
    indodax: indodaxAdapter,
    kucoin: kucoinAdapter,
    mexc: mexcAdapter,
    okx: okxAdapter,
    bybit: bybitAdapter,
    bitget: bitgetAdapter,
    pintu: pintuAdapter,
    "rekeningku-com": rekuAdapter,
    mobee: mobeeAdapter,
    lbank: lbankAdapter,
    tokocrypto: tokocryptoAdapter,
    pluang: pluangAdapter,
};

export function getAdapter(slug: ExchangeSlug): ExchangeAdapter {
    return ADAPTERS[slug];
}

export type { ExchangeAdapter } from "./types";
