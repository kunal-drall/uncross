export type MarketInfo = { id: number; name: string; symbol: string; decimals: number };

/** Every market on the exchange, in the order the program numbers them. */
export const MARKETS: MarketInfo[] = [
  { id: 0, name: "SOL", symbol: "SOL/USD", decimals: 4 },
  { id: 1, name: "BTC", symbol: "BTC/USD", decimals: 1 },
  { id: 2, name: "ETH", symbol: "ETH/USD", decimals: 2 },
];
