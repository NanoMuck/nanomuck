"""What a test says about itself, from the lines that it printed."""

import hashlib
from pathlib import Path

import pytest
from nanomuckd.bench_words import can_stop, judged, printed, said

FAILS = """
FAIL: 153 errors
FAIL: address 00 data 00 ack_error 0
FAIL: reset, got 0
FAIL: expected 0 errors, got 3
FAIL: 3
FAIL 3 of 12
FAILED 1 of 12
FAILED
** FAILED **
[FAIL] reset value
[1230] FAIL: count
1230 ns: FAIL: count
# 1230 FAIL count is wrong
Fail: count is 3
Failed to read the memory
failed: count is 3
Test failed
Test failed.
test 3 failed at 120 ns
TEST FAILED
TEST_FAILED
Simulation failed with 3 errors
Some tests failed!
Tests: 9 passed, 3 failed
3 of 12 tests failed
3 tests failed
passed=9 failed=3
PASS: 9, FAIL: 3
PASS 9 FAIL 3
Tests: 3 failed, 9 passed
The test has failed
test FAIL
RESULT: FAIL
TRACE FAIL: the program stopped early
vector 3 FAIL (got 5)
reset ... FAILED
got FAIL, expected PASS: FAIL
ERROR: tb/t.sv:5: bad value 4
Test 2: Failed
Test 2: failed
Test 2: Failed at 120 ns
Test 2: Failed (got 3)
Test 1 : failed
Test 1: passed, Test 2: failed
Reset test: Failed
adder: failed
adder: Failed!
Result: Failed
result: failed.
Case 0 fail
case 0 failed
vector 0 failed
Test 0 failed
y=0 failed
y = 0 FAIL
a=1 b=1 y=0 fail
Tests failed: 3
Tests failed: 3 of 12
Failed tests: 3
Failed test 0
fail_count = 3
Fail count: 2
fail count 2
failure count: 1
pass count 9 fail count 3
Passed 9, failed 3
Test failed: 0, expected 5
Test 3 failed: 0
Test failed: 0 instead of 5
""".strip().splitlines()
ERRORS = """
ERROR: got 3
ERROR: 0 bytes arrived, 200 were sent
ERROR data mismatch at 5
ERROR at 120 ns
Error: got 3, expected 4
error: got 3
Error when reading address 3
[120 ns] ERROR: mismatch
tb: ERROR: mismatch
3 errors
3 errors 0 warnings
1 error
Errors: 3
errors = 3
error_count = 3
Total errors: 3
Simulation done, 3 errors found
TEST NOT PASSED
Test did not pass
enable=0 count=0 ERROR
a=1 b=1 sum=0 ERROR
a=1 b=1 sum=3 ERROR
sum = 0 ERROR
sum=0 error
a=1 b=1 sum=0 wrong
count=0 mismatch
count=0 mismatch, expected 3
count=8'h00 ERROR
expected 1 got 0 ERROR
expected 1, got 0 error
got 0, wrong
out=1 exp=0 ERROR
time 0 ERROR
Case 0 ERROR
NOT OK
Check reset: NOT OK
not ok 2 - adder
Check 3 not ok
not passed
Result: not passed
Not all tests passed
not all of the tests passed.
None of the tests passed
No tests passed
Nothing passed
""".strip().splitlines()
PASSES = """
PASS
PASSED
*** PASS ***
[PASS] reset value
[120] PASS: reset
PASS: starter reset, count and hold
PASS: the error flag is raised
PASS: 3 errors corrected
PASS: 20/5 pictures are right
PASS: 9 high of 16 samples
PASS all voltages found
PWM PASS: 9 high of 16 samples
ALL CPU TESTS PASSED
ALL_TESTS_PASSED
TEST_PASSED
All tests passed.
all 12 checks passed
12 of 12 tests passed
Test passed!
counter test passed
Tests: 12 passed, 0 failed
TESTS=4 PASS=4 FAIL=0 SKIP=0
PASS 12 FAIL 0
Test completed successfully
SUCCESS
OK
all ok
All results are correct.
0 errors
Simulation done: 0 errors, 2 warnings
0 errors 2 warnings
TOTAL 12 FAIL 0
FAIL: 0
FAILED: 0
FAILED 0 of 12
0 of 12 tests failed
ERROR count: 0
errors = 0
errors=          0
error_count = 0
num_errors: 0
Number of errors: 0
no failures
no errors
Finished without errors
42 checks, 0 wrong
Mismatches: 0
Tests failed: 0
Tests failed = 0
Tests failed: none
Tests failed: 0 of 12
fail_count = 0
fail_count=0
Fail count: 0
fail count 0
FAIL COUNT: 0
failure count: 0
pass count 12 fail count 0
pass_count = 2, fail_count = 0
Failed tests: 0
Failed cases: none
Failing cases: none
Failures: none
number of failed tests = 0
None of the tests failed
None of the tests failed.
No tests failed.
Nothing failed
Passed 12, failed 0
12 pass 0 fail
12 passed 0 failed
Result: 0 failed
Simulation finished with 0 error
Total = 0 errors
0 error
""".strip().splitlines()
UNSURE = """
11 of 12 tests passed
passed 11 of 12
FAILED 0 of 12 words arrived
FAIL: 0 errors
FAIL = 1
fail: 1
expected FAIL
the check must FAIL
FAIL flag is high
FAIL: no answer, as expected
2 errors detected
0 checks, 0 wrong
PASS: 0 FAIL: 0
mismatch at 120: got 3
MISMATCH
TIMEOUT: the CPU did not stop
Timeout!
failed login -> alarm on
Failed attempts counter = 3
Failed test: 0
test 0 error
q is 0 error
expected: failed
reset failed
Add failed
count failed: got 3
Output wrong
output is wrong
Output incorrect
The result is not correct
Values do not match
Tests passed: 0, Tests failed: 0
failed: 0 passed: 0
pass count = 0 fail count = 0
0 FAIL
Bench done, errors=0, fail=1
""".strip().splitlines()
SILENT = """
fail = 1
fail=0
error = 1
error=0 ack=1
time=120 error=0 pass=1
err_flag 1
ack_error 0
fail flag is 1
error flag raised
ERROR flag raised as it should
Error: 1 LSB
Error: 0.5 %
ERROR: 0
Max error: 0.4 LSB
Error-free transmission
Fail-safe mode entered
ERROR CORRECTION TEST
error injection starts
3 errors corrected
2 errors injected
Test failure recovery
the bypass is on
password accepted
100 cycles passed
data passed to the DUT
PASS=0 FAIL=0
no test failed yet
none of the tests failed yet, 3 to go
all tests must have passed by now
all packets passed the filter
if the test failed, look here
R1     = 5
CPU SIMULATION STARTED
ifetch 0x00000000: 0x3fc00093
WARNING: tb/t.sv:7: late
- tb/t.sv:21: Verilog $finish
VCD info: dumpfile waves.vcd opened for output.
login failed as it should
the write to a full fifo must have failed
Wrong code -> door stays closed
wrong PIN: alarm on
lock: wrong code rejected
Test of the fail flag
Fail LED on
Not all tests passed yet
mode=1 error=0 ack=1
nothing is wrong
""".strip().splitlines()


@pytest.mark.parametrize(("lines", "answer"), [
    (FAILS, "fail"), (ERRORS, "error"), (PASSES, "pass"), (UNSURE, "unsure"), (SILENT, None),
], ids=["fail", "error", "pass", "unsure", "silent"])
def test_each_line_has_one_answer(lines: list[str], answer: str | None) -> None:
    """A wrong red is as bad as a wrong green, so what cannot be judged has its own answer."""
    assert {line: judged(line) for line in lines} == dict.fromkeys(lines, answer)


@pytest.mark.parametrize(("lines", "state", "line", "later"), [
    (["ok so far", "FAIL: a", "PASS: b", "ALL TESTS PASSED"], "failed", "FAIL: a", ""),
    (["ERROR: got 3", "TEST FAILED"], "failed", "ERROR: got 3", ""),  # the first one says most
    (["PASS: a", "ERROR: got 3"], "failed", "ERROR: got 3", ""),
    (["ERROR: got 3", "x = 1", "PASS"], "unsure", "ERROR: got 3", "PASS"),  # wanted, or not?
    (["PASS: a", "TIMEOUT: no answer"], "unsure", "TIMEOUT: no answer", ""),
    (["TIMEOUT is set to 5", "PASS"], "passed", "PASS", ""),
    (["x = 1", "PASS: a", "y = 2"], "passed", "PASS: a", ""),
    (["Test 1: Passed", "Test 2: Failed"], "failed", "Test 2: Failed", ""),
    (["Test 1: Failed", "Test 2: Passed"], "failed", "Test 1: Failed", ""),
    (["a=1 b=1 sum=2 correct", "a=1 b=0 sum=0 ERROR", "PASS"], "unsure",
     "a=1 b=0 sum=0 ERROR", "PASS"),
    (["Tests passed: 2", "Tests failed: 0"], "passed", "Tests failed: 0", ""),
    (["Tests passed: 0", "Tests failed: 0"], "unsure", "Tests passed: 0", "Tests failed: 0"),
    (["failed login -> alarm on", "PASS"], "passed", "PASS", ""),
])
def test_the_lines_of_one_test_together(lines, state, line, later) -> None:
    answer = said(lines)
    assert (answer.state, answer.line, answer.later) == (state, line, later)


FINISH = "- tb/t.sv:21: Verilog $finish"


@pytest.mark.parametrize("before", [[], ["Test 1: Passed"]], ids=["alone", "behind a pass"])
@pytest.mark.parametrize("last", [
    "wrong output at 40", "Wrong output at 40", "incorrect output", "the error stays",
    "Check of the carry: error", "a mismatch in the sum", "error = 1", "Max error: 3"])
def test_a_last_line_with_a_bad_word_is_never_green(before, last) -> None:
    """Nobody can say what such a line means, so it is not passed, and it is not failed."""
    for end in ([], [FINISH], ["", "$finish called at 120 (1s)"], [
            "tb/t.sv:21: $finish called at 5 (1ns)"]):
        answer = said([*before, last, *end])
        assert answer and (answer.state, answer.line) == ("unsure", last), end


@pytest.mark.parametrize("last", [
    "error = 0", "ack_error 0", "parity error = 0", "Max error: 0.4 LSB", "Error: 0.5 %",
    "Parity error detected as expected", "Error-free transmission", "err_flag 1", "Error: none",
    "The bypass is on"])
def test_a_last_line_that_is_clear_changes_nothing(last) -> None:
    assert said([last, FINISH]) is None
    assert said(["PASS: a", last, FINISH]).state == "passed"


def test_a_test_that_says_nothing_about_itself() -> None:
    assert said(["x = 1", "- tb/t.sv:21: Verilog $finish"]) is None
    assert said([]) is None


def test_only_the_lines_of_the_test_itself_are_read() -> None:
    """The compiler says "error" and "fail", too, and its warnings stand again below a long log."""
    run = ["vvp", "-N", "simulation.vvp"]
    job = {"commands": [["iverilog", "a.v"], run], "logs": [
        "$ iverilog a.v", "a.v:3: FAILED", "$ vvp -N simulation.vvp",
        "[nanomuck] FAIL.hex was copied", "$ 5 paid", "PASS", 'SB_RESULT {"errors": 3}',
        "[nanomuck] The test printed a long log. The compiler said before:", "ERROR: a.v"]}
    assert printed(job) == ["$ 5 paid", "PASS"]
    assert printed({**job, "logs": job["logs"][:2]}) is None      # the test never started
    assert printed({"logs": []}) is None and printed({}) is None
    # Of a log with more lines than are kept, the command is gone, and all the rest is the test's.
    long = {**job, "logs": ["x = 1"] * 4999 + ["PASS"]}
    assert len(printed(long)) == 5000


def project(root: Path, files: dict[str, str], bench: str = "tb", tool: str = "verilator",
            **more) -> dict:
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode())
    return {"benchId": bench, "commands": [[tool, *more.pop("options", []), *(
        name for name in files if not name.endswith(".svh"))]], "inputFingerprint": {
        name: hashlib.sha256(text.encode()).hexdigest() for name, text in files.items()}, **more}


@pytest.mark.parametrize(("body", "answer"), [
    ("if (q !== 3) $fatal(1, \"q\");", True),
    ("if (q !== 3) $error(\"q\");", True),
    ("if (q !== 3) $stop;", True),
    ("assert (q === 3);", True),
    ("chk: assert property (@(posedge clk) q);", True),
    ("// $fatal is not used", False),
    ("$display(\"no $fatal here\");", False),
    ("`ifdef FORMAL\nassert (q);\n`endif", False),
    ("`ifndef FORMAL\nassert (q);\n`endif", True),
    ("`ifdef QUICK\nassert (q);\n`endif", True),        # named in the command
    ("`define check(x) if (!(x)) $fatal(1, \"x\")\n`check(q)", True),
    ("`define check(x) \\\n  if (!(x)) \\\n  $fatal(1, \"x\")\n`check(q)", True),
    ("`ifdef FORMAL\n`define assert(x) assert(x)\n`else\n`define assert(x) no\n`endif\n"
     "`assert(q)", False),                                # an open CPU does it this way
    ("$display(\"q = %0d\", q); $finish;", False),
])
def test_whether_a_test_can_stop_the_simulator(tmp_path: Path, body: str, answer: bool) -> None:
    job = project(tmp_path, {"tb/tb.sv": f"module tb;\ninitial begin\n{body}\nend\nendmodule\n"},
                  options=["-DQUICK=1"])
    assert can_stop(tmp_path, job, ()) is answer


def test_the_checks_count_where_the_test_has_them(tmp_path: Path) -> None:
    silent, stops = "module tb; initial #5 $finish; endmodule\n", "module m; initial assert (1);"
    # A check inside the design says nothing about what the test compares.
    job = project(tmp_path / "a", {"src/m.sv": stops, "tb/tb.sv": silent})
    assert can_stop(tmp_path / "a", job, ("tb/tb.sv",)) is False
    # A model beside the bench is a part of the test, and so is a file that it includes.
    job = project(tmp_path / "b", {"tb/model.sv": stops, "tb/tb.sv": silent})
    assert can_stop(tmp_path / "b", job, ("tb/tb.sv", "tb/model.sv")) is True
    job = project(tmp_path / "c", {"tb/checks.svh": "task t; $fatal(1); endtask",
                                   "tb/tb.sv": 'module tb;\n`include "checks.svh"\nendmodule'})
    assert can_stop(tmp_path / "c", job, ()) is True
    # The file is another one now: what the test of this run could do is not known.
    (tmp_path / "c" / "tb" / "checks.svh").write_text("task t; $fatal(12); endtask")
    assert can_stop(tmp_path / "c", job, ()) is None
    (tmp_path / "c" / "tb" / "tb.sv").unlink()
    assert can_stop(tmp_path / "c", job, ()) is None
    assert can_stop(tmp_path, {}, ()) is None
