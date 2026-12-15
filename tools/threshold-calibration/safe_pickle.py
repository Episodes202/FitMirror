"""Inspect and load an untrusted pickle with an allow-listed unpickler.

`globals_of(path)` lists every GLOBAL/STACK_GLOBAL reference without executing
anything; `load(path)` only resolves classes in ALLOWED.
"""

import pickle
import pickletools
import sys

ALLOWED = {
    ("numpy.core.multiarray", "_reconstruct"),
    ("numpy._core.multiarray", "_reconstruct"),
    ("numpy", "ndarray"),
    ("numpy", "dtype"),
    ("numpy.core.multiarray", "scalar"),
    ("numpy._core.multiarray", "scalar"),
    ("builtins", "slice"),
    ("collections", "OrderedDict"),
}


def globals_of(path):
    found, strings = set(), []
    with open(path, "rb") as f:
        for op, arg, _ in pickletools.genops(f):
            if op.name in (
                "SHORT_BINUNICODE",
                "BINUNICODE",
                "UNICODE",
                "BINSTRING",
                "SHORT_BINSTRING",
            ):
                strings.append(arg)
            elif op.name == "GLOBAL":
                found.add(tuple(arg.split(" ", 1)))
            elif op.name == "STACK_GLOBAL":
                found.add((strings[-2], strings[-1]))
    return found


class Restricted(pickle.Unpickler):
    def find_class(self, module, name):
        if (module, name) in ALLOWED:
            return super().find_class(module, name)
        raise pickle.UnpicklingError(f"blocked {module}.{name}")


def load(path):
    with open(path, "rb") as f:
        return Restricted(f).load()


if __name__ == "__main__":
    for g in sorted(globals_of(sys.argv[1])):
        print(g)
