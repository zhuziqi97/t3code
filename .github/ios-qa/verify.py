"""Validate the archived simulator app before installing it on the QA devices."""
import json
import pathlib
import plistlib
import struct
import sys
import zipfile

root = pathlib.Path(sys.argv[1])
version = json.loads((pathlib.Path(__file__).resolve().parents[2] / "apps/mobile/convene-version.json").read_text())
with zipfile.ZipFile(root / (sys.argv[2] if len(sys.argv) > 2 else "C3Code.app.zip")) as archive:
    assert archive.testzip() is None
    files = [p for p in archive.namelist() if not p.startswith("__MACOSX/")]
    assert len(files) == len(set(files))
    assert all(p.startswith("C3Code.app/") and ".." not in p.split("/") for p in files)
    assert {p.split(".app/")[0] for p in files} == {"C3Code"}
    extensions = {p.split(".appex/")[0] + ".appex/" for p in files if ".appex/" in p}
    extension, = extensions
    assert extension.startswith("C3Code.app/PlugIns/")
    for prefix, suffix in [("C3Code.app/", ""), (extension, ".sharing")]:
        info = plistlib.loads(archive.read(prefix + "Info.plist"))
        assert info["CFBundleIdentifier"] == "tech.ziqi.c3code.mobile" + suffix
        assert info["CFBundleShortVersionString"] == version["version"] and info["CFBundleVersion"] == str(version["build"])
        assert {1, 2} <= set(info["UIDeviceFamily"])
        if suffix:
            ext = info["NSExtension"]
            assert ext["NSExtensionPointIdentifier"] == "com.apple.share-services"
            assert ext["NSExtensionAttributes"]["NSExtensionActivationRule"]["NSExtensionActivationSupportsText"]
        with archive.open(prefix + info["CFBundleExecutable"]) as binary:
            magic, cpu, _, kind, count, size, _, _ = struct.unpack("<8I", binary.read(32))
            assert (magic, cpu, kind) == (0xFEEDFACF, 0x100000C, 2)
            commands = binary.read(size)
            pos = 0
            for _ in range(count):
                cmd, length = struct.unpack_from("<II", commands, pos)
                if cmd == 0x32:
                    assert struct.unpack_from("<I", commands, pos + 8)[0] == 7
                    break
                pos += length
            else:
                raise ValueError("No simulator Mach-O build target")
        print(info["CFBundleIdentifier"], version["version"], version["build"], "arm64 iOS Simulator")
    bundle = archive.getinfo("C3Code.app/main.jsbundle")
    assert bundle.file_size > 0
    print("main.jsbundle bytes", bundle.file_size)
