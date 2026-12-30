import json
import sys

family = {"Chinese": "iPhone", "English": "iPad"}[sys.argv[1]]
devices = json.load(sys.stdin)["devices"]
runtimes = sorted(
    (r for r in devices if ".iOS-" in r),
    key=lambda r: tuple(map(int, r.split("iOS-")[1].split("-"))),
    reverse=True,
)
for runtime in runtimes:
    choices = [d for d in devices[runtime] if d["name"].startswith(family)]
    if choices:
        chosen = next((d for d in choices if "Pro" in d["name"]), choices[0])
        print(chosen["name"], runtime, file=sys.stderr)
        print(chosen["deviceTypeIdentifier"], runtime)
        break
else:
    sys.exit("No available " + family)
