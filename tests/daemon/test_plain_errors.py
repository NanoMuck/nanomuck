from __future__ import annotations

import json

import pytest
from nanomuckd.projects.plain_errors import json_fault, plain


@pytest.mark.parametrize(("raw", "sentence"), [
    (r"[WinError 3] The system cannot find the path specified: 'D:\\work\\Blinky\\src\\top.sv'",
     "This file or folder is not there any more: src/top.sv."),
    (r"[WinError 5] Access is denied: 'D:\\work\\Blinky\\README.md.puo1sizw' -> "
     r"'D:\\work\\Blinky\\README.md'",
     "This file or folder is write-protected or used by another program: Blinky/README.md."),
    ("[Errno 13] Permission denied: 'D:/work/Blinky/README.md'",
     "This file or folder is write-protected or used by another program: Blinky/README.md."),
    ("[Errno 28] No space left on device", "The disk is full."),
    ("Saving failed: [WinError 112] There is not enough space on the disk",
     "Saving failed: The disk is full."),
    ("[WinError 206] The filename or extension is too long: 'D:\\\\work\\\\" + "a" * 300 + "'",
     "The name is too long or has a letter that Windows does not allow: work/" + "a" * 55 + "…."),
])
def test_a_message_of_windows_becomes_a_sentence(raw, sentence):
    assert plain(raw) == sentence


@pytest.mark.parametrize("text", [
    "The PDK is missing.", "[WinError 1225] The remote computer refused the network connection",
    "ngspice: Error: no such vector v(x)", "",
])
def test_every_other_text_stays(text):
    assert plain(text) == text


@pytest.mark.parametrize(("content", "said"), [
    ('{\n  "a": 1\n\n  "b": 2\n}', "line 2: a comma is missing"),
    ('{\n  "a": 1,\n}', "line 2: there is one comma too many"),
    ('{\n  "a":\n}', "line 3: a value is missing"),
    ('{}\n{}', "line 2: there is text after the last bracket"),
    ('{"a": "b}', "line 1: a text has no closing quotation mark"),
])
def test_a_mistake_in_the_project_file_is_said_with_its_line(content, said):
    with pytest.raises(json.JSONDecodeError) as raised:
        json.loads(content)
    assert json_fault(raised.value) == said
