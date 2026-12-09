"""The quick stack in the browser (docs/calc) gives the same numbers as tolstack/stack.py.

docs/calc/stack.js is run in Node with the same stacks as the Python tool; skipped where Node is missing.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from tolstack.stack import Contributor, analyze, sensitivity

CALC = Path(__file__).resolve().parents[1] / "docs" / "calc"
NODE = shutil.which("node")

DRIVER = """
const calc = require(process.argv[1]);
let text = "";
process.stdin.on("data", (piece) => { text += piece; });
process.stdin.on("end", () => {
  const asked = JSON.parse(text);
  const answer = asked.map((one) => {
    if (one.ask === "problems") return calc.problems(one.rows, one.lsl, one.usl);
    if (one.ask === "numbers") return one.texts.map(calc.toNumber);
    if (one.ask === "throws") {
      try { calc.analyze(one.rows, one.options); return null; } catch (error) { return error.message; }
    }
    const result = calc.analyze(one.rows, one.options);
    const out = {
      result,
      wc: calc.verdict(result, "wc"),
      rss: calc.verdict(result, "rss"),
      sensitivity: calc.sensitivity(one.rows, result),
    };
    if (one.ask === "simulate") out.simulated = calc.monteCarlo(one.rows, one.options);
    if (one.ask === "csv") out.csv = calc.toCsv(one.rows, result, calc.monteCarlo(one.rows, one.options));
    return out;
  });
  process.stdout.write(JSON.stringify(answer));
});
"""

# label, nominal, plus, minus, direction, spread
EXAMPLE = [
    ("Housing depth", 25, 0.1, 0.1, 1, "normal"),
    ("Cover rib", 4.5, 0.08, 0.08, -1, "normal"),
    ("Gasket, pressed", 2, 0.15, 0.15, -1, "uniform"),
    ("Connector height", 11.5, 0.15, 0.1, -1, "normal"),
    ("Board thickness", 1.6, 0.16, 0.16, -1, "normal"),
    ("Standoff", 5, 0.05, 0.05, -1, "normal"),
]
STACKS = {
    "example": (EXAMPLE, 0.0, 0.8),
    "not symmetric": ([("A", 2, 0.1, 0.05, 1, "normal"), ("B", 1.2, 0, 0.08, -1, "normal")], 0.6, 1.0),
    "every spread": ([("A", 10, 0.2, 0.2, 1, "uniform"), ("B", 4, 0.1, 0.3, -1, "triangular"),
                      ("C", 3, 0.05, 0.05, -1, "normal")], 2.5, 3.4),
    "lower limit only": ([("A", 8, 0.1, 0.1, 1, "normal"), ("B", 7.5, 0.1, 0.1, -1, "normal")], 0.3, None),
    "upper limit only": ([("A", 8, 0.1, 0.1, 1, "normal"), ("B", 7.5, 0.1, 0.1, -1, "normal")], None, 0.6),
    "no limit": ([("A", 8, 0.1, 0.1, 1, "normal"), ("B", 7.5, 0.2, 0.1, -1, "triangular")], None, None),
    "a row without tolerance": ([("A", 8, 0, 0, 1, "normal"), ("B", 7.5, 0.1, 0.1, -1, "normal")], 0.3, 0.7),
    "no tolerance at all": ([("A", 8, 0, 0, 1, "normal"), ("B", 7.5, 0, 0, -1, "uniform")], 0.3, 0.7),
    "far outside": ([("A", 8, 0.1, 0.1, 1, "normal"), ("B", 7.5, 0.1, 0.1, -1, "normal")], 2.0, 3.0),
    "one row": ([("A", 5, 0.02, 0.02, 1, "normal")], 4.97, 5.03),
}

pytestmark = pytest.mark.skipif(NODE is None, reason="Node is not installed")


def js_rows(rows):
    return [{"label": label, "nominal": nominal, "plus": plus, "minus": minus, "direction": direction, "dist": dist}
            for label, nominal, plus, minus, direction, dist in rows]


def py_rows(rows):
    return [Contributor(label, "", "", nominal, plus, minus, direction, dist=dist)
            for label, nominal, plus, minus, direction, dist in rows]


def ask(questions):
    done = subprocess.run([NODE, "-e", DRIVER, str(CALC / "stack.js")], input=json.dumps(questions),
                          capture_output=True, text=True, encoding="utf-8", timeout=120, check=False)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def same(found, expected):
    if expected is None:
        assert found is None
    else:
        assert found == pytest.approx(expected, rel=1e-9, abs=1e-9)


@pytest.fixture(scope="module")
def answers():
    names = list(STACKS)
    asked = [{"ask": "analyze", "rows": js_rows(STACKS[name][0]), "options": {"lsl": STACKS[name][1], "usl": STACKS[name][2]}}
             for name in names]
    return dict(zip(names, ask(asked), strict=True))


@pytest.mark.parametrize("name", list(STACKS))
def test_the_page_and_the_tool_give_the_same_result(answers, name):
    rows, lsl, usl = STACKS[name]
    expected = analyze(py_rows(rows), lsl=lsl, usl=usl, mc_samples=0)
    found = answers[name]["result"]
    for ours, theirs in [("nominal", "nominal"), ("mean", "mean"), ("wc_min", "wcMin"), ("wc_max", "wcMax"), ("rss", "rss"),
                         ("rss_min", "rssMin"), ("rss_max", "rssMax"), ("sigma", "sigma"), ("cp", "cp"), ("cpk", "cpk"),
                         ("lsl", "lsl"), ("usl", "usl")]:
        same(found[theirs], getattr(expected, ours))
    same(found["yieldPct"], expected.yield_pct)
    if expected.ppm is None:
        assert found["ppm"] is None
    else:  # the share outside the limits, to a billionth of a part per million and to nine digits
        assert found["ppm"] == pytest.approx(expected.ppm, rel=1e-9, abs=1e-9)
    assert found["contributions"] == pytest.approx(expected.contributions, rel=1e-9, abs=1e-9)


@pytest.mark.parametrize("name", list(STACKS))
def test_the_verdicts_and_the_drivers_match(answers, name):
    rows, lsl, usl = STACKS[name]
    contributors = py_rows(rows)
    expected = analyze(contributors, lsl=lsl, usl=usl, mc_samples=0)
    found = answers[name]
    limited = lsl is not None or usl is not None
    assert found["wc"] == (expected.verdict("wc") if limited else None)
    assert found["rss"] == (expected.verdict("rss") if limited else None)
    table = sensitivity(contributors, expected)
    assert [row["index"] for row in found["sensitivity"]] == [row["index"] for row in table]
    for ours, theirs in zip(table, found["sensitivity"], strict=True):
        assert theirs["label"] == ours["label"]
        same(theirs["swing"], ours["swing"])
        same(theirs["contribution"], ours["contribution"])
        same(theirs["wcShare"], ours["wc_share"])
        same(theirs["rssWithout"], ours["rss_without"])


@pytest.mark.parametrize("name", ["example", "every spread", "not symmetric"])
def test_monte_carlo_lands_where_the_tool_lands(name):
    rows, lsl, usl = STACKS[name]
    options = {"lsl": lsl, "usl": usl, "samples": 100000, "seed": 1}
    first, again, other = ask([{"ask": "simulate", "rows": js_rows(rows), "options": options},
                               {"ask": "simulate", "rows": js_rows(rows), "options": options},
                               {"ask": "simulate", "rows": js_rows(rows), "options": {**options, "seed": 2}}])
    simulated = first["simulated"]
    expected = analyze(py_rows(rows), lsl=lsl, usl=usl, mc_samples=100_000)
    assert simulated["samples"] == 100000
    assert simulated["mean"] == pytest.approx(first["result"]["mean"], abs=4 * first["result"]["sigma"] / 100000 ** 0.5)
    assert simulated["std"] == pytest.approx(first["result"]["sigma"], rel=0.01)
    assert simulated["mean"] == pytest.approx(expected.mc_mean, abs=6 * expected.sigma / 100000 ** 0.5)
    assert simulated["std"] == pytest.approx(expected.mc_std, rel=0.015)
    assert simulated["outPct"] == pytest.approx(expected.mc_out_pct, abs=0.25)
    assert simulated["outPct"] == pytest.approx(100 * simulated["outside"] / 100000)
    assert sum(one["count"] for one in simulated["bins"]) == 100000
    assert len(simulated["bins"]) == 40
    assert again["simulated"] == simulated            # the same seed, the same assemblies
    assert other["simulated"]["mean"] != simulated["mean"]


def test_flat_and_peaked_rows_stay_inside_their_band():
    rows = [("A", 10, 0.2, 0.1, 1, "uniform"), ("B", 4, 0.1, 0.3, -1, "triangular")]
    answer = ask([{"ask": "simulate", "rows": js_rows(rows), "options": {"samples": 50000}}])[0]
    assert answer["result"]["wcMin"] <= answer["simulated"]["min"]
    assert answer["simulated"]["max"] <= answer["result"]["wcMax"]
    assert answer["simulated"]["outside"] == 0        # no limit, nothing outside


def test_what_is_wrong_is_said_in_words():
    good = js_rows([("A", 8, 0.1, 0.1, 1, "normal")])
    answer = ask([
        {"ask": "problems", "rows": [], "lsl": None, "usl": None},
        {"ask": "problems", "rows": good, "lsl": 1, "usl": 0.5},
        {"ask": "problems", "rows": js_rows([("A", None, 0.1, 0.1, 1, "normal")]), "lsl": None, "usl": None},
        {"ask": "problems", "rows": js_rows([("A", 8, 0.1, -0.3, 1, "normal")]), "lsl": None, "usl": None},
        {"ask": "problems", "rows": js_rows([("A", 8, 0.1, 0.1, 0, "normal")]), "lsl": None, "usl": None},
        {"ask": "problems", "rows": js_rows([("A", 8, 0.1, 0.1, 1, "lognormal")]), "lsl": None, "usl": None},
        {"ask": "problems", "rows": good, "lsl": 7.8, "usl": 8.2},
        {"ask": "throws", "rows": [], "options": {}},
        {"ask": "throws", "rows": good, "options": {"lsl": 1, "usl": 0.5}},
    ])
    assert answer[0] == ["There is no row yet."]
    assert "above the upper limit" in answer[1][0]
    assert answer[2] == ["A: the nominal is not a number."]
    assert "band is negative" in answer[3][0]
    assert "direction" in answer[4][0]
    assert "unknown spread" in answer[5][0]
    assert answer[6] == []
    assert answer[7] == "There is no row yet."
    assert "above the upper limit" in answer[8]
    with pytest.raises(ValueError):                   # the tool refuses the same stacks
        analyze([], mc_samples=0)
    with pytest.raises(ValueError):
        analyze(py_rows([("A", 8, 0.1, 0.1, 1, "normal")]), lsl=1, usl=0.5, mc_samples=0)


def test_numbers_are_read_the_way_people_type_them():
    texts = ["12.5", " 0,05 ", "-3", "+.5", "1e-3", "5.", "", "abc", "1,2,3", "0x10", "Infinity", "1 2"]
    assert ask([{"ask": "numbers", "texts": texts}])[0] == [12.5, 0.05, -3, 0.5, 0.001, 5, None, None, None, None, None, None]


def test_the_csv_file_opens_as_a_sheet_and_never_as_a_formula():
    rows = js_rows(EXAMPLE)
    rows[0]["label"] = '=HYPERLINK("http://x","click")'
    rows[1]["label"] = "+cmd"
    answer = ask([{"ask": "csv", "rows": rows, "options": {"lsl": 0, "usl": 0.8, "samples": 2000}}])[0]
    lines = answer["csv"].split("\r\n")
    assert lines[0] == "Label,Nominal,Plus,Minus,\"Direction (1 adds, -1 subtracts)\",Spread,Share of variance %"
    assert lines[1].startswith('"\'=HYPERLINK(""http://x"",""click"")",25,0.1,0.1,1,normal,')
    assert lines[2].startswith("'+cmd,4.5,0.08,0.08,-1,normal,")
    assert lines[3].startswith('"Gasket, pressed",2,0.15,0.15,-1,uniform,')
    cpk = next(line for line in lines if line.startswith("Cpk,"))
    assert float(cpk.split(",")[1]) == pytest.approx(answer["result"]["cpk"], rel=1e-11)
    assert "Worst case against the limits,FAIL" in answer["csv"]
    assert "RSS against the limits,PASS" in answer["csv"]
    assert "Monte Carlo,Value" in answer["csv"]
    assert "Assemblies,2000" in answer["csv"]
    assert answer["csv"].endswith("\r\n")


def test_the_page_is_wired_to_the_math_and_to_the_pass():
    page = (CALC / "index.html").read_text(encoding="utf-8")
    assert '<script src="stack.js"></script>' in page
    assert '<script src="https://juw12.github.io/pro/pro.js" defer></script>' in page
    assert 'href="https://juw12.github.io/pro/?from=tolstack"' in page
    assert 'href="https://juw12.github.io/p/stackup-course/"' in page   # who wants the method finds the course
    assert '<link rel="canonical" href="https://juw12.github.io/tolstack/calc/">' in page
    assert 'addEventListener("juw12pro"' in page
    for button in ("simulate", "download"):           # the two buttons of the pass, and nothing else, ask for it
        assert f'byId("{button}").addEventListener("click", proAction(' in page
    assert page.count("proAction(") == 3
    assert "user-content" not in page                 # no link to a place the guide does not have
    for label, nominal, plus, minus, direction, dist in EXAMPLE:   # the example on the page is the one checked above
        assert (f'{{ label: "{label}", nominal: "{nominal}", plus: "{plus}", minus: "{minus}", '
                f'direction: {direction}, dist: "{dist}" }}') in page
    assert 'lsl: "0",\n    usl: "0.8"' in page
    guide = (CALC.parent / "index.html").read_text(encoding="utf-8")
    readme = (CALC.parents[1] / "README.md").read_text(encoding="utf-8")
    assert 'href="calc/"' in guide
    assert "https://juw12.github.io/tolstack/calc/" in readme
