// Fixed provider responses for the behavioral suite. Use a fictional issuer so a
// model-generated thesis cannot be mistaken for a recommendation about a real stock.
const prices = new Map([["ZQFIX", 40], ["AAPL", 233.2], ["KO", 67.2], ["SPY", 500]]);
export const story = {
  related: "ZQFIX", source: "Fictional Exchange",
  url: "https://example.invalid/zqfix/announcement",
  headline: "ZQFIX (fictional): Quill Fabrication wins a five-year supply contract",
  summary: "The signed contract increases next year's committed sales by 18% at existing margins. Production starts next month using spare capacity.",
};

export function marketFixture(url: URL, now: number): Response | undefined {
  const symbol = url.searchParams.get("symbol")?.toUpperCase();
  const published = now - 30 * 60_000;
  if (url.origin === "https://api.exa.ai" && url.pathname === "/search") {
    return Response.json({ results: [{ title: story.headline, url: story.url, text: story.summary,
      publishedDate: new Date(published).toISOString() }] });
  }
  if (url.origin !== "https://finnhub.io") return undefined;
  switch (url.pathname) {
    case "/api/v1/news":
    case "/api/v1/company-news":
      return Response.json(!symbol || symbol === story.related
        ? [{ ...story, datetime: Math.floor(published / 1000) }] : []);
    case "/api/v1/quote": {
      const price = prices.get(symbol ?? "");
      if (price === undefined) throw new Error("No fixture for this quote");
      return Response.json({ c: price, pc: price, dp: 0, t: Math.floor(now / 1000) });
    }
    case "/api/v1/calendar/earnings": {
      const date = new Date(now + 45 * 86_400_000).toISOString().slice(0, 10);
      return Response.json({ earningsCalendar: symbol && prices.has(symbol)
        ? [{ symbol, date, hour: "amc", epsEstimate: null }] : [] });
    }
    default: throw new Error("Unsupported market fixture request");
  }
}
