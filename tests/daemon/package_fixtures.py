"""Very small files in the two formats that only a build makes: PyInstaller's one-file program and
the NSIS installer. They hold the structure and nothing that runs, so the tests need neither tool.

``test_personal_data.py`` compares the program format with PyInstaller's own writer where
PyInstaller is installed.
"""

from __future__ import annotations

import lzma
import marshal
import struct
import zlib
from collections.abc import Mapping


def python_modules(modules: Mapping[str, bytes]) -> bytes:
    """PyInstaller's PYZ: each module compressed, then the list of them; the head says where."""
    body, toc = b"", []
    for name, content in modules.items():
        packed = zlib.compress(content)
        toc.append((name, (0, 17 + len(body), len(packed))))
        body += packed
    head = b"PYZ\0" + b"\0\0\0\0" + struct.pack("!i", 17 + len(body)) + b"\0" * 5
    return head + body + marshal.dumps(toc)


def one_file_program(
    files: Mapping[str, bytes], modules: Mapping[str, bytes] | None = None
) -> bytes:
    """A few bytes in the bootloader's place, then the packed files as PyInstaller lays them out."""
    contents = [(name, b"x", data) for name, data in files.items()]
    if modules is not None:
        contents.append(("PYZ.pyz", b"z", python_modules(modules)))
    body, toc = b"", b""
    for name, kind, data in contents:
        packed = data if kind == b"z" else zlib.compress(data)
        encoded = name.encode("utf-8") + b"\0"
        encoded += b"\0" * (-(18 + len(encoded)) % 16)
        toc += struct.pack("!IIIIBc", 18 + len(encoded), len(body), len(packed), len(data),
                           int(kind != b"z"), kind) + encoded
        body += packed
    record = struct.pack("!8sIIII64s", b"MEI\x0c\x0b\x0a\x0b\x0e", len(body) + len(toc) + 88,
                         len(body), len(toc), 313, b"python313.dll")
    return b"MZ bootloader" + body + toc + record


def nsis_installer(parts: list[bytes]) -> bytes:
    """An installer as Tauri builds it: each part after its length, all in one LZMA stream."""
    content = b"".join(struct.pack("<I", len(part)) + part for part in parts)
    settings = {"id": lzma.FILTER_LZMA1, "dict_size": 1 << 16, "lc": 3, "lp": 0, "pb": 2}
    packed = bytes([3 + 9 * (0 + 5 * 2)]) + struct.pack("<I", 1 << 16) + lzma.compress(
        content, lzma.FORMAT_RAW, filters=[settings])
    head = struct.pack("<I4s12sII", 0, b"\xef\xbe\xad\xde", b"NullsoftInst", len(parts[0]),
                       28 + len(packed))
    return b"MZ installer".ljust(512, b"\0") + head + packed


def installer_with_service(files: Mapping[str, bytes] | None = None,
                           modules: Mapping[str, bytes] | None = None) -> bytes:
    """What a release hands out: an installer that holds the service program."""
    program = one_file_program(files or {"nanomuckd/resources/note.txt": b"nothing private"},
                               modules if modules is not None else {"nanomuckd": b"code"})
    return nsis_installer([b"installer script", b"MZ desktop shell", b"licence text", program])
