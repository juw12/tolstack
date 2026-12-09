/* tolstack, quick stack in the browser: the 1-D stack-up math of tolstack/stack.py in plain JavaScript.

   The same conventions as the Python tool, so both give the same numbers:
   - A row's band is [nominal - minus, nominal + plus]; plus and minus are both written as positive numbers.
   - A band that is not symmetric is centred first: mean = nominal + (plus - minus) / 2,
     half range h = (plus + minus) / 2.
   - Spread of a row inside its band:
       normal      the band is +/- sigmaLevel sigma (3)     sigma = h / sigmaLevel
       uniform     flat over the band                       sigma = h / sqrt(3)
       triangular  peak at the centre of the band           sigma = h / sqrt(6)
   - RSS result = mean +/- sigmaLevel * sqrt(sum of sigma^2).
   - Cp = (USL - LSL) / (6 sigma), Cpk = min(USL - mean, mean - LSL) / (3 sigma), parts per million
     outside the limits from the normal approximation of the sum.

   Used by index.html beside this file and by Node for the checks (tests/test_web_calc.py). Nothing here
   reads the page or the network. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.tolstackCalc = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DISTRIBUTIONS = ["normal", "uniform", "triangular"];

  function isNumber(value) {
    return typeof value === "number" && isFinite(value);
  }

  /* "0,05" and " 12.5 " are numbers; "" and "abc" are not (null). */
  function toNumber(text) {
    if (typeof text === "number") return isFinite(text) ? text : null;
    var cleaned = String(text == null ? "" : text).trim().replace(",", ".");
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(cleaned)) return null;
    var value = Number(cleaned);
    return isFinite(value) ? value : null;
  }

  function halfRange(row) {
    return (row.plus + row.minus) / 2;
  }

  function meanShift(row) {
    return (row.plus - row.minus) / 2;
  }

  function sigmaDivisor(dist, sigmaLevel) {
    var name = String(dist || "normal").toLowerCase();
    if (name === "uniform") return Math.sqrt(3);
    if (name === "triangular") return Math.sqrt(6);
    if (name !== "normal") throw new Error("unknown spread '" + dist + "', use one of " + DISTRIBUTIONS.join(", "));
    return sigmaLevel;
  }

  function sigmaOf(row, sigmaLevel) {
    return halfRange(row) / sigmaDivisor(row.dist, sigmaLevel);
  }

  /* Share of a standard normal below z, to double precision (Hart's rational approximation, as given by
     G. West, "Better approximations to cumulative normal functions", 2005). */
  function phi(z) {
    var size = Math.abs(z);
    var tail;
    if (size > 37) {
      tail = 0;
    } else {
      var bell = Math.exp((-size * size) / 2);
      if (size < 7.07106781186547) {
        var top = 3.52624965998911e-2 * size + 0.700383064443688;
        top = top * size + 6.37396220353165;
        top = top * size + 33.912866078383;
        top = top * size + 112.079291497871;
        top = top * size + 221.213596169931;
        top = top * size + 220.206867912376;
        var bottom = 8.83883476483184e-2 * size + 1.75566716318264;
        bottom = bottom * size + 16.064177579207;
        bottom = bottom * size + 86.7807322029461;
        bottom = bottom * size + 296.564248779674;
        bottom = bottom * size + 637.333633378831;
        bottom = bottom * size + 793.826512519948;
        bottom = bottom * size + 440.413735824752;
        tail = (bell * top) / bottom;
      } else {
        var chain = size + 1 / (size + 2 / (size + 3 / (size + 4 / (size + 0.65))));
        tail = bell / (chain * 2.506628274631);
      }
    }
    return z > 0 ? 1 - tail : tail;
  }

  /* What is wrong with the rows or the limits, in words; [] when the stack can be worked out. */
  function problems(rows, lsl, usl) {
    var found = [];
    if (!rows || !rows.length) found.push("There is no row yet.");
    (rows || []).forEach(function (row, index) {
      var name = row.label || "Row " + (index + 1);
      if (!isNumber(row.nominal)) found.push(name + ": the nominal is not a number.");
      if (!isNumber(row.plus) || !isNumber(row.minus)) found.push(name + ": a tolerance is not a number.");
      else if (halfRange(row) < 0) found.push(name + ": the band is negative (+" + row.plus + " / -" + row.minus + ").");
      if (row.direction !== 1 && row.direction !== -1) found.push(name + ": the direction must be + or -.");
      if (DISTRIBUTIONS.indexOf(String(row.dist || "normal").toLowerCase()) < 0) found.push(name + ": unknown spread.");
    });
    if (isNumber(lsl) && isNumber(usl) && lsl > usl) found.push("The lower limit " + lsl + " is above the upper limit " + usl + ".");
    return found;
  }

  /* Worst case, RSS, share of each row, Cp, Cpk and ppm. options: {lsl, usl, sigmaLevel}; a limit that is
     not given is null. Throws with the first problem when the rows cannot be worked out. */
  function analyze(rows, options) {
    options = options || {};
    var lsl = isNumber(options.lsl) ? options.lsl : null;
    var usl = isNumber(options.usl) ? options.usl : null;
    var sigmaLevel = isNumber(options.sigmaLevel) ? options.sigmaLevel : 3;
    var wrong = problems(rows, lsl, usl);
    if (wrong.length) throw new Error(wrong[0]);

    var nominal = 0;
    var mean = 0;
    var worst = 0;
    var totalVariance = 0;
    var variances = rows.map(function (row) {
      nominal += row.direction * row.nominal;
      mean += row.direction * (row.nominal + meanShift(row));
      worst += halfRange(row);
      var variance = Math.pow(sigmaOf(row, sigmaLevel), 2);
      totalVariance += variance;
      return variance;
    });
    var sigma = Math.sqrt(totalVariance);
    var rss = sigmaLevel * sigma;
    var result = {
      nominal: nominal,
      mean: mean,
      wcMin: mean - worst,
      wcMax: mean + worst,
      rss: rss,
      rssMin: mean - rss,
      rssMax: mean + rss,
      contributions: variances.map(function (variance) {
        return (100 * variance) / (totalVariance || 1);
      }),
      lsl: lsl,
      usl: usl,
      sigma: sigma,
      sigmaLevel: sigmaLevel,
      cp: null,
      cpk: null,
      ppm: null,
      yieldPct: null,
    };
    if (sigma > 0) {
      if (lsl !== null && usl !== null) result.cp = (usl - lsl) / (6 * sigma);
      var sides = [];
      if (usl !== null) sides.push((usl - mean) / (3 * sigma));
      if (lsl !== null) sides.push((mean - lsl) / (3 * sigma));
      if (sides.length) {
        result.cpk = Math.min.apply(null, sides);
        var below = lsl !== null ? phi((lsl - mean) / sigma) : 0;
        var above = usl !== null ? 1 - phi((usl - mean) / sigma) : 0;
        result.ppm = 1e6 * (below + above);
        result.yieldPct = 100 - result.ppm / 1e4;
      }
    }
    return result;
  }

  /* "PASS" or "FAIL" of the RSS band ("rss") or the worst-case band ("wc") against the limits; null when
     no limit is given. */
  function verdict(result, method) {
    if (result.lsl === null && result.usl === null) return null;
    var low = method === "wc" ? result.wcMin : result.rssMin;
    var high = method === "wc" ? result.wcMax : result.rssMax;
    if (result.lsl !== null && low < result.lsl) return "FAIL";
    if (result.usl !== null && high > result.usl) return "FAIL";
    return "PASS";
  }

  /* What each row does to the result, the largest share first: its share of the variance, its share of the
     worst-case band, and the RSS +/- the stack would have if this row had no tolerance at all. */
  function sensitivity(rows, result) {
    var level = result.sigmaLevel;
    var variances = rows.map(function (row) {
      return Math.pow(sigmaOf(row, level), 2);
    });
    var totalVariance = variances.reduce(function (sum, value) {
      return sum + value;
    }, 0);
    var totalWorst =
      rows.reduce(function (sum, row) {
        return sum + halfRange(row);
      }, 0) || 1;
    var table = rows.map(function (row, index) {
      return {
        index: index,
        label: row.label,
        swing: 2 * halfRange(row),
        contribution: result.contributions[index],
        wcShare: (100 * halfRange(row)) / totalWorst,
        rssWithout: level * Math.sqrt(Math.max(totalVariance - variances[index], 0)),
      };
    });
    table.sort(function (first, second) {
      return second.contribution - first.contribution || second.swing - first.swing || first.index - second.index;
    });
    return table;
  }

  /* A small random generator that gives the same numbers for the same seed (mulberry32). */
  function generator(seed) {
    var state = seed >>> 0;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var mixed = state;
      mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Many assemblies built by chance: every row drawn from its own spread, the gap added up, counted against
     the limits. options: {lsl, usl, sigmaLevel, samples (100000), seed (1), bins (40)}. */
  function monteCarlo(rows, options) {
    options = options || {};
    var lsl = isNumber(options.lsl) ? options.lsl : null;
    var usl = isNumber(options.usl) ? options.usl : null;
    var sigmaLevel = isNumber(options.sigmaLevel) ? options.sigmaLevel : 3;
    var samples = Math.max(1, Math.floor(options.samples || 100000));
    var binCount = Math.max(1, Math.floor(options.bins || 40));
    var wrong = problems(rows, lsl, usl);
    if (wrong.length) throw new Error(wrong[0]);

    var random = generator(isNumber(options.seed) ? options.seed : 1);
    var totals = new Float64Array(samples);
    rows.forEach(function (row) {
      var centre = row.nominal + meanShift(row);
      var half = halfRange(row);
      var dist = String(row.dist || "normal").toLowerCase();
      var sigma = half / sigmaLevel;
      for (var index = 0; index < samples; index += 1) {
        var value = centre;
        if (half > 0) {
          if (dist === "uniform") {
            value = centre - half + 2 * half * random();
          } else if (dist === "triangular") {
            var chance = random();
            value = chance < 0.5 ? centre - half + half * Math.sqrt(2 * chance) : centre + half - half * Math.sqrt(2 * (1 - chance));
          } else {
            var first = 1 - random(); /* (0, 1]: the logarithm below stays finite */
            value = centre + sigma * Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * random());
          }
        }
        totals[index] += row.direction * value;
      }
    });

    var sum = 0;
    var lowest = Infinity;
    var highest = -Infinity;
    var outside = 0;
    for (var index = 0; index < samples; index += 1) {
      var total = totals[index];
      sum += total;
      if (total < lowest) lowest = total;
      if (total > highest) highest = total;
      if ((lsl !== null && total < lsl) || (usl !== null && total > usl)) outside += 1;
    }
    var mean = sum / samples;
    var squares = 0;
    for (var second = 0; second < samples; second += 1) squares += Math.pow(totals[second] - mean, 2);
    var width = (highest - lowest) / binCount || 1;
    var bins = [];
    for (var bin = 0; bin < binCount; bin += 1) bins.push({ from: lowest + bin * width, to: lowest + (bin + 1) * width, count: 0 });
    for (var third = 0; third < samples; third += 1) {
      bins[Math.min(binCount - 1, Math.floor((totals[third] - lowest) / width))].count += 1;
    }
    return {
      samples: samples,
      mean: mean,
      std: Math.sqrt(squares / samples),
      min: lowest,
      max: highest,
      outside: outside,
      outPct: (100 * outside) / samples,
      bins: bins,
    };
  }

  function cell(value) {
    if (value === null || value === undefined) return "";
    var text = typeof value === "number" ? String(Number(value.toPrecision(12))) : String(value);
    if (/^[=+\-@\t\r]/.test(text) && typeof value !== "number") text = "'" + text; /* never a formula in a sheet */
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }

  /* The stack and its result as a CSV file a spreadsheet opens: the rows, then the result, then Monte Carlo
     when it was run. */
  function toCsv(rows, result, simulated) {
    var lines = [["Label", "Nominal", "Plus", "Minus", "Direction (1 adds, -1 subtracts)", "Spread", "Share of variance %"]];
    rows.forEach(function (row, index) {
      lines.push([row.label, row.nominal, row.plus, row.minus, row.direction > 0 ? 1 : -1, row.dist || "normal", result.contributions[index]]);
    });
    lines.push([]);
    lines.push(["Result", "Value"]);
    [
      ["Nominal", result.nominal],
      ["Mean (bands centred)", result.mean],
      ["Worst case min", result.wcMin],
      ["Worst case max", result.wcMax],
      ["RSS +/-", result.rss],
      ["RSS min", result.rssMin],
      ["RSS max", result.rssMax],
      ["Sigma of the gap", result.sigma],
      ["Sigma level of a normal band", result.sigmaLevel],
      ["Lower limit", result.lsl],
      ["Upper limit", result.usl],
      ["Cp", result.cp],
      ["Cpk", result.cpk],
      ["Outside the limits, ppm (normal approximation)", result.ppm],
      ["Worst case against the limits", verdict(result, "wc")],
      ["RSS against the limits", verdict(result, "rss")],
    ].forEach(function (line) {
      lines.push(line);
    });
    if (simulated) {
      lines.push([]);
      lines.push(["Monte Carlo", "Value"]);
      lines.push(["Assemblies", simulated.samples]);
      lines.push(["Mean", simulated.mean]);
      lines.push(["Standard deviation", simulated.std]);
      lines.push(["Smallest seen", simulated.min]);
      lines.push(["Largest seen", simulated.max]);
      lines.push(["Outside the limits %", simulated.outPct]);
    }
    return (
      lines
        .map(function (line) {
          return line.map(cell).join(",");
        })
        .join("\r\n") + "\r\n"
    );
  }

  return {
    DISTRIBUTIONS: DISTRIBUTIONS,
    toNumber: toNumber,
    halfRange: halfRange,
    meanShift: meanShift,
    phi: phi,
    problems: problems,
    analyze: analyze,
    verdict: verdict,
    sensitivity: sensitivity,
    monteCarlo: monteCarlo,
    toCsv: toCsv,
  };
});
