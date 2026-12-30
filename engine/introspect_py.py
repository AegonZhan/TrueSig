"""Read-only Python API introspection for TrueSig. Never installs packages."""
import contextlib
import difflib
import os
from pathlib import Path
from hashlib import sha256
import importlib
import importlib.metadata
import inspect
import json
import re
import sys

NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*")
# Importing a module executes its initialization. Trust exact names only.
TRUSTED = set("""
abc argparse asyncio base64 binascii bisect builtins calendar collections collections.abc
concurrent.futures contextlib copy csv dataclasses datetime decimal difflib enum
fractions functools glob gzip hashlib heapq hmac html http.client http.server
importlib importlib.metadata inspect io itertools json json.decoder json.encoder
logging math operator optparse os os.path pathlib pickle pprint random re
secrets shutil socket sqlite3 ssl statistics string struct subprocess sys
tempfile textwrap threading time timeit types typing unicodedata urllib.parse
urllib.request uuid warnings xml.etree.ElementTree zipfile zlib pdfplumber pypdf
""".split())
TRUSTED.update(os.environ.get("TRUESIG_TRUSTED_MODULES", "").split(","))
DEP_RE = re.compile(r"\b(deprecated|DeprecationWarning|PendingDeprecationWarning)\b", re.I)
REPL_RE = re.compile(r"(?:use|replaced by|prefer|instead use)\s+([`'\"]?[A-Za-z_][A-Za-z0-9_.()]{1,60}[`'\"]?)", re.I)
STDLIB = getattr(sys, "stdlib_module_names", frozenset())
KNOWN_DEPRECATED = {
    "optparse": "argparse",
    "imp": "importlib",
    "cgi": "email.message / multipart",
    "pipes": "shlex",
    "telnetlib": "asyncio / socket",
}


def py_version():
    v = sys.version_info
    return f"{v.major}.{v.minor}.{v.micro}"


def package_version(pkg):
    root = pkg.split(".")[0]
    if root in STDLIB:
        return f"stdlib-py{py_version()}"
    try:
        return importlib.metadata.version(root)
    except importlib.metadata.PackageNotFoundError:
        try:
            mod = importlib.import_module(root)
            return str(getattr(mod, "__version__", "unknown"))
        except Exception:
            return None


def stable(text):
    return re.sub(r" at 0x[0-9a-fA-F]+>", ">", text)


def safe_doc(obj):
    try:
        return (inspect.getdoc(obj) or "")[:16384].strip()
    except Exception:
        return ""


def safe_repr(val):
    try:
        text = stable(repr(val))
    except Exception:
        return "<unrepresentable>"
    return text if len(text) <= 80 else text[:77] + "..."


def check_deprecation(obj, doc):
    deprecated = False
    hint = None
    if doc and DEP_RE.search(doc):
        deprecated = True
        m = REPL_RE.search(doc)
        if m:
            hint = m.group(1).strip("`'\"")
    if not deprecated:
        try:
            if not (inspect.isfunction(obj) or inspect.isclass(obj) or inspect.ismethod(obj)):
                return False, None
            path = Path(inspect.getsourcefile(obj)).resolve()
            if (path.suffix != ".py" or not path.is_file()
                    or not path.is_relative_to(Path(sys.base_prefix).resolve())
                    or path.stat().st_size > 512 * 1024):
                return False, None
            src = inspect.getsource(obj)[:32768]
            if "DeprecationWarning" in src or "@deprecated" in src:
                deprecated = True
                m = REPL_RE.search(src)
                if m:
                    hint = m.group(1).strip("`'\"")
        except Exception:
            pass
    return deprecated, hint


def inspect_symbol(req):
    if not isinstance(req, dict):
        return {"data_only": True, "error": "InvalidQuery"}
    pkg, sym, want_ver = (req.get(k) for k in ("package", "symbol", "version"))
    if not isinstance(pkg, str) or len(pkg) > 80 or not NAME.fullmatch(pkg):
        return {"data_only": True, "error": "InvalidPackageName"}
    if not isinstance(sym, str) or len(sym) > 121 or not NAME.fullmatch(sym):
        return {"data_only": True, "error": "InvalidSymbolName"}
    if want_ver is not None and (not isinstance(want_ver, str)
                                 or not re.fullmatch(r"[A-Za-z0-9_.+-]{1,80}", want_ver)):
        return {"data_only": True, "error": "InvalidVersion"}
    if pkg not in TRUSTED:
        return {"data_only": True, "error": "ModuleNotTrusted"}

    parts = sym.split(".")
    if any(p.startswith("__") for p in parts):
        return {"data_only": True, "error": "ForbiddenSymbol"}

    try:
        mod = importlib.import_module(pkg)
        installed_ver = package_version(pkg)
    except ModuleNotFoundError as exc:
        if exc.name not in (pkg, pkg.split(".")[0]):
            return {"data_only": True, "error": "ImportFailed"}
        return {
            "data_only": True,
            "ecosystem": "python",
            "package": pkg,
            "symbol": sym,
            "requested_version": want_ver,
            "installed_version": None,
            "version_match": False,
            "exists": False,
            "suggestions": [],
            "warnings": [f"Package '{pkg}' is not installed in the local sandbox environment."],
        }

    except (Exception, SystemExit):
        return {"data_only": True, "error": "ImportFailed"}

    obj = mod
    parent = mod
    missing_at = None
    for index, part in enumerate(parts):
        parent = obj
        try:
            obj = inspect.getattr_static(parent, part)
            if isinstance(obj, (staticmethod, classmethod)):
                obj = obj.__get__(None, parent if isinstance(parent, type) else type(parent))
        except AttributeError:
            missing_at = part
            break

    local = (installed_ver or "").removeprefix("stdlib-py")
    version_match = (not want_ver or want_ver in (installed_ver, local)
                     or local.startswith(want_ver + "."))
    warnings = []
    if want_ver and not version_match:
        warnings.append(
            f"Requested version '{want_ver}', but local sandbox has '{installed_ver}'."
        )

    base = {
        "data_only": True,
        "ecosystem": "python",
        "package": pkg,
        "symbol": sym,
        "requested_version": want_ver,
        "installed_version": installed_ver or "unknown",
        "version_match": version_match,
        "warnings": warnings,
    }

    if missing_at is not None:
        pool = [name for name in vars(parent) if not name.startswith("_")] if (
            inspect.ismodule(parent) or inspect.isclass(parent)) else []
        matches = difflib.get_close_matches(missing_at, pool, n=5, cutoff=0.45)
        prefix = ".".join(parts[:index]) + "." if index else ""
        res = {
            **base,
            "exists": False,
            "missing_segment": missing_at,
            "suggestions": [f"{pkg}.{prefix}{m}" for m in matches],
        }
        res["evidence_sha256"] = sha256(json.dumps(res, sort_keys=True).encode("utf-8")).hexdigest()
        return res

    doc = safe_doc(obj)
    doc_summary = doc.splitlines()[0][:240] if doc else ""
    deprecated, hint = check_deprecation(obj, doc)

    # Module-level deprecation fallback (e.g. optparse)
    root_pkg = pkg.split(".")[0]
    if not deprecated and root_pkg in KNOWN_DEPRECATED:
        deprecated = True
        hint = KNOWN_DEPRECATED[root_pkg]
    if not deprecated:
        mod_doc = safe_doc(mod)
        if mod_doc and DEP_RE.search(mod_doc):
            deprecated = True
            m = REPL_RE.search(mod_doc)
            if m:
                hint = m.group(1).strip("`'\"")

    sig_str = None
    params = []
    return_annotation = None
    try:
        sig = inspect.signature(obj)
        sig_str = stable(f"{pkg}.{sym}{sig}")
        for p in sig.parameters.values():
            params.append({
                "name": p.name,
                "kind": str(p.kind.name).lower(),
                "required": p.default is inspect.Parameter.empty and p.kind not in (
                    inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD
                ),
                "default": None if p.default is inspect.Parameter.empty else safe_repr(p.default),
                "annotation": None if p.annotation is inspect.Parameter.empty else str(p.annotation)[:80],
            })
        if sig.return_annotation is not inspect.Signature.empty:
            return_annotation = str(sig.return_annotation)[:80]
    except Exception:
        params = []
        if callable(obj):
            warnings.append("Signature unavailable via inspect.")
        sig_str = f"{pkg}.{sym} ({type(obj).__name__})"

    res = {
        **base,
        "exists": True,
        "kind": (
            "class" if inspect.isclass(obj)
            else "async_function" if inspect.iscoroutinefunction(obj)
            else "callable" if callable(obj)
            else type(obj).__name__
        ),
        "signature": sig_str,
        "parameters": params,
        "return_annotation": return_annotation,
        "deprecated": deprecated,
        "replacement_hint": hint,
        "doc_summary": doc_summary,
        "suggestions": [],
    }
    res["evidence_sha256"] = sha256(json.dumps(res, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    return res


def main():
    try:
        raw = sys.stdin.buffer.read(8193) if len(sys.argv) < 2 else sys.argv[1].encode()
        if len(raw) > 8192:
            raise ValueError()
        req = json.loads(raw.decode("utf-8"))
        with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink):
            out = inspect_symbol(req)
    except (Exception, SystemExit):
        sys.stdout.buffer.write(json.dumps({"data_only": True, "error": "IntrospectionFailed"}).encode("utf-8"))
        return 1
    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    return 1 if out.get("error") else 0


if __name__ == "__main__":
    sys.exit(main())
