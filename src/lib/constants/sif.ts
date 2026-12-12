export const SIF_FUNDS = [
    {
        product_id: "cmxeeov9i0000i4riqsd7oajp",
        isin: "INF194K30358",
        name: "ARUDHA EQUITY LONG-SHORT FUND-REGULAR PLAN-GROWTH",
    },
    {
        product_id: "cmxeeovn10002i4riovwky4zb",
        isin: "INF336L30015",
        name: "REDHEX HYBRID LONG-SHORT FUND - REGULAR - GROWTH",
    },
    {
        product_id: "cmxeeovon0003i4rik57r8j5z",
        isin: "INF2F0030015",
        name: "WSIF EQUITY EX-TOP 100 LONG-SHORT FUND - REGULAR GROWTH",
    },
    {
        product_id: "cmxeeovq50004i4rislywb54z",
        isin: "INF2F0030072",
        name: "WSIF EQUITY LONG-SHORT FUND - REGULAR GROWTH",
    },
    {
        product_id: "cmxeeovli0001i4ri6bqg8hzu",
        isin: "INF194K30010",
        name: "ARUDHA HYBRID LONG-SHORT FUND-REGULAR PLAN-GROWTH",
    },
] as const;

export const SIF_ISINS: string[] = SIF_FUNDS.map((fund) => fund.isin);
export const SIF_ISIN_SET = new Set<string>(SIF_ISINS);
