import json
import re
import subprocess
import sys
import tomllib

REVIEW = "blood-review.json"
UPSTREAM = "https://github.com/anomalyco/blood"


def read(tree, path):
    return subprocess.check_output(["git", "show", f"{tree}:{path}"], text=True)


def pins(tree):
    compiler = tomllib.loads(read(tree, "mise.toml"))["tools"]["github:anomalyco/blood"]
    skill = read(tree, ".agents/skills/blood/.version").strip()
    if compiler != f"v{skill}" or not re.fullmatch(r"v\d+\.\d+\.\d+", compiler):
        raise ValueError("Run mise install && tools/blood-skill sync")
    result = {"compiler": compiler}
    lock = read(tree, "package.lock")
    blocks = re.findall(r"\bLockedDep\s*\{([^{}]*)\}", lock)
    if len(blocks) != lock.count("LockedDep"):
        raise ValueError("Unrecognized package.lock format")
    for block in blocks:
        fields = dict(re.findall(r'(\w+)\s*:\s*"([^"]*)"', block))
        name = fields.pop("name")
        if name in result or not re.fullmatch("[0-9a-f]{40}", fields["commit"]):
            raise ValueError(f"Invalid lock entry for {name}")
        result[name] = fields
    return result


def releases(old, new):
    if old == new:
        return []
    prefix, start = old.rsplit(".", 1)
    target, end = new.rsplit(".", 1)
    if prefix != target:
        raise ValueError("Review the Blood release sequence before changing series")
    step = 1 if int(end) > int(start) else -1
    return [f"{prefix}.{i}" for i in range(int(start) + step, int(end) + step, step)]


def transitions(before, after):
    return {name: [before.get(name), after.get(name)]
            for name in sorted(before.keys() | after.keys()) if before.get(name) != after.get(name)}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def prose(value):
    return (isinstance(value, str) and len(set(re.findall(r"[a-z]+", value.lower()))) >= 5
            and not re.search(r"(?i)\b(todo|tbd|fixme|placeholder|unknown|later|lorem|n/a)\b|\.\.\.", value))


def validate(changes, previous, review):
    require(review["pins"] == changes, "Missing or stale pins")
    versions = set(releases(*changes["compiler"])) if "compiler" in changes else set()
    for name, (before, after) in changes.items():
        if name != "compiler" and before and after and after["url"] == f"{UPSTREAM}.git":
            refs = [pin.get("ref", "").removeprefix("refs/tags/") for pin in (before, after)]
            if all(re.fullmatch(r"v\d+\.\d+\.\d+", ref) for ref in refs):
                versions.update(releases(*refs))
    require(set(review["releases"]) == versions, "Cover each intervening Blood release")
    for version, note in review["releases"].items():
        require(note["source"] == f"{UPSTREAM}/releases/tag/{version}" and prose(note["impact"]),
                f"Missing release evidence for {version}")
    require(set(review["decisions"]) == set(changes), "Review every changed dependency")
    for name, decision in review["decisions"].items():
        old = previous.get("decisions", {}).get(name, {})
        require(decision["action"] in ("adopt", "defer", "skip"), f"Invalid action for {name}")
        for field in ("features", "workarounds", "reason", "proof"):
            require(prose(decision[field]), f"Explain {field} for {name}")
        require(len({decision[k] for k in ("features", "workarounds", "reason", "proof")}) == 4,
                f"Repeated text for {name}")
        require(decision["features"] != old.get("features"), f"Stale feature review for {name}")
        if name != "compiler":
            before, after = changes[name]
            pin = after or before
            repo = pin["url"].removesuffix(".git")
            require(decision["source"] == f'{repo}/tree/{pin["commit"]}/{pin["path"]}',
                    f"Link the exact package source for {name}")
        if decision["action"] == "defer":
            require(re.fullmatch(r"https://github\.com/samaluk/bloody-budget/issues/[1-9]\d*",
                                 decision.get("follow_up", "")), f"Link a local issue for {name}")


def check(base, head):
    changes = transitions(pins(base), pins(head))
    if not changes:
        require(not subprocess.check_output(["git", "diff", "--name-only", base, head, "--", REVIEW]),
                "Change the review with its pins")
        return
    print(json.dumps({"pins": changes}, indent=2))
    previous = json.loads(read(base, REVIEW)) if subprocess.check_output(
        ["git", "ls-tree", base, "--", REVIEW]) else {}
    validate(changes, previous, json.loads(read(head, REVIEW)))


if __name__ == "__main__":
    try:
        check(*sys.argv[1:])
    except (ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        sys.exit(f"Update {REVIEW} for this Blood change (see AGENTS.md): {error}")
