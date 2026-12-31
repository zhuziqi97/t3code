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
choices = [(runtime, d) for runtime in versions for d in devices[runtime]
           if d["name"].startswith(family) and d.get("isAvailable", True)]
if not choices:
    sys.exit("No available " + family)


def preference(choice):
    runtime, device = choice
    name = device["name"]
    large = "Pro Max" in name if family == "iPhone" else "Pro 13" in name
    return large, versions[runtime], "Pro" in name


runtime, chosen = max(choices, key=preference)
print(chosen["name"], runtime, file=sys.stderr)
print(chosen["deviceTypeIdentifier"], runtime)
