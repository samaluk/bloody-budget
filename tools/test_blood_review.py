import copy
import unittest
from unittest.mock import patch

from blood_review import UPSTREAM, check, pins, transitions, validate


class Review(unittest.TestCase):
    def setUp(self):
        lock = "".join(f'LockedDep {{ name: "{name}" url: "{UPSTREAM}.git" '
                       f'commit: "{"b" * 40}" path: "pkg/{name}" }}' for name in ("sql", "bsqlite"))
        with patch("blood_review.read", side_effect=[
            '[tools]\n"github:anomalyco/blood" = "v0.0.26"', "0.0.26", lock,
        ]):
            before = pins("base")
        after = copy.deepcopy(before)
        after["compiler"] = "v0.0.28"
        for name in ("sql", "bsqlite"):
            after[name]["commit"] = "a" * 40
        self.changes = transitions(before, after)
        self.review = {
            "pins": copy.deepcopy(self.changes),
            "releases": {v: {"source": f"{UPSTREAM}/releases/tag/{v}",
                             "impact": "Recheck SQLite ownership across database reopen"}
                         for v in ("v0.0.27", "v0.0.28")},
            "decisions": {name: {
                "action": "adopt",
                "source": f'{UPSTREAM}/tree/{pin["commit"]}/{pin["path"]}' if name != "compiler" else "",
                "features": f"Evaluate snapshot support for {name} fixtures",
                "workarounds": "Replace explicit file copies on fixture setup",
                "reason": "Keep disk writes off the fixture path",
                "proof": "Verified cache reopen in the recovery suite",
            } for name, (_, pin) in self.changes.items()},
        }

    def test_unchanged(self):
        check("HEAD", "HEAD")

    def test_complete(self):
        validate(self.changes, {}, self.review)

    def test_lock_only(self):
        del self.changes["compiler"]
        del self.review["pins"]["compiler"]
        del self.review["decisions"]["compiler"]
        self.review["releases"] = {}
        validate(self.changes, {}, self.review)
        with self.assertRaises(KeyError):
            validate(self.changes, {}, {})

    def test_stale(self):
        with self.assertRaisesRegex(ValueError, "Stale"):
            validate(self.changes, self.review, self.review)
        self.review["pins"]["bsqlite"][1]["commit"] = "b" * 40
        with self.assertRaisesRegex(ValueError, "pins"):
            validate(self.changes, {}, self.review)

    def test_partial(self):
        for section, key in (("releases", "v0.0.27"), ("decisions", "bsqlite"), ("pins", "sql")):
            review = copy.deepcopy(self.review)
            del review[section][key]
            with self.assertRaises(ValueError):
                validate(self.changes, {}, review)

    def test_evidence(self):
        for key, value in (("proof", "TODO fill in evidence after testing"),
                           ("source", f"{UPSTREAM}/tree/main"), ("action", "defer")):
            review = copy.deepcopy(self.review)
            review["decisions"]["sql"][key] = value
            with self.assertRaises(ValueError):
                validate(self.changes, {}, review)


if __name__ == "__main__":
    unittest.main()
