import json
import re
import sys

family = {"Chinese": "iPhone", "English": "iPad"}[sys.argv[1]]
devices = json.load(sys.stdin)["devices"]
# Xcode can append a device family to a runtime version, e.g. iOS-27-1-iPhone19.
versions = {}
for runtime in devices:
    match = re.search(r"\.iOS-(\d+(?:-\d+)*)", runtime)
    if match:
        version = tuple(map(int, match[1].split("-")))
        versions[runtime] = (version, match.end() == len(runtime))
for runtime in sorted(versions, key=versions.get, reverse=True):
    choices = [d for d in devices[runtime] if d["name"].startswith(family)]
    if choices:
        chosen = next((d for d in choices if "Pro" in d["name"]), choices[0])
        print(chosen["name"], runtime, file=sys.stderr)
        print(chosen["deviceTypeIdentifier"], runtime)
        break
else:
    sys.exit("No available " + family)
