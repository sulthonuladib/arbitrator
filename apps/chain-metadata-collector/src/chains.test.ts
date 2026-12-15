import { describe, expect, test } from "bun:test";

import { resolveChain } from "./chains";

/**
 * Guards the deterministic chain normalization. The bug that motivated these
 * cases: treating every distinct exchange label as a new chain fragmented one
 * network into many (9 separate Bitcoin chains).
 */
describe("resolveChain", () => {
    test("folds Bitcoin spellings onto one BTC chain", () => {
        for (const label of [
            "BTC",
            "BTC-Segwit",
            "SEGWITBTC",
            "BTCBRC",
            "BTCRUNES",
            "BTCTAP",
            "ORDIBTC",
        ]) {
            expect(resolveChain(label).code).toBe("BTC");
        }
    });

    test("does not fold genuinely distinct Bitcoin-adjacent chains", () => {
        for (const label of ["RBTC", "LBTC"]) {
            expect(resolveChain(label).canonical).toBe(false);
        }
    });

    test("strips network qualifiers", () => {
        const cases: Array<[string, string]> = [
            ["LINEAETH", "LINEA"],
            ["SCROLLETH", "SCROLL"],
            ["MANTAETH", "MANTA"],
            ["BLASTETH", "BLAST"],
            ["STRKETH", "STARKNET"],
            ["ZKLETH", "ZKL"],
            ["KAVAEVM", "KAVA"],
            ["ZILEVM", "ZIL"],
            ["ZILLIQA 2", "ZIL"],
            ["HYPEEVM", "HYPE"],
            ["FILEVM", "FIL"],
            ["XDB CHAIN", "XDC"],
            ["Kava EVM Co-Chain", "KAVA"],
            ["LIGHTNING_NETWORK", "LIGHTNING"],
            ["ZETACHAIN", "ZETA"],
            ["AB Core", "ABCORE"],
        ];

        for (const [label, expected] of cases) {
            expect(resolveChain(label).code).toBe(expected);
        }
    });

    test("resolves the evidence-backed chain-review mappings", () => {
        const cases: Array<[string, string]> = [
            ["ZKV2", "ZKSYNC"],
            ["ARBINOVA", "ARBNOVA"],
            ["AVAXX-Chain", "XAVAX"],
            ["BBN", "BABY"],
            ["BBSCAN", "BOUNCEBIT"],
            ["BLACKFORT", "BXN"],
            ["BTRBTC", "BITLAYER"],
            ["CANTON_NETWORK", "CANTON"],
            ["CASPER", "CSPR"],
            ["Citrea Mainnet", "CITREA"],
            ["COREDAO", "CORE"],
            ["DATA_NETWORK", "STORY"],
            ["DIGIBYTE", "DGB"],
            ["DOTAH", "DOT"],
            ["ECASH", "XEC"],
            ["ENERGI", "NRG"],
            ["Fractal", "FB"],
            ["GOBOB", "BOB"],
            ["GTEVM", "GT"],
            ["HSK", "HASHKEY"],
            ["KATAN", "KATANA"],
            ["KCALP", "PHANTASMA"],
            ["KLEVER", "KLV"],
            ["KSMAH", "KSM"],
            ["LUKSO", "LYX"],
            ["LUNANEW", "LUNA"],
            ["MATIC_E", "MATIC"],
            ["MERLBTC", "MERLIN"],
            ["merlinchain", "MERLIN"],
            ["Nibiru", "NIBI"],
            ["NUMBERS", "NUM"],
            ["OGY", "ICP"],
            ["PLATON", "LAT"],
            ["Ritual Chain", "RITUAL"],
            ["SHM", "SHARDEUM"],
            ["SOVRBTC", "RSK"],
            ["turingbitchain", "TBC"],
            ["WAXL", "AXL"],
            ["World Chain", "WLD"],
            ["XION", "VERONA"],
            ["ZEROGRAVITY", "0G"],
            ["ZIG_FINANCE", "ZIG"],
            ["Zkverify", "VFY"],
            ["X Layer", "XLAYER"],
            ["Avalanche X-Chain", "XAVAX"],
            ["Enjin Relay Chain", "ENJ"],
            ["EthereumPoW", "ETHW"],
            ["N3", "NEO"],
            ["Internet Computer", "ICP"],
            ["IOTA Stardust", "IOTA"],
            ["Chia", "XCH"],
            ["Robinhood Chain", "ROBINHOOD"],
            ["TFUEL", "THETA"],
            ["Unichain", "UNICHAIN"],
            ["Cronos POS", "CRONOS_POS"],
        ];

        for (const [label, expected] of cases) {
            expect(resolveChain(label).code).toBe(expected);
            expect(resolveChain(label).canonical).toBe(true);
        }
    });

    test("keeps generic labels scoped to the exchange that uses them", () => {
        // Gate calls Vaulta A, Neo GAS, Story IP and MemeCore M.
        expect(resolveChain("A", undefined, true, "gate").code).toBe("EOS");
        expect(resolveChain("GAS", undefined, true, "gate").code).toBe("NEO");
        expect(resolveChain("IP", undefined, true, "gate").code).toBe("STORY");
        expect(resolveChain("M", undefined, true, "gate").code).toBe(
            "MEMECORE",
        );
        // LBank calls Conflux eSpace EVM, Enjin relay and Saga's explorer
        // mintscan.
        expect(resolveChain("EVM", undefined, true, "lbank").code).toBe(
            "CFXEVM",
        );
        expect(resolveChain("RELAY", undefined, true, "lbank").code).toBe(
            "ENJ",
        );
        expect(resolveChain("MINTSCAN", undefined, true, "lbank").code).toBe(
            "SAGA",
        );
        // OKX's `Data` rail is the renamed Story/Data Network chain.
        expect(resolveChain("Data", undefined, true, "okx").code).toBe("STORY");

        for (const label of [
            "A",
            "GAS",
            "IP",
            "M",
            "EVM",
            "RELAY",
            "MINTSCAN",
        ]) {
            expect(resolveChain(label).canonical).toBe(false);
        }

        expect(resolveChain("Data").canonical).toBe(false);
    });

    test("keeps Etherlink distinct from Tezos L1", () => {
        for (const label of ["etherlink", "XTZEVM", "XTZ EVM", "Tezos EVM"]) {
            expect(resolveChain(label).code).toBe("ETHERLINK");
        }

        expect(resolveChain("XTZ").code).toBe("XTZ");
    });

    test("keeps chains that merely resemble another", () => {
        const distinct = [
            "OPBNB", // not Optimism
            "ARBNOVA", // not Arbitrum One
            "ETHW", // not Ethereum
            "MEGAETH",
            "FRAXTAL", // not FRAX
            "MOVEMENT", // not MOVE
        ];

        for (const label of distinct) {
            expect(resolveChain(label).canonical).toBe(false);
            expect(resolveChain(label).code).toBe(label.toUpperCase());
        }
    });

    test("uses the adapter hint and falls back to UNMPD", () => {
        expect(resolveChain("BEP20(BSC)", "bsc").code).toBe("BSC");
        expect(resolveChain("ERC20").code).toBe("ETH");
        expect(resolveChain("").code).toBe("UNMPD");
    });

    test("no-canonicalize keeps the raw label", () => {
        expect(resolveChain("BTC-Segwit", undefined, false).code).toBe(
            "BTC_SEGWIT",
        );
    });

    test("folds venue spellings from rs chain sync", () => {
        const cases: Array<[string, string]> = [
            ["Ethereum", "ETH"],
            ["Binance Smartchain", "BSC"],
            ["Ton Network", "TON"],
            ["Avalanche C-Chain", "AVAXC"],
            ["Roninchain", "RONIN"],
            ["Ripple", "XRP"],
            ["Conflux Network", "CFX"],
            ["GRAM", "TON"],
            ["stacks", "STX"],
            ["Arweave", "AR"],
            ["MetisToken", "METIS"],
            ["StellarLumens", "XLM"],
            ["XDCNetworkXDC", "XDC"],
            ["Babylon", "BABY"],
            ["Terra Classic", "LUNC"],
            ["WAX", "WAXP"],
            ["PeaqEvm", "PEAQ"],
            ["StratisEVM", "STRAX"],
            ["STATEMINT", "DOT"],
            ["PolkadotAssetHub", "DOT"],
            ["SPL", "SOL"],
            ["OEP4", "ONT"],
            ["KIP7", "KLAY"],
            ["ZRC2", "ZIL"],
            ["STELLAR TOKEN", "XLM"],
            ["XPL", "PLASMA"],
            ["Plasma", "PLASMA"],
        ];

        for (const [label, expected] of cases) {
            expect(resolveChain(label).code).toBe(expected);
        }
    });

    test("MEXC Name(TICKER) labels keep the ticker for unknown chains", () => {
        const cases: Array<[string, string]> = [
            ["Ethereum(ERC20)", "ETH"],
            ["BNB Smart Chain(BEP20)", "BSC"],
            ["Solana(SOL)", "SOL"],
            ["Arbitrum One(ARB)", "ARB"],
            ["Avalanche C Chain(AVAX CCHAIN)", "AVAXC"],
            ["Toncoin(TON)", "TON"],
            ["APTOS(APT)", "APT"],
            ["Chiliz Chain(CHZ2)", "CHZ"],
            ["Optimism(OP)", "OP"],
            ["Ripple(XRP)", "XRP"],
            ["VAULTA(EOS)", "EOS"],
            ["NEAR Protocol(NEAR)", "NEAR"],
            ["Stellar(XLM)", "XLM"],
            ["Hedera(HBAR)", "HBAR"],
            ["Kaia (KAIA)", "KLAY"],
            ["Bittensor(TAO)", "TAO"],
            ["NONE", "UNMPD"],
        ];

        for (const [label, expected] of cases) {
            expect(resolveChain(label).code).toBe(expected);
        }

        expect(resolveChain("Bittensor(TAO)").name).toBe("Bittensor");
    });
});
