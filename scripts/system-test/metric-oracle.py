"""Independent test oracle for the system test plan.

Recomputes the governed finance metrics and profile statistics from the raw
fixture JSON using only the Python standard library, so expected results do
not depend on the application code under test.

Usage: python3 -I scripts/system-test/metric-oracle.py \
    evaluation/fixtures/finance/finance-regression-v1.json
"""

import json
import math
import statistics
import sys


def metrics(prices):
    total_return = (prices[-1] / prices[0] - 1) * 100
    returns = [prices[i] / prices[i - 1] - 1 for i in range(1, len(prices))]
    # Monthly fixture: annualize the sample standard deviation by sqrt(12).
    volatility = statistics.stdev(returns) * math.sqrt(12) * 100
    peak, drawdown = prices[0], 0.0
    for price in prices:
        peak = max(peak, price)
        drawdown = min(drawdown, price / peak - 1)
    return round(total_return, 4), round(volatility, 4), round(drawdown * 100, 4)


def main(path):
    rows = json.load(open(path))["rows"]
    closes = [row["close"] for row in rows]
    print("profile: rows=%d min=%s mean=%.6f max=%s population_sd=%.6f "
          "distinct_close=%d distinct_date=%d" % (
              len(closes), min(closes), statistics.mean(closes), max(closes),
              statistics.pstdev(closes), len(set(closes)),
              len({row["date"] for row in rows})))
    by_ticker = {}
    for row in rows:
        by_ticker.setdefault(row["ticker"], []).append((row["date"], row["close"]))
    print("ticker  total_return%  volatility%  max_drawdown%")
    for ticker, series in sorted(by_ticker.items()):
        series.sort()
        print(ticker, *metrics([close for _, close in series]))


if __name__ == "__main__":
    main(sys.argv[1])
